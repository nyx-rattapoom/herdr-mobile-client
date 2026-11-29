import {
  DEFAULT_LINES,
  HISTORY_LINES,
  HISTORY_TIMEOUT_MS,
  MAX_LINES,
  MAX_TEXT_CHARS,
  PaneReader,
  capText,
  type PaneOutput,
} from '../live/PaneReader';

describe('PaneReader', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  const setup = (texts: string[]) => {
    const calls: Record<string, unknown>[] = [];
    let i = 0;
    const query = jest.fn(async (_m: string, p: Record<string, unknown>) => {
      calls.push(p);
      return { read: { text: texts[Math.min(i++, texts.length - 1)], truncated: true } } as never;
    });
    const outputs: { text: string; lines: number }[] = [];
    const errors: unknown[] = [];
    const r = new PaneReader(query, 'w1:p1', (o) => outputs.push(o), (e) => errors.push(e), 1000);
    return { r, calls, outputs, errors, query };
  };
  const tick = async () => {
    // A tick can chain a recent read, its visible fallback and the error
    // handler; flush enough microtask hops for any of those to settle.
    for (let i = 0; i < 10; i++) await Promise.resolve();
  };

  it('reads recent ANSI output and only emits changes', async () => {
    const { r, calls, outputs } = setup(['a', 'a', 'b']);
    r.start();
    await tick();
    expect(calls[0]).toEqual({ pane_id: 'w1:p1', source: 'recent', lines: DEFAULT_LINES, format: 'ansi' });
    jest.advanceTimersByTime(1000);
    await tick();
    jest.advanceTimersByTime(1000);
    await tick();
    expect(outputs.map((o) => o.text)).toEqual(['a', 'b']);
    r.stop();
  });

  it('clears a failed read on the next success even when the text is unchanged', async () => {
    let fail = false;
    const outputs: string[] = [];
    const errors: unknown[] = [];
    const query = jest.fn(async () => {
      if (fail) throw new Error('connection closed: eof');
      return { read: { text: '' } } as never;
    });
    const r = new PaneReader(query, 'w1:p1', (o) => outputs.push(o.text), (e) => errors.push(e), 1000);
    r.start();
    await tick();
    fail = true;
    jest.advanceTimersByTime(1000);
    await tick();
    expect(errors).toHaveLength(1);
    fail = false;
    jest.advanceTimersByTime(1000);
    await tick();
    expect(outputs).toEqual(['', '']);
    r.stop();
  });

  it('grows the window up to the cap', async () => {
    const { r, calls } = setup(['a']);
    r.start();
    await tick();
    while (r.loadMore()) await tick();
    expect(r.windowLines).toBe(MAX_LINES);
    expect(calls[calls.length - 1].lines).toBe(MAX_LINES);
    r.stop();
  });

  it('reads full-screen agent history as plain text with a longer timeout', async () => {
    const timeouts: (number | undefined)[] = [];
    const query = jest.fn(async (_m: string, p: Record<string, unknown>, t?: number) => {
      timeouts.push(t);
      return { read: { text: p.format === 'text' ? 'old\nscreen' : 'screen', truncated: p.format === 'text' } } as never;
    });
    const r = new PaneReader(query, 'w1:p1', () => {}, () => {}, 1000);
    r.start();
    await tick();
    expect(await r.loadHistory()).toEqual({ text: 'old\nscreen', truncated: true, source: 'recent' });
    expect(query.mock.calls[1][1]).toEqual({ pane_id: 'w1:p1', source: 'recent', lines: HISTORY_LINES, format: 'text' });
    expect(timeouts).toEqual([undefined, HISTORY_TIMEOUT_MS]);
    r.stop();
  });

  it('answers a refused history read with the visible screen', async () => {
    const query = jest.fn(async (_m: string, p: Record<string, unknown>) => {
      if (p.source === 'recent') throw new Error('alternate-screen history can only be captured by scrolling while idle');
      return { read: { text: 'screen', truncated: false } };
    }) as never;
    const r = new PaneReader(query, 'w1:p1', () => {}, () => {}, 1000);
    r.start();
    await tick();
    expect(await r.loadHistory()).toEqual({ text: 'screen', truncated: false, source: 'visible', refused: true });
    expect((query as jest.Mock).mock.calls[3][1]).toEqual({ pane_id: 'w1:p1', source: 'visible', format: 'text' });
    r.stop();
  });

  it('does not mark a timed-out read as the not-idle refusal', async () => {
    const query = jest.fn(async (_m: string, p: Record<string, unknown>) => {
      if (p.source === 'recent') throw new Error('pane.read timed out after 25000 ms');
      return { read: { text: 'screen' } };
    }) as never;
    const r = new PaneReader(query, 'w1:p1', () => {}, () => {}, 1000);
    r.start();
    await tick();
    expect(await r.loadHistory()).toEqual({ text: 'screen', truncated: false, source: 'visible' });
    r.stop();
  });

  it('does not treat a transient error that merely mentions idleness as the refusal', async () => {
    const query = jest.fn(async (_m: string, p: Record<string, unknown>) => {
      if (p.source === 'recent') throw new Error('pane.read failed: agent not idle');
      return { read: { text: 'screen' } };
    }) as never;
    const r = new PaneReader(query, 'w1:p1', () => {}, () => {}, 1000);
    r.start();
    await tick();
    expect(await r.loadHistory()).toEqual({ text: 'screen', truncated: false, source: 'visible' });
    r.stop();
  });

  it('rejects a history read with the deep-read error when the screen also fails', async () => {
    const query = jest.fn(async (_m: string, p: Record<string, unknown>) => {
      if (p.source === 'recent') throw new Error('alternate-screen history can only be captured by scrolling while idle');
      throw new Error('pane.read timed out after 25000 ms');
    }) as never;
    const r = new PaneReader(query, 'w1:p1', () => {}, () => {}, 1000);
    r.start();
    await tick();
    await expect(r.loadHistory()).rejects.toThrow('alternate-screen history');
    r.stop();
  });

  it('pages back through server-side history by widening the window', async () => {
    const windows: (number | undefined)[] = [];
    const query = jest.fn(async (_m: string, p: Record<string, unknown>) => {
      if (p.format === 'text') windows.push(p.lines as number | undefined);
      return { read: { text: 'h', truncated: true } };
    }) as never;
    const r = new PaneReader(query, 'w1:p1', () => {}, () => {}, 1000);
    r.start();
    await tick();
    expect(await r.loadHistory()).toEqual({ text: 'h', truncated: true, source: 'recent' });
    expect(r.historyWindow).toBe(HISTORY_LINES);
    await tick();
    expect(await r.loadEarlier()).toEqual({ text: 'h', truncated: true, source: 'recent' });
    expect(r.historyWindow).toBe(HISTORY_LINES * 4);
    await tick();
    expect(await r.loadEarlier()).toEqual({ text: 'h', truncated: true, source: 'recent' });
    expect(r.historyWindow).toBe(MAX_LINES);
    await tick();
    expect(await r.loadEarlier()).toEqual({ text: 'h', truncated: true, source: 'recent' });
    expect(r.historyWindow).toBe(MAX_LINES);
    expect(windows).toEqual([HISTORY_LINES, HISTORY_LINES * 4, MAX_LINES, MAX_LINES]);
    r.stop();
  });

  it('reports a refused paged read as visible like the first page', async () => {
    let refuse = false;
    const query = jest.fn(async (_m: string, p: Record<string, unknown>) => {
      if (p.source === 'recent' && refuse)
        throw new Error('alternate-screen history can only be captured by scrolling while idle');
      return { read: { text: 'h' } };
    }) as never;
    const r = new PaneReader(query, 'w1:p1', () => {}, () => {}, 1000);
    r.start();
    await tick();
    expect(await r.loadEarlier()).toEqual({ text: 'h', truncated: false, source: 'recent' });
    refuse = true;
    await tick();
    expect(await r.loadEarlier()).toEqual({ text: 'h', truncated: false, source: 'visible', refused: true });
    r.stop();
  });

  it('pauses polling while history loads and resumes after', async () => {
    let finish: (v: unknown) => void = () => {};
    const query = jest.fn((_m: string, p: Record<string, unknown>) =>
      p.format === 'text' ? new Promise((res) => (finish = res)) : Promise.resolve({ read: { text: 's' } }),
    ) as never;
    const r = new PaneReader(query, 'w1:p1', () => {}, () => {}, 1000);
    r.start();
    await tick();
    const history = r.loadHistory();
    expect(r.loadHistory()).toBe(history);
    jest.advanceTimersByTime(5000);
    await tick();
    expect((query as jest.Mock).mock.calls.map((c) => c[1].format)).toEqual(['ansi', 'text']);
    finish({ read: { text: 'h' } });
    await history;
    await tick();
    expect((query as jest.Mock).mock.calls.map((c) => c[1].format)).toEqual(['ansi', 'text', 'ansi']);
    r.stop();
  });

  it('resumes polling after a failed history read and starts a fresh one on retry', async () => {
    let fail = true;
    const query = jest.fn(async (_m: string, p: Record<string, unknown>) => {
      if (p.format === 'text' && fail) throw new Error('pane.read timed out after 25000 ms');
      return { read: { text: p.format === 'text' ? 'h' : 's' } };
    }) as never;
    const sources = () => (query as jest.Mock).mock.calls.map((c) => c[1].source);
    const r = new PaneReader(query, 'w1:p1', () => {}, () => {}, 1000);
    r.start();
    await tick();
    await expect(r.loadHistory()).rejects.toThrow('timed out');
    await tick();
    expect(sources()).toEqual(['recent', 'recent', 'visible', 'recent']);
    fail = false;
    expect(await r.loadHistory()).toEqual({ text: 'h', truncated: false, source: 'recent' });
    r.stop();
  });

  it('starts no polls when stopped during a history read', async () => {
    let finish: (v: unknown) => void = () => {};
    const query = jest.fn((_m: string, p: Record<string, unknown>) =>
      p.format === 'text' ? new Promise((res) => (finish = res)) : Promise.resolve({ read: { text: 's' } }),
    ) as never;
    const r = new PaneReader(query, 'w1:p1', () => {}, () => {}, 1000);
    r.start();
    await tick();
    const history = r.loadHistory();
    r.loadMore();
    r.stop();
    finish({ read: { text: 'h' } });
    await history;
    jest.advanceTimersByTime(5000);
    await tick();
    expect((query as jest.Mock).mock.calls.map((c) => c[1].format)).toEqual(['ansi', 'text']);
  });

  it('stops polling and reports errors while running', async () => {
    const query = jest.fn(async () => {
      throw new Error('boom');
    });
    const errors: unknown[] = [];
    const r = new PaneReader(query, 'p', () => {}, (e) => errors.push(e), 1000);
    r.start();
    await tick();
    expect(errors).toHaveLength(1);
    r.stop();
    jest.advanceTimersByTime(5000);
    await tick();
    expect(query).toHaveBeenCalledTimes(2);
  });

  it('falls back to a visible read when the pane refuses a deep one', async () => {
    const query = jest.fn(async (_m: string, p: Record<string, unknown>) => {
      if (p.source === 'recent') throw new Error('alternate-screen history can only be captured by scrolling while idle');
      return { read: { text: 'screen' } };
    }) as never;
    const outputs: PaneOutput[] = [];
    const errors: unknown[] = [];
    const r = new PaneReader(query, 'w1:p1', (o) => outputs.push(o), (e) => errors.push(e), 1000);
    r.start();
    await tick();
    expect(errors).toEqual([]);
    expect(outputs).toEqual([{ text: 'screen', truncated: false, lines: 0, source: 'visible', refused: true }]);
    expect((query as jest.Mock).mock.calls.map((c) => c[1].source)).toEqual(['recent', 'visible']);
    r.stop();
  });

  it('keeps trying the deep read on later ticks while falling back', async () => {
    let refuse = true;
    const query = jest.fn(async (_m: string, p: Record<string, unknown>) => {
      if (p.source === 'recent' && refuse)
        throw new Error('alternate-screen history can only be captured by scrolling while idle');
      return { read: { text: p.source === 'recent' ? 'scrollback' : 'screen' } };
    }) as never;
    const outputs: PaneOutput[] = [];
    const r = new PaneReader(query, 'w1:p1', (o) => outputs.push(o), () => {}, 1000);
    r.start();
    await tick();
    jest.advanceTimersByTime(1000);
    await tick();
    refuse = false;
    jest.advanceTimersByTime(1000);
    await tick();
    expect(outputs.map((o) => [o.source, o.text])).toEqual([
      ['visible', 'screen'],
      ['recent', 'scrollback'],
    ]);
    r.stop();
  });

  it('reports the deep-read error when even the visible read fails', async () => {
    const query = jest.fn(async () => {
      throw new Error('connection closed: eof');
    });
    const errors: unknown[] = [];
    const r = new PaneReader(query, 'p', () => {}, (e) => errors.push(e), 1000);
    r.start();
    await tick();
    expect(errors).toHaveLength(1);
    expect((errors[0] as Error).message).toBe('connection closed: eof');
    r.stop();
  });
});

describe('capText (review M1)', () => {
  it('keeps the newest text, starting at a line boundary', () => {
    expect(capText('short')).toEqual({ text: 'short', capped: false });
    expect(capText('aaaa\nbbbb\ncccc', 7)).toEqual({ text: 'cccc', capped: true });
    expect(capText('x'.repeat(20), 5)).toEqual({ text: 'xxxxx', capped: true });
    const big = 'line\n'.repeat(MAX_TEXT_CHARS / 5 + 10);
    expect(capText(big).text.length).toBeLessThanOrEqual(MAX_TEXT_CHARS);
  });
});
