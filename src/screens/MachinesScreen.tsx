import { useCallback, useEffect, useState } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';

import {
  machineEnableCommand,
  machinePanelCommand,
  parseMachinePanel,
  type MachineState,
  type MachineView,
} from '../protocol/machines';
import { describeSshError } from '../ssh/connection';
import { Button, Busy, ErrorBox, Header, colors, styles } from './ui';

/** The exec channel of the already-connected, host-key-pinned SSH session. */
export type MachineRunner = (command: string, timeoutMs?: number) => Promise<{ stdout: string; stderr: string; exitCode: number }>;

const stateColor: Record<MachineState, string> = {
  reachable: colors.ok,
  disabled: colors.muted,
  auth: colors.warn,
  hostkey: colors.warn,
  server: colors.danger,
  unreachable: colors.danger,
  attention: colors.warn,
};

type Props = {
  /** Label of the server this app is connected to; the catalog lives there. */
  host: string;
  herdrPath?: string;
  run: MachineRunner;
  onBack: () => void;
};

export function MachinesScreen({ host, herdrPath, run, onBack }: Props) {
  const [views, setViews] = useState<MachineView[] | null>(null);
  const [catalogRead, setCatalogRead] = useState(true);
  const [herdrFound, setHerdrFound] = useState(true);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Promise-chain shape (no setState before the first await) so the mount
  // effect can kick it off directly.
  const load = useCallback(() => {
    return run(machinePanelCommand(herdrPath), 90_000)
      .then((res) => {
        const data = parseMachinePanel(res.stdout);
        setViews(data.views);
        setCatalogRead(data.catalogRead);
        setHerdrFound(data.herdrFound);
        setError(null);
      })
      .catch((e: unknown) => setError(describeSshError(e)))
      .finally(() => setBusy(false));
  }, [run, herdrPath]);

  useEffect(() => {
    void load();
  }, [load]);

  const recheck = useCallback(() => {
    setBusy(true);
    setError(null);
    void load();
  }, [load]);

  const enable = useCallback(
    (id: string) => {
      setBusy(true);
      setError(null);
      let cmd: string;
      try {
        cmd = machineEnableCommand(id, herdrPath);
      } catch (e: unknown) {
        setError(describeSshError(e));
        setBusy(false);
        return;
      }
      run(cmd, 30_000)
        .then((res) => {
          if (res.exitCode !== 0) {
            setError(`Could not enable this machine on ${host}. Run herdr machine enable in a terminal there, then recheck.`);
            return;
          }
          return load();
        })
        .catch((e: unknown) => setError(describeSshError(e)))
        .finally(() => setBusy(false));
    },
    [run, herdrPath, load, host],
  );

  return (
    <View style={styles.screen} testID="machines">
      <Header
        title="Machines"
        onBack={onBack}
        right={
          <Pressable testID="machines-recheck" onPress={recheck} hitSlop={12} disabled={busy}>
            <Text style={[styles.text, { color: colors.accent, opacity: busy ? 0.4 : 1 }]}>Recheck</Text>
          </Pressable>
        }
      />
      <ScrollView contentContainerStyle={styles.body}>
        <Text style={styles.muted}>
          Herdr machines saved on {host} — each client keeps its own list, so a machine saved on another device only
          appears here once it is added on {host} too. This panel never restarts a server.
        </Text>
        {error ? <ErrorBox message={error} /> : null}
        {views === null && busy ? <Busy label="Checking saved machines…" /> : null}
        {views !== null && !herdrFound ? (
          <Text style={styles.muted}>herdr is not installed on {host}, so there is no machine catalog to read.</Text>
        ) : null}
        {views !== null && herdrFound && !catalogRead ? (
          <Text style={styles.muted}>The machine catalog could not be read on {host}. Is herdr up to date there?</Text>
        ) : null}
        {views !== null && herdrFound && catalogRead && views.length === 0 ? (
          <Text style={styles.muted}>
            No machines saved in this client. Run herdr machine add in a terminal on {host} to save one.
          </Text>
        ) : null}
        {views?.map((m) => (
          <View key={m.id || m.label} style={styles.card} testID={`machine-${m.label || m.id}`}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <Text style={[styles.text, { fontWeight: '700', flex: 1 }]} numberOfLines={1}>
                {m.label}
              </Text>
              <MachinePill state={m.state} text={m.pill} />
            </View>
            <Text style={styles.muted} numberOfLines={1}>
              {m.target || 'unknown target'} · session {m.session}
            </Text>
            <Text style={styles.muted}>{m.action}</Text>
            {m.error ? <Text style={[styles.mono, { color: colors.muted, fontSize: 12 }]}>{m.error}</Text> : null}
            {m.canEnable ? (
              <Button testID={`enable-${m.id}`} label="Enable" onPress={() => enable(m.id)} disabled={busy} />
            ) : null}
          </View>
        ))}
      </ScrollView>
    </View>
  );
}

function MachinePill({ state, text }: { state: MachineState; text: string }) {
  const c = stateColor[state];
  return (
    <View
      testID={`machine-pill-${state}`}
      style={{
        paddingHorizontal: 10,
        paddingVertical: 4,
        borderRadius: 12,
        backgroundColor: colors.bg,
        borderWidth: 1,
        borderColor: c,
      }}
    >
      <Text style={{ color: c, fontSize: 12, fontWeight: '600' }}>{text}</Text>
    </View>
  );
}
