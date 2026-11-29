import { findHerdrScript, parseFields, wrap } from './sessions';

/** One saved SSH machine in a client's catalog (`herdr machine list --json`). */
export type MachineProfile = {
  id: string;
  label: string;
  target: string;
  session: string;
  enabled: boolean;
};

/** One entry of `herdr machine status --json`: a profile plus its fresh check. */
export type MachineStatusEntry = Partial<MachineProfile> & {
  status: string | null;
  error: string | null;
};

/**
 * Plain states the panel shows. Derived from the fresh check, never from a
 * live TUI connection: reachable means the remote Herdr server answered.
 */
export type MachineState = 'reachable' | 'disabled' | 'auth' | 'hostkey' | 'server' | 'unreachable' | 'attention';

export type MachineView = MachineProfile & {
  state: MachineState;
  pill: string;
  /** The one next action that helps, phrased for where it must run. */
  action: string;
  /** The app can fix it itself with `herdr machine enable <id>`. */
  canEnable: boolean;
  /** Detail shown under the action: herdr's error line, or a fallback when there is none. */
  error?: string;
};

/** Same binary discovery as session commands: configured path, PATH, login shell, ~/.local/bin. */
const runMachineCommand = (args: string, herdrPath?: string): string =>
  wrap([findHerdrScript(herdrPath), '[ -n "$H" ] || exit 93', `"$H" machine ${args} 2>/dev/null`].join('; '));

// The id is charset-checked below, so it can be embedded without quoting:
// wrap() forbids single quotes in the script, and shellQuote would add them.
export function machineEnableCommand(profileId: string, herdrPath?: string): string {
  const id = profileId.trim();
  if (!/^[A-Za-z0-9_-]+$/.test(id)) throw new Error('machine id must be letters, digits, _ or -');
  return runMachineCommand(`enable ${id}`, herdrPath);
}

function parseMachineProfiles(json: string): MachineProfile[] | null {
  if (!json.trim()) return null;
  let doc: unknown;
  try {
    doc = JSON.parse(json);
  } catch {
    return null;
  }
  // `machine list --json` prints the profile array; tolerate wrapper objects
  // (the on-disk catalog uses an "ssh" key) for robustness.
  const raw = Array.isArray(doc)
    ? doc
    : ((doc as { machines?: unknown })?.machines ?? (doc as { ssh?: unknown })?.ssh);
  if (!Array.isArray(raw)) return null;
  const out: MachineProfile[] = [];
  for (const s of raw) {
    if (!s || typeof s !== 'object') continue;
    const e = s as Record<string, unknown>;
    const id = typeof e.id === 'string' ? e.id : '';
    const label = typeof e.label === 'string' ? e.label : typeof e.name === 'string' ? e.name : '';
    if (!id && !label) continue;
    out.push({
      id,
      label: label || id,
      target: typeof e.target === 'string' ? e.target : '',
      session: typeof e.session === 'string' ? e.session : 'default',
      enabled: e.enabled !== false,
    });
  }
  return out;
}

/** Accepts the array form, a {machines:[…]} wrapper, or a single entry object. */
export function parseMachineStatus(stdout: string): MachineStatusEntry[] {
  if (!stdout.trim()) return [];
  let doc: unknown;
  try {
    doc = JSON.parse(stdout);
  } catch {
    return [];
  }
  const raw = Array.isArray(doc)
    ? doc
    : Array.isArray((doc as { machines?: unknown })?.machines)
      ? (doc as { machines: unknown[] }).machines
      : doc && typeof doc === 'object'
        ? [doc]
        : [];
  const out: MachineStatusEntry[] = [];
  for (const s of raw) {
    if (!s || typeof s !== 'object') continue;
    const e = s as Record<string, unknown>;
    const status = typeof e.status === 'string' ? e.status : null;
    const error = typeof e.error === 'string' ? e.error : null;
    if (status === null && error === null && !('id' in e) && !('label' in e) && !('name' in e)) continue;
    out.push({
      id: typeof e.id === 'string' ? e.id : undefined,
      label: typeof e.label === 'string' ? e.label : typeof e.name === 'string' ? e.name : undefined,
      target: typeof e.target === 'string' ? e.target : undefined,
      session: typeof e.session === 'string' ? e.session : undefined,
      enabled: e.enabled === undefined ? undefined : e.enabled !== false,
      status,
      error,
    });
  }
  return out;
}

const HOST_KEY = /host[-_ ]?key|hostkey|identification has changed|known_hosts|REMOTE HOST IDENTIFICATION/i;
const AUTH = /auth|permission denied|access denied|publickey|password|login failed/i;
const SERVER_DOWN = /stopped or incompatible|not installed|incompatible|install or update|server update|unsupported remote/i;
const NETWORK = /refused|timed? ?out|timeout|unreachable|could not resolve|name or service|connect to host|network|platform detection failed/i;

export type MachinePanelData = {
  herdrBin: string | null;
  herdrFound: boolean;
  /** False when `machine list` produced nothing readable (herdr missing or too old). */
  catalogRead: boolean;
  views: MachineView[];
};

/**
 * One exec that loads the whole panel: the connected host's catalog and a
 * fresh noninteractive check of every saved machine in it.
 */
export function machinePanelCommand(herdrPath?: string): string {
  return wrap(
    [
      findHerdrScript(herdrPath),
      'printf "HERDR\\t%s\\n" "$H"',
      'printf "LIST\\t"',
      '{ [ -n "$H" ] && "$H" machine list --json 2>/dev/null; } || echo',
      'printf "STATUS\\t"',
      '{ [ -n "$H" ] && "$H" machine status --json 2>/dev/null; } || echo',
    ].join('; '),
  );
}

export function parseMachinePanel(stdout: string): MachinePanelData {
  const fields = parseFields(stdout);
  const bin = fields.get('HERDR') ?? '';
  const herdrBin = bin.startsWith('/') ? bin : null;
  const machines = parseMachineProfiles(fields.get('LIST') ?? '');
  const status = parseMachineStatus(fields.get('STATUS') ?? '');
  return {
    herdrBin,
    herdrFound: herdrBin !== null,
    views: mergeMachineViews(machines ?? [], status),
    catalogRead: machines !== null,
  };
}

/**
 * Joins the saved catalog with the fresh checks so every saved machine gets
 * a row, matched by id first and label second. Status entries without a
 * matching profile still render; a profile the check skipped shows as
 * unknown rather than pretending to be reachable.
 */
export function mergeMachineViews(machines: MachineProfile[], status: MachineStatusEntry[]): MachineView[] {
  const byId = new Map<string, MachineStatusEntry>();
  const byLabel = new Map<string, MachineStatusEntry>();
  for (const s of status) {
    if (s.id) byId.set(s.id, s);
    if (s.label) byLabel.set(s.label, s);
  }
  const views: MachineView[] = [];
  const seen = new Set<string>();
  for (const p of machines) {
    const idHit = p.id ? byId.get(p.id) : undefined;
    const labelHit = byLabel.get(p.label);
    const s = idHit ?? (labelHit && (!p.id || !labelHit.id) ? labelHit : undefined) ?? null;
    const entry: MachineStatusEntry = s
      ? {
          id: s.id ?? p.id,
          label: s.label ?? p.label,
          target: s.target ?? p.target,
          session: s.session ?? p.session,
          enabled: s.enabled ?? p.enabled,
          status: s.status,
          error: s.error,
        }
      : { ...p, status: null, error: null };
    views.push(machineView(entry));
    seen.add(p.id || p.label);
    if (s) {
      if (s.id) {
        byId.delete(s.id);
        seen.add(s.id);
      }
      if (s.label) {
        byLabel.delete(s.label);
        seen.add(s.label);
      }
    }
  }
  for (const s of status) {
    const key = s.id || s.label || '';
    if (!key || seen.has(key)) continue;
    views.push(
      machineView({
        id: s.id ?? '',
        label: s.label ?? s.id ?? '',
        target: s.target ?? '',
        session: s.session ?? 'default',
        enabled: s.enabled ?? true,
        status: s.status,
        error: s.error,
      }),
    );
    seen.add(key);
  }
  return views;
}

/**
 * Maps one fresh status entry to the pill the panel shows plus the next
 * action. Classification order matters: an SSH failure that carries a host
 * key problem ("remote platform detection failed: Host key verification
 * failed.") is host key, not network.
 */
const NO_FRESH_CHECK = 'No fresh check yet; recheck to see its state.';

export function machineView(entry: MachineStatusEntry): MachineView {
  const id = entry.id ?? '';
  const label = entry.label ?? entry.id ?? '';
  const target = entry.target ?? '';
  const session = entry.session ?? 'default';
  const enabled = entry.enabled !== false;
  const base = { id, label, target, session, enabled };

  if (!enabled || entry.status === 'disabled') {
    return {
      ...base,
      state: 'disabled',
      pill: 'Disabled',
      action: 'Saved but switched off here. Enable it to use this machine.',
      canEnable: Boolean(id),
      ...(entry.error ? { error: entry.error } : {}),
    };
  }

  const error = entry.error?.trim() || null;
  if (!error && !entry.status) {
    return { ...base, state: 'attention', pill: 'Attention', action: NO_FRESH_CHECK, canEnable: false, error: NO_FRESH_CHECK };
  }
  if (!error && entry.status === 'reachable') {
    return { ...base, state: 'reachable', pill: 'Reachable', action: 'Ready. Its sessions and agents appear in the machine switcher.', canEnable: false };
  }

  const text = `${error ?? ''} ${entry.status ?? ''}`;
  const state: MachineState = HOST_KEY.test(text)
    ? 'hostkey'
    : AUTH.test(text)
      ? 'auth'
      : SERVER_DOWN.test(text)
        ? 'server'
        : NETWORK.test(text)
          ? 'unreachable'
          : 'attention';

  const guidance: Record<Exclude<MachineState, 'reachable' | 'disabled'>, string> = {
    hostkey: 'Host key not approved on this client. In a terminal here, connect once with plain ssh and accept the key, then recheck.',
    auth: 'Authentication failed. Run herdr machine reconnect in a terminal on this client and complete SSH auth there.',
    server: 'The remote Herdr server is stopped or incompatible. Start or update herdr on that machine, then recheck.',
    unreachable: 'Could not reach the machine over SSH. Check it is powered on and reachable from this host.',
    attention: 'Needs attention. See the error below.',
  };
  const detail = error ?? (state === 'attention' ? entry.status?.trim() || null : null);
  return {
    ...base,
    state,
    pill: state === 'auth' ? 'Auth' : state === 'hostkey' ? 'Host key' : state === 'server' ? 'Server down' : state === 'unreachable' ? 'Unreachable' : 'Attention',
    action: guidance[state],
    canEnable: false,
    ...(detail ? { error: detail } : {}),
  };
}
