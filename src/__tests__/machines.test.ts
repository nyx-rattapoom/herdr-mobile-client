import { execFileSync } from 'child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  machineEnableCommand,
  machinePanelCommand,
  machineView,
  mergeMachineViews,
  parseMachinePanel,
  parseMachineStatus,
  type MachineStatusEntry,
} from '../protocol/machines';

const body = (cmd: string) => cmd.slice("sh -c '".length, -1);

// Lab-observed shapes (data/herdr-machine-visibility-lab/report.md, herdr 0.9.5).
// `machine list --json` prints the bare profile array (empty catalog printed `[]`).
const catalog = JSON.stringify([
  { id: 'aff1366632d0a9501b6807a2496ee6ce', label: 'build-box', target: 'ssh://dev@127.0.0.1:2222', session: 'default', enabled: true },
  { id: '0f9e8d7c6b5a4321098765fedcba9876', label: 'gpu-box', target: 'ssh://dev@127.0.0.1:2223', session: 'default', enabled: false },
]);

const status = JSON.stringify([
  { id: 'aff1366632d0a9501b6807a2496ee6ce', label: 'build-box', target: 'ssh://dev@127.0.0.1:2222', session: 'default', enabled: true, status: 'reachable', error: null },
  { id: '0f9e8d7c6b5a4321098765fedcba9876', label: 'gpu-box', target: 'ssh://dev@127.0.0.1:2223', session: 'default', enabled: false, status: 'disabled', error: null },
]);

const panel = (list: string, stat: string, bin = '/Users/u/.local/bin/herdr') =>
  `HERDR\t${bin}\nLIST\t${list}\nSTATUS\t${stat}\n`;

describe('machine commands', () => {
  it('are single sh -c commands without nested single quotes or newlines', () => {
    for (const c of [machinePanelCommand(), machineEnableCommand('abc123')]) {
      expect(c.startsWith("sh -c '")).toBe(true);
      expect(body(c)).not.toContain("'");
      expect(c).not.toContain('\n');
    }
  });

  it('are valid POSIX shell (sh -n)', () => {
    for (const c of [machinePanelCommand(), machineEnableCommand('abc123')]) {
      expect(() => execFileSync('sh', ['-n', '-c', body(c)], { stdio: 'pipe' })).not.toThrow();
    }
  });

  it('picks the herdr binary with the session discovery order', () => {
    const cfg = mkdtempSync(join(tmpdir(), 'herdr-cfg-'));
    const onPath = mkdtempSync(join(tmpdir(), 'herdr-pth-'));
    const viaLogin = mkdtempSync(join(tmpdir(), 'herdr-lgn-'));
    const sh = mkdtempSync(join(tmpdir(), 'herdr-sh-'));
    const home = mkdtempSync(join(tmpdir(), 'herdr-hom-'));
    const stub = (dir: string) => writeFileSync(join(dir, 'herdr'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    const picked = (cmd: string, env: NodeJS.ProcessEnv): string | null => {
      const out = execFileSync('/bin/sh', ['-c', body(cmd)], { env, stdio: 'pipe' }).toString();
      return parseMachinePanel(out).herdrBin;
    };
    try {
      stub(cfg);
      stub(onPath);
      stub(viaLogin);
      mkdirSync(join(home, '.local/bin'), { recursive: true });
      stub(join(home, '.local/bin'));
      writeFileSync(join(sh, 'sh'), `#!/bin/sh\necho ${join(viaLogin, 'herdr')}\n`, { mode: 0o755 });
      const env = (path: string, shell: string) => ({ ...process.env, PATH: path, HOME: home, SHELL: shell });
      expect(picked(machinePanelCommand(join(cfg, 'herdr')), env(`${onPath}:/usr/bin:/bin`, join(sh, 'sh')))).toBe(join(cfg, 'herdr'));
      expect(picked(machinePanelCommand(), env(`${onPath}:/usr/bin:/bin`, join(sh, 'sh')))).toBe(join(onPath, 'herdr'));
      expect(picked(machinePanelCommand(), env('/usr/bin:/bin', join(sh, 'sh')))).toBe(join(viaLogin, 'herdr'));
      expect(picked(machinePanelCommand(), env('/usr/bin:/bin', ''))).toBe(join(home, '.local/bin/herdr'));
    } finally {
      for (const d of [cfg, onPath, viaLogin, sh, home]) rmSync(d, { recursive: true, force: true });
    }
  });

  it('run list and status noninteractively with --json', () => {
    const c = body(machinePanelCommand());
    expect(c).toContain('machine list --json');
    expect(c).toContain('machine status --json');
    expect(c.indexOf('machine list --json')).toBeLessThan(c.indexOf('machine status --json'));
  });

  it('enable embeds the charset-checked profile id', () => {
    expect(body(machineEnableCommand('aff1366632d0a9501b6807a2496ee6ce'))).toContain('machine enable aff1366632d0a9501b6807a2496ee6ce');
    for (const bad of ['', 'a b', 'a;b', '$(id)', 'a`id`', '../x', "'x'"]) expect(() => machineEnableCommand(bad)).toThrow();
  });

  it('propagates the remote exit status instead of masking it', () => {
    const bin = mkdtempSync(join(tmpdir(), 'herdr-bin-'));
    const none = mkdtempSync(join(tmpdir(), 'herdr-none-'));
    // PATH controls which herdr the script finds; a dead SHELL and an empty
    // HOME keep the login-shell and ~/.local/bin fallbacks from finding a
    // real binary.
    const env = (path: string) => ({ ...process.env, PATH: path, HOME: none, SHELL: '/bin/herdr-test-no-such-shell' });
    const statusOf = (path: string): number | null => {
      try {
        execFileSync('/bin/sh', ['-c', body(machineEnableCommand('abc123'))], { env: env(path), stdio: 'pipe' });
        return 0;
      } catch (e) {
        return (e as { status: number | null }).status;
      }
    };
    try {
      writeFileSync(join(bin, 'herdr'), '#!/bin/sh\nexit 7\n', { mode: 0o755 });
      expect(statusOf(bin)).toBe(7);
      writeFileSync(join(bin, 'herdr'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
      expect(statusOf(bin)).toBe(0);
      expect(statusOf(none)).toBe(93);
    } finally {
      rmSync(bin, { recursive: true, force: true });
      rmSync(none, { recursive: true, force: true });
    }
  });

  it('ignore an invalid configured herdr path rather than embedding it', () => {
    expect(body(machinePanelCommand('/x; rm -rf ~'))).not.toContain('rm -rf');
  });
});

describe('parseMachinePanel', () => {
  it('reads the catalog and the fresh checks in one exec', () => {
    const r = parseMachinePanel(panel(catalog, status));
    expect(r.herdrFound).toBe(true);
    expect(r.catalogRead).toBe(true);
    expect(r.herdrBin).toBe('/Users/u/.local/bin/herdr');
    expect(r.views).toHaveLength(2);
    expect(r.views[0]).toMatchObject({ label: 'build-box', state: 'reachable' });
    expect(r.views[1]).toMatchObject({ label: 'gpu-box', state: 'disabled', canEnable: true });
  });

  it('treats an empty catalog and empty checks as an empty panel', () => {
    const r = parseMachinePanel(panel('[]', '[]'));
    expect(r.herdrFound).toBe(true);
    expect(r.catalogRead).toBe(true);
    expect(r.views).toEqual([]);
  });

  it('reports herdr missing when the binary was not found', () => {
    const r = parseMachinePanel('HERDR\t\nLIST\t\nSTATUS\t\n');
    expect(r.herdrFound).toBe(false);
    expect(r.catalogRead).toBe(false);
    expect(r.views).toEqual([]);
  });

  it('keeps the panel empty but flagged when machine list is unreadable', () => {
    const r = parseMachinePanel(panel('', JSON.stringify([])));
    expect(r.herdrFound).toBe(true);
    expect(r.catalogRead).toBe(false);
    expect(r.views).toEqual([]);
  });
});

describe('parseMachineStatus', () => {
  it('parses the array form with status and error', () => {
    const r = parseMachineStatus(status);
    expect(r).toHaveLength(2);
    expect(r[0]).toMatchObject({ status: 'reachable', error: null, enabled: true });
    expect(r[1]).toMatchObject({ status: 'disabled' });
  });

  it('accepts a single object and a machines wrapper', () => {
    expect(parseMachineStatus('{"id":"a","label":"A","status":"reachable","error":null}')).toEqual([
      expect.objectContaining({ id: 'a', status: 'reachable' }),
    ]);
    expect(parseMachineStatus('{"machines":[{"id":"a","status":"disabled","error":null}]}')).toEqual([
      expect.objectContaining({ id: 'a', status: 'disabled' }),
    ]);
  });

  it('keeps entries with identity only, drops junk', () => {
    expect(parseMachineStatus(JSON.stringify([{ label: 'box' }, 'junk', null, { status: 'reachable' }]))).toEqual([
      expect.objectContaining({ label: 'box', status: null, error: null }),
      expect.objectContaining({ status: 'reachable', error: null }),
    ]);
  });

  it('returns nothing for empty or malformed output', () => {
    expect(parseMachineStatus('')).toEqual([]);
    expect(parseMachineStatus('{')).toEqual([]);
  });
});

describe('mergeMachineViews', () => {
  const profile = (over: Partial<MachineStatusEntry> & { id: string }) => ({ label: over.id, target: 't', session: 'default', enabled: true, ...over });

  it('prefers the fresh check but fills identity from the catalog', () => {
    const views = mergeMachineViews(
      [profile({ id: 'a', label: 'catalog-name' })],
      [{ id: 'a', status: 'reachable', error: null }],
    );
    expect(views[0]).toMatchObject({ id: 'a', label: 'catalog-name', state: 'reachable' });
  });

  it('matches by label when ids are absent', () => {
    const views = mergeMachineViews(
      [{ id: '', label: 'box', target: 't', session: 's', enabled: true }],
      [{ label: 'box', status: 'reachable', error: null }],
    );
    expect(views[0]).toMatchObject({ label: 'box', state: 'reachable' });
  });

  it('never hands an id-bearing check to a same-label catalog twin', () => {
    const views = mergeMachineViews(
      [profile({ id: 'a', label: 'box' }), { id: 'b', label: 'box', target: 't', session: 's', enabled: false }],
      [{ id: 'a', label: 'box', enabled: true, status: 'reachable', error: null }],
    );
    expect(views).toHaveLength(2);
    expect(views[0]).toMatchObject({ id: 'a', state: 'reachable' });
    expect(views[1]).toMatchObject({ id: 'b', state: 'disabled', canEnable: true });
  });

  it('joins a label-only profile to an id-bearing check exactly once', () => {
    const views = mergeMachineViews(
      [{ id: '', label: 'box', target: 't', session: 's', enabled: true }],
      [{ id: 'x', label: 'box', enabled: true, status: 'reachable', error: null }],
    );
    expect(views).toHaveLength(1);
    expect(views[0]).toMatchObject({ id: 'x', label: 'box', state: 'reachable' });
  });

  it('never pretends a skipped check is reachable', () => {
    const views = mergeMachineViews([profile({ id: 'a' })], []);
    expect(views[0].state).toBe('attention');
    expect(views[0].error).toMatch(/recheck/i);
  });

  it('shows an identity-only fresh check as unknown, not reachable', () => {
    const views = mergeMachineViews([profile({ id: 'a' })], [{ id: 'a', status: null, error: null }]);
    expect(views[0].state).toBe('attention');
    expect(views[0].error).toMatch(/recheck/i);
  });

  it('still shows a catalog-disabled machine the check skipped', () => {
    const views = mergeMachineViews([profile({ id: 'a', enabled: false })], []);
    expect(views[0].state).toBe('disabled');
    expect(views[0].canEnable).toBe(true);
  });

  it('consumes each fresh check exactly once', () => {
    const byLabel = mergeMachineViews(
      [profile({ id: 'a', label: 'box' }), profile({ id: 'b', label: 'box' })],
      [{ label: 'box', status: 'reachable', error: null }],
    );
    expect(byLabel.filter((v) => v.state === 'reachable')).toHaveLength(1);
    expect(byLabel.find((v) => v.id === 'b')).toMatchObject({ state: 'attention' });
    const byId = mergeMachineViews(
      [profile({ id: 'a' }), profile({ id: 'a', label: 'twin' })],
      [{ id: 'a', status: 'reachable', error: null }],
    );
    expect(byId.filter((v) => v.state === 'reachable')).toHaveLength(1);
    expect(byId.find((v) => v.label === 'twin')).toMatchObject({ state: 'attention' });
  });

  it('appends status entries without a catalog profile', () => {
    const views = mergeMachineViews([], [{ id: 'z', label: 'z-box', status: 'reachable', error: null }]);
    expect(views).toHaveLength(1);
    expect(views[0]).toMatchObject({ label: 'z-box', state: 'reachable' });
  });
});

describe('machineView mapping', () => {
  const entry = (over: Partial<MachineStatusEntry>): MachineStatusEntry => ({
    id: 'aff1366632d0a9501b6807a2496ee6ce',
    label: 'build-box',
    target: 'ssh://dev@127.0.0.1:2222',
    session: 'default',
    enabled: true,
    status: 'reachable',
    error: null,
    ...over,
  });

  it('shows a healthy machine as reachable', () => {
    const v = machineView(entry({}));
    expect(v).toMatchObject({ state: 'reachable', pill: 'Reachable', canEnable: false });
    expect(v.error).toBeUndefined();
  });

  it('shows a disabled machine with the one action the app can run', () => {
    const v = machineView(entry({ enabled: false, status: 'disabled' }));
    expect(v).toMatchObject({ state: 'disabled', pill: 'Disabled', canEnable: true });
    expect(v.action).toMatch(/nable/);
    expect(machineView(entry({ enabled: false, status: 'reachable' })).state).toBe('disabled');
    expect(machineView(entry({ enabled: false, status: 'disabled', id: '' })).canEnable).toBe(false);
  });

  it('maps the lab error strings to the right pills', () => {
    expect(machineView(entry({ status: null, error: 'remote platform detection failed: ssh: connect to host 127.0.0.1 port 2222: Connection refused' }))).toMatchObject({
      state: 'unreachable',
      pill: 'Unreachable',
    });
    expect(
      machineView(
        entry({
          status: null,
          error: 'remote Herdr server is stopped or incompatible; run `herdr --remote ssh://dev@127.0.0.1:2222 --session default`',
        }),
      ),
    ).toMatchObject({ state: 'server', pill: 'Server down' });
    expect(machineView(entry({ status: null, error: 'remote platform detection failed: Host key verification failed.' }))).toMatchObject({
      state: 'hostkey',
      pill: 'Host key',
    });
    expect(machineView(entry({ status: null, error: 'permission denied (publickey).' }))).toMatchObject({ state: 'auth', pill: 'Auth' });
    expect(machineView(entry({ status: null, error: 'remote platform detection failed: unsupported remote platform' }))).toMatchObject({
      state: 'server',
    });
    expect(machineView(entry({ status: null, error: 'disk quota exceeded while reading state' }))).toMatchObject({ state: 'attention', pill: 'Attention' });
  });

  it('classifies a host key problem before the network failure it rode in on', () => {
    const v = machineView(entry({ status: null, error: 'remote platform detection failed: Host key verification failed.' }));
    expect(v.state).toBe('hostkey');
    expect(v.action).toMatch(/known_hosts|plain ssh/);
  });

  it('maps raw status values when herdr reports no error line', () => {
    expect(machineView(entry({ status: 'auth required', error: null })).state).toBe('auth');
    expect(machineView(entry({ status: 'install or update', error: null })).state).toBe('server');
    const unknown = machineView(entry({ status: 'not ready', error: null }));
    expect(unknown.state).toBe('attention');
    expect(unknown.error).toBe('not ready');
    expect(machineView(entry({ status: null, error: 'disk quota exceeded while reading state' })).error).toBe(
      'disk quota exceeded while reading state',
    );
    expect(machineView(entry({ status: 'reachable' })).state).toBe('reachable');
    expect(machineView(entry({ status: null })).state).toBe('attention');
    expect(machineView(entry({ status: null })).error).toMatch(/recheck/i);
  });

  it('points each state at the place the fix must happen', () => {
    expect(machineView(entry({ status: null, error: 'permission denied (publickey).' })).action).toMatch(/machine reconnect/);
    expect(machineView(entry({ status: null, error: 'remote Herdr server is stopped or incompatible' })).action).toMatch(/on that machine/);
    expect(machineView(entry({ status: null, error: 'ssh: connect to host 1.2.3.4: Connection refused' })).action).toMatch(/reachable/);
    expect(machineView(entry({ status: null, error: 'Host key verification failed.' })).action).toMatch(/known_hosts|plain ssh/);
  });
});
