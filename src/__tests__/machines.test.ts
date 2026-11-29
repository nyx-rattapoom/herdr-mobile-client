import { execFileSync } from 'child_process';

import {
  machineEnableCommand,
  machineListCommand,
  machinePanelCommand,
  machineStatusCommand,
  machineStatusCommandFor,
  machineView,
  mergeMachineViews,
  parseMachineList,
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
    for (const c of [machineListCommand(), machineStatusCommand(), machinePanelCommand(), machineEnableCommand('abc123'), machineStatusCommandFor('lab-1')]) {
      expect(c.startsWith("sh -c '")).toBe(true);
      expect(body(c)).not.toContain("'");
      expect(c).not.toContain('\n');
    }
  });

  it('are valid POSIX shell (sh -n)', () => {
    for (const c of [machineListCommand(), machineStatusCommand(), machinePanelCommand(), machineEnableCommand('abc123'), machineStatusCommandFor('lab-1')]) {
      expect(() => execFileSync('sh', ['-n', '-c', body(c)], { stdio: 'pipe' })).not.toThrow();
    }
  });

  it('reuse the session-command binary discovery order', () => {
    const c = body(machinePanelCommand('~/tools/herdr'));
    const order = ['"$HOME"/tools/herdr', 'command -v herdr 2>/dev/null', '"$SHELL" -lc', '$HOME/.local/bin/herdr'].map((s) => c.indexOf(s));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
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

  it('single-machine status accepts a label or id and nothing else', () => {
    expect(body(machineStatusCommandFor('build-box'))).toContain('machine status build-box --json');
    expect(body(machineStatusCommandFor('aff1366632d0a9501b6807a2496ee6ce'))).toContain('machine status aff1366632d0a9501b6807a2496ee6ce');
    for (const bad of ['', 'a b', 'a;b', '$(id)']) expect(() => machineStatusCommandFor(bad)).toThrow();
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

describe('parseMachineList', () => {
  it('parses saved profiles with defaults for missing fields', () => {
    const r = parseMachineList(`HERDR\t/usr/bin/herdr\nLIST\t${JSON.stringify([
      { id: 'id1', label: 'box', target: 'ssh://u@h', session: 'agents', enabled: true },
      { name: 'aliased', id: 'id2' },
      { label: 'no-id' },
      'junk',
    ])}\n`);
    expect(r.herdrFound).toBe(true);
    expect(r.machines).toEqual([
      { id: 'id1', label: 'box', target: 'ssh://u@h', session: 'agents', enabled: true },
      { id: 'id2', label: 'aliased', target: '', session: 'default', enabled: true },
      { id: '', label: 'no-id', target: '', session: 'default', enabled: true },
    ]);
  });

  it('accepts {machines:[]} and {ssh:[]} wrappers and rejects junk', () => {
    expect(parseMachineList('HERDR\t/h\nLIST\t{"machines":[{"id":"a","label":"A"}]}\n').machines).toHaveLength(1);
    expect(parseMachineList(`HERDR\t/h\nLIST\t${JSON.stringify({ version: 1, ssh: [{ id: 'a', label: 'A' }] })}\n`).machines).toHaveLength(1);
    for (const out of ['HERDR\t/h\nLIST\t\n', 'HERDR\t/h\nLIST\tnot json\n', 'HERDR\t/h\nLIST\t{"ssh":{}}\n']) {
      // Same convention as parseDiscovery: herdrFound means the list was readable.
      expect(parseMachineList(out).machines).toEqual([]);
      expect(parseMachineList(out).herdrFound).toBe(false);
    }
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

  it('never pretends a skipped check is reachable', () => {
    const views = mergeMachineViews([profile({ id: 'a' })], []);
    expect(views[0].state).toBe('attention');
    expect(views[0].error).toMatch(/recheck/i);
  });

  it('still shows a catalog-disabled machine the check skipped', () => {
    const views = mergeMachineViews([profile({ id: 'a', enabled: false })], []);
    expect(views[0].state).toBe('disabled');
    expect(views[0].canEnable).toBe(true);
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
    expect(machineView(entry({ status: 'not ready', error: null })).state).toBe('attention');
    expect(machineView(entry({ status: 'reachable' })).state).toBe('reachable');
    expect(machineView(entry({ status: null })).state).toBe('reachable');
  });

  it('points each state at the place the fix must happen', () => {
    expect(machineView(entry({ status: null, error: 'permission denied (publickey).' })).action).toMatch(/machine reconnect/);
    expect(machineView(entry({ status: null, error: 'remote Herdr server is stopped or incompatible' })).action).toMatch(/on that machine/);
    expect(machineView(entry({ status: null, error: 'ssh: connect to host 1.2.3.4: Connection refused' })).action).toMatch(/reachable/);
    expect(machineView(entry({ status: null, error: 'Host key verification failed.' })).action).toMatch(/known_hosts|plain ssh/);
  });
});
