import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { FlatList, Pressable, Text } from 'react-native';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';

import { HISTORY_LINES, MAX_LINES } from '../live/PaneReader';
import type { LiveSession } from '../live/LiveSession';
import { PaneView, scrollbackHeader } from '../screens/PaneView';
import { cellMetrics } from '../screens/TermView';

const out = (truncated: boolean) => ({ text: 'x', truncated, lines: 300 });

describe('scrollbackHeader', () => {
  it('offers more scrollback while the read is truncated', () => {
    expect(scrollbackHeader(out(true), true, { kind: 'idle' })).toBe('load-more');
  });

  it('marks the start of scrollback only for panes without an agent', () => {
    expect(scrollbackHeader(out(false), false, { kind: 'idle' })).toBe('start');
    expect(scrollbackHeader(out(false), true, { kind: 'idle' })).toBe('load-history');
  });

  it("says the history waits while the agent is busy, since Herdr reads it only when idle", () => {
    expect(scrollbackHeader(out(false), true, { kind: 'idle' }, true)).toBe('history-busy');
    expect(scrollbackHeader(out(false), true, { kind: 'none' }, true)).toBe('history-busy');
    expect(scrollbackHeader(out(false), true, { kind: 'shown', lines: [], partial: false }, true)).toBe('history-shown');
    expect(scrollbackHeader(out(true), true, { kind: 'idle' }, true)).toBe('load-more');
  });

  it('follows the history read', () => {
    expect(scrollbackHeader(out(false), true, { kind: 'loading' })).toBe('history-loading');
    expect(scrollbackHeader(out(false), true, { kind: 'none' })).toBe('history-none');
    expect(scrollbackHeader(out(false), true, { kind: 'unreadable' })).toBe('history-unreadable');
    expect(scrollbackHeader(out(false), true, { kind: 'failed', message: 'x' })).toBe('history-failed');
    expect(scrollbackHeader(out(true), true, { kind: 'shown', lines: [], partial: false })).toBe('history-shown');
    expect(scrollbackHeader(null, true, { kind: 'idle' })).toBe('loading');
  });

  it('keeps the history failure affordance when the poll window is truncated', () => {
    expect(scrollbackHeader(out(true), true, { kind: 'unreadable' })).toBe('history-unreadable');
    expect(scrollbackHeader(out(true), true, { kind: 'failed', message: 'x' })).toBe('history-failed');
    expect(scrollbackHeader(out(true), false, { kind: 'unreadable' })).toBe('history-unreadable');
    expect(scrollbackHeader(out(true), false, { kind: 'failed', message: 'x' })).toBe('history-failed');
    expect(scrollbackHeader(out(true), true, { kind: 'idle' })).toBe('load-more');
    expect(scrollbackHeader(out(true), true, { kind: 'none' })).toBe('load-more');
  });

  it('explains a pane whose app owns the screen only for the documented refusal', () => {
    expect(scrollbackHeader({ ...out(false), source: 'visible' }, true, { kind: 'idle' }, true)).toBe('history-busy');
    expect(scrollbackHeader({ ...out(false), source: 'visible' }, true, { kind: 'screen' })).toBe('history-screen');
    expect(scrollbackHeader({ ...out(false), source: 'visible', refused: true }, false, { kind: 'idle' })).toBe(
      'history-screen',
    );
    expect(scrollbackHeader({ ...out(false), source: 'visible' }, false, { kind: 'idle' })).toBe('history-unreadable');
    expect(scrollbackHeader({ ...out(false), source: 'recent' }, false, { kind: 'idle' })).toBe('start');
  });

  it('says when an earlier history page is on its way', () => {
    expect(scrollbackHeader(out(false), true, { kind: 'shown', lines: [], partial: true, loadingEarlier: true })).toBe(
      'history-earlier',
    );
    expect(scrollbackHeader(out(false), true, { kind: 'shown', lines: [], partial: true })).toBe('history-shown');
    expect(scrollbackHeader(out(false), true, { kind: 'shown', lines: [], partial: false, end: true })).toBe(
      'history-end',
    );
  });

  it('says why paging earlier is blocked while the page stays up', () => {
    expect(scrollbackHeader(out(false), true, { kind: 'shown', lines: [], partial: true, blocked: 'screen' })).toBe(
      'history-screen',
    );
    expect(scrollbackHeader(out(false), true, { kind: 'shown', lines: [], partial: true, blocked: 'unreadable' })).toBe(
      'history-unreadable',
    );
  });
});

describe('PaneView history', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  const screen = 'row1\nrow2\nrow3\n';
  const history = Array.from({ length: 12 }, (_, i) => `h${i}`).join('\n');

  async function render(historyText: string | Error, truncated = false, footer?: (poke: () => void) => React.ReactNode) {
    const query = jest.fn(async (_m: string, p: Record<string, unknown>) => {
      if (p.format !== 'text') return { read: { text: screen, truncated: false } };
      if (historyText instanceof Error) throw historyText;
      return { read: { text: historyText, truncated } };
    });
    const live = { query } as unknown as LiveSession;
    let r: ReactTestRenderer | undefined;
    await act(async () => {
      r = create(<PaneView live={live} paneId="w1:p1" agent="claude" footer={footer} />);
    });
    return r!;
  }
  const data = (r: ReactTestRenderer) => r.root.findByProps({ testID: 'pane-output' }).props.data as unknown[];
  const press = async (r: ReactTestRenderer, testID: string) => {
    await act(async () => {
      r.root.findByProps({ testID }).props.onPress();
    });
  };
  const texts = (r: ReactTestRenderer) => {
    const flat = (c: unknown): string =>
      typeof c === 'string' || typeof c === 'number'
        ? String(c)
        : Array.isArray(c)
          ? c.map(flat).join('')
          : c && typeof c === 'object' && 'props' in c
            ? flat((c as { props: { children?: unknown } }).props.children)
            : '';
    return r.root.findAll((n) => n.type === Text && n.parent?.type !== Text).map((n) => flat(n.props.children));
  };

  it('shows the agent history, then returns to the live screen', async () => {
    const r = await render(history);
    expect(data(r)).toHaveLength(3);
    await press(r, 'load-history');
    expect(data(r)).toHaveLength(12);
    expect(texts(r)).toContain('Agent history (plain text) · Back to live');
    await press(r, 'history-back');
    expect(data(r)).toHaveLength(3);
    act(() => r.unmount());
  });

  it('keeps a way back to live in view and offers to page earlier when partial', async () => {
    const r = await render(history, true);
    await press(r, 'load-history');
    expect(texts(r)).toContain('Agent history, partial (plain text) · Load earlier');
    expect(texts(r)).toContain('↓ Back to live');
    await press(r, 'jump-bottom');
    expect(data(r)).toHaveLength(3);
    act(() => r.unmount());
  });

  it('pages earlier through server-side history and holds the reading place', async () => {
    const wide = Array.from({ length: 20 }, (_, i) => `h${i}`).join('\n');
    const wider = Array.from({ length: 26 }, (_, i) => `w${i}`).join('\n');
    const query = jest.fn(async (_m: string, p: Record<string, unknown>) => {
      if (p.format === 'text') {
        if (p.source === 'visible') return { read: { text: screen } };
        let text = history;
        if ((p.lines as number) > HISTORY_LINES) text = wide;
        if ((p.lines as number) > 4_000) text = wider;
        return { read: { text, truncated: true } };
      }
      return { read: { text: screen, truncated: false } };
    });
    const live = { query } as unknown as LiveSession;
    const offset = jest.spyOn(FlatList.prototype, 'scrollToOffset').mockImplementation(() => {});
    let r: ReactTestRenderer | undefined;
    await act(async () => {
      r = create(<PaneView live={live} paneId="w1:p1" agent="claude" />);
    });
    const list = () => r!.root.findByProps({ testID: 'pane-output' }).props;
    const h = cellMetrics(12).h;
    await press(r!, 'load-history');
    expect(data(r!)).toHaveLength(12);
    await press(r!, 'load-earlier');
    expect(data(r!)).toHaveLength(20);
    expect(texts(r!)).toContain('Agent history, partial (plain text) · Load earlier');
    act(() => list().onContentSizeChange(0, 20 * h + 500));
    expect(offset).toHaveBeenCalledWith({ offset: (20 - 12) * h, animated: false });
    await press(r!, 'load-earlier');
    expect(data(r!)).toHaveLength(26);
    expect(texts(r!)).toContain('Agent history, partial (plain text) · Load earlier');
    act(() => r!.unmount());
    offset.mockRestore();
  });

  it('keeps the mount timeout from consuming a paging restore', async () => {
    const pending: ((v: unknown) => void)[] = [];
    const query = jest.fn(async (_m: string, p: Record<string, unknown>) => {
      if (p.format !== 'text') return { read: { text: screen, truncated: false } };
      return new Promise((res) => pending.push(res));
    });
    const live = { query } as unknown as LiveSession;
    const offset = jest.spyOn(FlatList.prototype, 'scrollToOffset').mockImplementation(() => {});
    let r: ReactTestRenderer | undefined;
    await act(async () => {
      r = create(<PaneView live={live} paneId="w1:p1" agent="claude" />);
    });
    const list = () => r!.root.findByProps({ testID: 'pane-output' }).props;
    const h = cellMetrics(12).h;
    const earlier = Array.from({ length: 20 }, (_, i) => `w${i}`).join('\n');
    await press(r!, 'load-history');
    pending.shift()!({ read: { text: history, truncated: true } });
    await act(async () => {
      for (let i = 0; i < 10; i++) await Promise.resolve();
    });
    expect(data(r!)).toHaveLength(12);
    await press(r!, 'load-earlier');
    pending.shift()!({ read: { text: earlier, truncated: true } });
    await act(async () => {
      for (let i = 0; i < 10; i++) await Promise.resolve();
    });
    expect(data(r!)).toHaveLength(20);
    offset.mockClear();
    await act(async () => {
      jest.advanceTimersByTime(3000);
    });
    expect(offset).not.toHaveBeenCalled();
    act(() => list().onContentSizeChange(0, 20 * h));
    expect(offset).toHaveBeenCalledWith({ offset: (20 - 12) * h, animated: false });
    act(() => r!.unmount());
    offset.mockRestore();
  });

  it('does not scroll to a stale place after leaving the history page', async () => {
    const wide = Array.from({ length: 20 }, (_, i) => `h${i}`).join('\n');
    const query = jest.fn(async (_m: string, p: Record<string, unknown>) => {
      if (p.format === 'text') {
        if (p.source === 'visible') return { read: { text: screen } };
        return { read: { text: (p.lines as number) > HISTORY_LINES ? wide : history, truncated: true } };
      }
      return { read: { text: screen, truncated: false } };
    });
    const live = { query } as unknown as LiveSession;
    const offset = jest.spyOn(FlatList.prototype, 'scrollToOffset').mockImplementation(() => {});
    const toEnd = jest.spyOn(FlatList.prototype, 'scrollToEnd').mockImplementation(() => {});
    let r: ReactTestRenderer | undefined;
    await act(async () => {
      r = create(
        <PaneView
          live={live}
          paneId="w1:p1"
          agent="claude"
          footer={(poke) => <Pressable testID="send" onPress={poke} />}
        />,
      );
    });
    const list = () => r!.root.findByProps({ testID: 'pane-output' }).props;
    const h = cellMetrics(12).h;
    await press(r!, 'load-history');
    await press(r!, 'load-earlier');
    expect(data(r!)).toHaveLength(20);
    await press(r!, 'send');
    expect(data(r!)).toHaveLength(3);
    offset.mockClear();
    toEnd.mockClear();
    act(() => list().onContentSizeChange(0, 20 * h + 500));
    expect(toEnd).toHaveBeenCalled();
    expect(offset).not.toHaveBeenCalled();
    act(() => r!.unmount());
    offset.mockRestore();
    toEnd.mockRestore();
  });

  // Lays out ~1 MB of text; the default 5 s timeout is tight under parallel workers.
  it('ends the page honestly when a paged re-read brings nothing older', async () => {
    const long = Array.from({ length: 12 }, (_, i) => `h${i}${'x'.repeat(90_000)}`).join('\n');
    const query = jest.fn(async (_m: string, p: Record<string, unknown>) => {
      if (p.format === 'text') return { read: { text: long, truncated: true } };
      return { read: { text: screen, truncated: false } };
    });
    const live = { query } as unknown as LiveSession;
    let r: ReactTestRenderer | undefined;
    await act(async () => {
      r = create(<PaneView live={live} paneId="w1:p1" agent="claude" />);
    });
    await press(r!, 'load-history');
    const rows = data(r!).length;
    expect(rows).toBeGreaterThan(3);
    expect(texts(r!)).toContain('Agent history, partial (plain text) · Load earlier');
    await press(r!, 'load-earlier');
    expect(data(r!).length).toBe(rows);
    expect(texts(r!)).toContain('Older output is beyond the readable history cap');
    expect(r!.root.findAll((n) => (n.props as { testID?: string }).testID === 'load-earlier')).toHaveLength(0);
    expect(texts(r!)).toContain('↓ Back to live');
    act(() => r!.unmount());
  }, 20_000);

  it('answers a refused history read with the screen and an honest header', async () => {
    const query = jest.fn(async (_m: string, p: Record<string, unknown>) => {
      if (p.source === 'recent') throw new Error('alternate-screen history can only be captured by scrolling while idle');
      return { read: { text: screen, truncated: false } };
    });
    const live = { query } as unknown as LiveSession;
    let r: ReactTestRenderer | undefined;
    await act(async () => {
      r = create(<PaneView live={live} paneId="w1:p1" agent="claude" />);
    });
    expect(data(r!)).toHaveLength(3);
    await press(r!, 'load-history');
    expect(data(r!)).toHaveLength(3);
    expect(texts(r!)).toContain("Older output is unreadable while the pane's app owns the screen · Retry");
    act(() => r!.unmount());
  });

  it('keeps the shown page when a paged read is refused until the pane frees up', async () => {
    const wide = Array.from({ length: 20 }, (_, i) => `h${i}`).join('\n');
    let awake = false;
    const query = jest.fn(async (_m: string, p: Record<string, unknown>) => {
      if (p.source === 'recent' && awake)
        throw new Error('alternate-screen history can only be captured by scrolling while idle');
      if (p.format === 'text') return { read: { text: (p.lines as number) > HISTORY_LINES ? wide : history, truncated: true } };
      return { read: { text: screen, truncated: false } };
    });
    const live = { query } as unknown as LiveSession;
    let r: ReactTestRenderer | undefined;
    await act(async () => {
      r = create(<PaneView live={live} paneId="w1:p1" agent="claude" />);
    });
    await press(r!, 'load-history');
    expect(data(r!)).toHaveLength(12);
    awake = true;
    await act(async () => {
      jest.advanceTimersByTime(1000);
    });
    await press(r!, 'load-earlier');
    expect(data(r!)).toHaveLength(12);
    expect(texts(r!)).toContain("Older output is unreadable while the pane's app owns the screen · Retry");
    awake = false;
    await act(async () => {
      jest.advanceTimersByTime(1000);
    });
    expect(data(r!)).toHaveLength(12);
    expect(texts(r!)).toContain('Agent history, partial (plain text) · Load earlier');
    await press(r!, 'load-earlier');
    expect(data(r!)).toHaveLength(20);
    act(() => r!.unmount());
  });

  it('keeps the shown page when a paged read fails, with neutral wording', async () => {
    const wide = Array.from({ length: 20 }, (_, i) => `h${i}`).join('\n');
    let fail = false;
    const query = jest.fn(async (_m: string, p: Record<string, unknown>) => {
      if (p.format === 'text' && fail) throw new Error('pane.read timed out after 25000 ms');
      if (p.format === 'text') return { read: { text: (p.lines as number) > HISTORY_LINES ? wide : history, truncated: true } };
      return { read: { text: screen, truncated: false } };
    });
    const live = { query } as unknown as LiveSession;
    let r: ReactTestRenderer | undefined;
    await act(async () => {
      r = create(<PaneView live={live} paneId="w1:p1" agent="claude" />);
    });
    await press(r!, 'load-history');
    expect(data(r!)).toHaveLength(12);
    fail = true;
    await press(r!, 'load-earlier');
    expect(data(r!)).toHaveLength(12);
    expect(texts(r!)).toContain('Older output is temporarily unreadable · Retry');
    expect(texts(r!).some((t) => t.includes('owns the screen') || t.includes("Couldn't load"))).toBe(false);
    fail = false;
    await press(r!, 'load-history');
    expect(data(r!)).toHaveLength(20);
    act(() => r!.unmount());
  });

  it('keeps Retry working at the history-window cap by re-reading the same window', async () => {
    const wide = Array.from({ length: 20 }, (_, i) => `h${i}`).join('\n');
    let fail = false;
    const reads: (number | undefined)[] = [];
    const query = jest.fn(async (_m: string, p: Record<string, unknown>) => {
      if (p.format === 'text') {
        if (p.source === 'recent') reads.push(p.lines as number | undefined);
        if (fail) throw new Error('pane.read timed out after 25000 ms');
        return { read: { text: (p.lines as number) > HISTORY_LINES ? wide : history, truncated: true } };
      }
      return { read: { text: screen, truncated: false } };
    });
    const live = { query } as unknown as LiveSession;
    let r: ReactTestRenderer | undefined;
    await act(async () => {
      r = create(<PaneView live={live} paneId="w1:p1" agent="claude" />);
    });
    await press(r!, 'load-history');
    expect(data(r!)).toHaveLength(12);
    fail = true;
    await press(r!, 'load-earlier');
    expect(data(r!)).toHaveLength(12);
    expect(texts(r!)).toContain('Older output is temporarily unreadable · Retry');
    await press(r!, 'load-history');
    expect(data(r!)).toHaveLength(12);
    expect(texts(r!)).toContain('Older output is temporarily unreadable · Retry');
    const atCap = reads.length;
    expect(reads[atCap - 1]).toBe(MAX_LINES);
    await press(r!, 'load-history');
    expect(reads.length).toBe(atCap + 1);
    expect(reads[reads.length - 1]).toBe(MAX_LINES);
    expect(data(r!)).toHaveLength(12);
    expect(texts(r!)).toContain('Older output is temporarily unreadable · Retry');
    act(() => r!.unmount());
  });

  it('still offers Load earlier after refused retries burn the paging window', async () => {
    const wide = Array.from({ length: 20 }, (_, i) => `h${i}`).join('\n');
    let awake = false;
    const query = jest.fn(async (_m: string, p: Record<string, unknown>) => {
      if (p.source === 'recent' && awake)
        throw new Error('alternate-screen history can only be captured by scrolling while idle');
      if (p.format === 'text') return { read: { text: (p.lines as number) > HISTORY_LINES ? wide : history, truncated: true } };
      return { read: { text: screen, truncated: false } };
    });
    const live = { query } as unknown as LiveSession;
    let r: ReactTestRenderer | undefined;
    await act(async () => {
      r = create(<PaneView live={live} paneId="w1:p1" agent="claude" />);
    });
    await press(r!, 'load-history');
    expect(data(r!)).toHaveLength(12);
    awake = true;
    await press(r!, 'load-earlier');
    expect(texts(r!)).toContain("Older output is unreadable while the pane's app owns the screen · Retry");
    await press(r!, 'load-history');
    expect(texts(r!)).toContain("Older output is unreadable while the pane's app owns the screen · Retry");
    awake = false;
    await act(async () => {
      jest.advanceTimersByTime(1000);
    });
    expect(texts(r!)).toContain('Agent history, partial (plain text) · Load earlier');
    expect(texts(r!)).not.toContain('Agent history, partial (plain text) · Back to live');
    await press(r!, 'load-earlier');
    expect(data(r!)).toHaveLength(20);
    act(() => r!.unmount());
  });

  it('does not resurrect the history page when the reader goes back to live mid-read', async () => {
    const wide = Array.from({ length: 20 }, (_, i) => `h${i}`).join('\n');
    let release: (v: unknown) => void = () => {};
    const query = jest.fn(async (_m: string, p: Record<string, unknown>) => {
      if (p.format === 'text' && (p.lines as number) > HISTORY_LINES) return new Promise((res) => (release = res));
      if (p.format === 'text') return { read: { text: history, truncated: true } };
      return { read: { text: screen, truncated: false } };
    });
    const live = { query } as unknown as LiveSession;
    let r: ReactTestRenderer | undefined;
    await act(async () => {
      r = create(<PaneView live={live} paneId="w1:p1" agent="claude" />);
    });
    await press(r!, 'load-history');
    expect(data(r!)).toHaveLength(12);
    await press(r!, 'load-earlier');
    expect(texts(r!)).toContain('Loading earlier history…');
    await press(r!, 'jump-bottom');
    expect(data(r!)).toHaveLength(3);
    await act(async () => {
      release({ read: { text: wide, truncated: true } });
      for (let i = 0; i < 10; i++) await Promise.resolve();
    });
    expect(data(r!)).toHaveLength(3);
    expect(texts(r!).some((t) => t.includes('Agent history'))).toBe(false);
    act(() => r!.unmount());
  });

  it('clears the screen-owned state once a recent read succeeds again', async () => {
    let refuse = true;
    const query = jest.fn(async (_m: string, p: Record<string, unknown>) => {
      if (p.source === 'recent' && refuse)
        throw new Error('alternate-screen history can only be captured by scrolling while idle');
      return { read: { text: p.format === 'text' ? history : screen, truncated: p.format === 'text' } };
    });
    const live = { query } as unknown as LiveSession;
    let r: ReactTestRenderer | undefined;
    await act(async () => {
      r = create(<PaneView live={live} paneId="w1:p1" agent="claude" />);
    });
    await press(r!, 'load-history');
    expect(data(r!)).toHaveLength(3);
    expect(texts(r!)).toContain("Older output is unreadable while the pane's app owns the screen · Retry");
    refuse = false;
    await act(async () => {
      jest.advanceTimersByTime(1000);
    });
    expect(texts(r!).some((t) => t.includes('Load agent history'))).toBe(true);
    expect(texts(r!).some((t) => t.includes('owns the screen'))).toBe(false);
    act(() => r!.unmount());
  });

  it('answers a timed-out history read with neutral wording, not a screen claim', async () => {
    const query = jest.fn(async (_m: string, p: Record<string, unknown>) => {
      if (p.source === 'recent' && p.format === 'text') throw new Error('pane.read timed out after 25000 ms');
      return { read: { text: screen, truncated: false } };
    });
    const live = { query } as unknown as LiveSession;
    let r: ReactTestRenderer | undefined;
    await act(async () => {
      r = create(<PaneView live={live} paneId="w1:p1" agent="claude" />);
    });
    await press(r!, 'load-history');
    expect(data(r!)).toHaveLength(3);
    expect(texts(r!)).toContain('Older output is temporarily unreadable · Retry');
    expect(texts(r!).some((t) => t.includes('owns the screen') || t.includes("Couldn't load"))).toBe(false);
    act(() => r!.unmount());
  });

  it('keeps the history Retry affordance when the poll window later becomes truncated', async () => {
    let truncatedPoll = false;
    let textReads = 0;
    const query = jest.fn(async (_m: string, p: Record<string, unknown>) => {
      if (p.format === 'text') {
        textReads++;
        if (p.source === 'recent') throw new Error('pane.read timed out after 25000 ms');
        return { read: { text: screen, truncated: false } };
      }
      return { read: { text: screen, truncated: truncatedPoll } };
    });
    const live = { query } as unknown as LiveSession;
    let r: ReactTestRenderer | undefined;
    await act(async () => {
      r = create(<PaneView live={live} paneId="w1:p1" agent="claude" />);
    });
    await press(r!, 'load-history');
    expect(texts(r!)).toContain('Older output is temporarily unreadable · Retry');
    truncatedPoll = true;
    await act(async () => {
      jest.advanceTimersByTime(1000);
    });
    expect(texts(r!).some((t) => t.includes('Load more scrollback'))).toBe(false);
    expect(texts(r!)).toContain('Older output is temporarily unreadable · Retry');
    await press(r!, 'load-history');
    expect(textReads).toBe(4);
    expect(texts(r!)).toContain('Older output is temporarily unreadable · Retry');
    act(() => r!.unmount());
  });

  it('marks a plain pane after a transient poll failure as unreadable, then recovers', async () => {
    let fail = false;
    const query = jest.fn(async (_m: string, p: Record<string, unknown>) => {
      if (p.source === 'recent' && p.format === 'ansi' && fail) throw new Error('pane.read timed out after 25000 ms');
      return { read: { text: screen, truncated: false } };
    });
    const live = { query } as unknown as LiveSession;
    let r: ReactTestRenderer | undefined;
    await act(async () => {
      r = create(<PaneView live={live} paneId="w1:p1" />);
    });
    expect(texts(r!)).toContain('Start of scrollback');
    fail = true;
    await act(async () => {
      jest.advanceTimersByTime(1000);
    });
    expect(texts(r!)).toContain('Older output is temporarily unreadable · Retry');
    expect(texts(r!).some((t) => t.includes('owns the screen'))).toBe(false);
    fail = false;
    await act(async () => {
      jest.advanceTimersByTime(1000);
    });
    expect(texts(r!)).toContain('Start of scrollback');
    act(() => r!.unmount());
  });

  it('renders a pane without an agent through the visible fallback', async () => {
    const query = jest.fn(async (_m: string, p: Record<string, unknown>) => {
      if (p.source === 'recent') throw new Error('alternate-screen history can only be captured by scrolling while idle');
      return { read: { text: screen, truncated: false } };
    });
    const live = { query } as unknown as LiveSession;
    let r: ReactTestRenderer | undefined;
    await act(async () => {
      r = create(<PaneView live={live} paneId="w1:p1" />);
    });
    expect(data(r!)).toHaveLength(3);
    expect(texts(r!)).toContain("Older output is unreadable while the pane's app owns the screen · Retry");
    expect(texts(r!).some((t) => t.includes('boom') || t.toLowerCase().includes('error'))).toBe(false);
    act(() => r!.unmount());
  });

  it('uses neutral history copy on panes without an agent', async () => {
    const pending: ((v: unknown) => void)[] = [];
    const earlier = Array.from({ length: 12 }, (_, i) => `h${i}`).join('\n');
    const fuller = Array.from({ length: 16 }, (_, i) => `f${i}`).join('\n');
    const query = jest.fn(async (_m: string, p: Record<string, unknown>) => {
      if (p.source === 'recent' && p.format === 'ansi') throw new Error('pane.read timed out after 25000 ms');
      if (p.format === 'text') return new Promise((res) => pending.push(res));
      return { read: { text: screen, truncated: false } };
    });
    const live = { query } as unknown as LiveSession;
    let r: ReactTestRenderer | undefined;
    await act(async () => {
      r = create(<PaneView live={live} paneId="w1:p1" />);
    });
    expect(texts(r!)).toContain('Older output is temporarily unreadable · Retry');
    await press(r!, 'load-history');
    expect(texts(r!)).toContain('Loading history…');
    pending.shift()!({ read: { text: screen, truncated: false } });
    await act(async () => {
      for (let i = 0; i < 10; i++) await Promise.resolve();
    });
    expect(texts(r!)).toContain('No older history · Retry');
    expect(texts(r!).some((t) => t.toLowerCase().includes('agent'))).toBe(false);
    await press(r!, 'load-history');
    expect(texts(r!)).toContain('Loading history…');
    pending.shift()!({ read: { text: earlier, truncated: true } });
    await act(async () => {
      for (let i = 0; i < 10; i++) await Promise.resolve();
    });
    expect(texts(r!)).toContain('History, partial (plain text) · Load earlier');
    expect(texts(r!).some((t) => t.toLowerCase().includes('agent'))).toBe(false);
    await press(r!, 'load-earlier');
    pending.shift()!({ read: { text: fuller, truncated: false } });
    await act(async () => {
      for (let i = 0; i < 10; i++) await Promise.resolve();
    });
    expect(texts(r!)).toContain('History (plain text) · Back to live');
    expect(texts(r!).some((t) => t.toLowerCase().includes('agent'))).toBe(false);
    act(() => r!.unmount());
  });

  it('uses neutral busy copy on panes without an agent', async () => {
    const query = jest.fn(async (_m: string, p: Record<string, unknown>) => {
      if (p.source === 'recent') throw new Error('alternate-screen history can only be captured by scrolling while idle');
      return { read: { text: screen, truncated: false } };
    });
    const live = { query } as unknown as LiveSession;
    let r: ReactTestRenderer | undefined;
    await act(async () => {
      r = create(<PaneView live={live} paneId="w1:p1" agentStatus="working" />);
    });
    expect(texts(r!)).toContain("Older output is unreadable while the pane's app owns the screen · Retry");
    await press(r!, 'load-history');
    expect(r!.root.findByProps({ testID: 'history-busy' }).props.children).toBe('History loads when the pane is idle');
    expect(texts(r!).some((t) => t.toLowerCase().includes('agent'))).toBe(false);
    act(() => r!.unmount());
  });

  it('returns to live when input is sent from the composer', async () => {
    const r = await render(history, false, (poke) => <Pressable testID="send" onPress={poke} />);
    await press(r, 'load-history');
    expect(data(r)).toHaveLength(12);
    await press(r, 'send');
    expect(data(r)).toHaveLength(3);
    act(() => r.unmount());
  });

  it('stays on live when the user leaves while a history load is pending', async () => {
    const pending: ((v: unknown) => void)[] = [];
    const query = jest.fn(async (_m: string, p: Record<string, unknown>) => {
      if (p.format !== 'text') return { read: { text: screen, truncated: false } };
      return new Promise((res) => pending.push(res));
    });
    const live = { query } as unknown as LiveSession;
    let r: ReactTestRenderer | undefined;
    await act(async () => {
      r = create(<PaneView live={live} paneId="w1:p1" agent="claude" />);
    });
    const list = () => r!.root.findByProps({ testID: 'pane-output' }).props;
    await press(r!, 'load-history');
    expect(texts(r!)).toContain('Loading agent history…');
    expect(data(r!)).toHaveLength(3);
    act(() => list().onScrollBeginDrag());
    act(() =>
      list().onScroll({
        nativeEvent: { contentOffset: { y: 0 }, contentSize: { height: 1000 }, layoutMeasurement: { height: 500 } },
      }),
    );
    act(() => list().onScrollEndDrag());
    await press(r!, 'jump-bottom');
    expect(data(r!)).toHaveLength(3);
    pending.shift()!({ read: { text: history, truncated: false } });
    await act(async () => {
      for (let i = 0; i < 10; i++) await Promise.resolve();
    });
    expect(data(r!)).toHaveLength(3);
    expect(texts(r!).some((t) => t.includes('Back to live'))).toBe(false);
    act(() => r!.unmount());
  });

  it('stays on live when input is sent while a history load is pending', async () => {
    const pending: ((v: unknown) => void)[] = [];
    const query = jest.fn(async (_m: string, p: Record<string, unknown>) => {
      if (p.format !== 'text') return { read: { text: screen, truncated: false } };
      return new Promise((res) => pending.push(res));
    });
    const live = { query } as unknown as LiveSession;
    let r: ReactTestRenderer | undefined;
    await act(async () => {
      r = create(
        <PaneView live={live} paneId="w1:p1" agent="claude" footer={(poke) => <Pressable testID="send" onPress={poke} />} />,
      );
    });
    await press(r!, 'load-history');
    expect(texts(r!)).toContain('Loading agent history…');
    expect(data(r!)).toHaveLength(3);
    await press(r!, 'send');
    expect(data(r!)).toHaveLength(3);
    pending.shift()!({ read: { text: history, truncated: false } });
    await act(async () => {
      for (let i = 0; i < 10; i++) await Promise.resolve();
    });
    expect(data(r!)).toHaveLength(3);
    expect(texts(r!).some((t) => t.includes('Back to live'))).toBe(false);
    act(() => r!.unmount());
  });

  it("doesn't re-arm follow when a stale load settles after the user left", async () => {
    const pending: ((v: unknown) => void)[] = [];
    const query = jest.fn(async (_m: string, p: Record<string, unknown>) => {
      if (p.format !== 'text') return { read: { text: screen, truncated: false } };
      return new Promise((res) => pending.push(res));
    });
    const live = { query } as unknown as LiveSession;
    const end = jest.spyOn(FlatList.prototype, 'scrollToEnd').mockImplementation(() => {});
    let r: ReactTestRenderer | undefined;
    await act(async () => {
      r = create(<PaneView live={live} paneId="w1:p1" agent="claude" />);
    });
    const list = () => r!.root.findByProps({ testID: 'pane-output' }).props;
    const up = () => {
      act(() => list().onScrollBeginDrag());
      act(() =>
        list().onScroll({
          nativeEvent: { contentOffset: { y: 0 }, contentSize: { height: 1000 }, layoutMeasurement: { height: 500 } },
        }),
      );
      act(() => list().onScrollEndDrag());
    };
    up();
    await press(r!, 'load-history');
    await press(r!, 'jump-bottom');
    end.mockClear();
    up();
    pending.shift()!({ read: { text: history, truncated: false } });
    await act(async () => {
      for (let i = 0; i < 10; i++) await Promise.resolve();
    });
    expect(data(r!)).toHaveLength(3);
    act(() => list().onContentSizeChange(0, 1000));
    expect(end).not.toHaveBeenCalled();
    act(() => r!.unmount());
    end.mockRestore();
  });

  it('reports a failed read and offers a retry', async () => {
    const r = await render(new Error('pane.read timed out after 25000 ms'));
    await press(r, 'load-history');
    expect(texts(r)).toContain("Couldn't load history · Retry");
    expect(texts(r).some((t) => t.includes('timed out after 25000 ms'))).toBe(true);
    act(() => r.unmount());
  });

  it('reports a failed read on a pane without an agent in neutral words', async () => {
    const query = jest.fn(async (_m: string, p: Record<string, unknown>) => {
      if (p.format === 'text' || (p.source === 'recent' && p.format === 'ansi'))
        throw new Error('pane.read timed out after 25000 ms');
      return { read: { text: screen, truncated: false } };
    });
    const live = { query } as unknown as LiveSession;
    let r: ReactTestRenderer | undefined;
    await act(async () => {
      r = create(<PaneView live={live} paneId="w1:p1" />);
    });
    expect(texts(r!)).toContain('Older output is temporarily unreadable · Retry');
    await press(r!, 'load-history');
    expect(texts(r!).some((t) => t.includes("Couldn't load history: pane.read timed out"))).toBe(true);
    expect(texts(r!).some((t) => t.toLowerCase().includes('agent'))).toBe(false);
    act(() => r!.unmount());
  });

  it('says so when the read brings nothing older than the screen', async () => {
    const r = await render(screen);
    await press(r, 'load-history');
    expect(data(r)).toHaveLength(3);
    expect(texts(r)).toContain('No older agent history · Retry');
    act(() => r.unmount());
  });
});

describe('PaneView kept rows', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  const dir = join(__dirname, 'fixtures', 'claude-fullscreen', 'popup');
  const frames = readdirSync(dir)
    .sort()
    .map((f) => readFileSync(join(dir, f), 'utf8'));

  it('shows what scrolled off a full-screen agent above its screen, and why there is no more', async () => {
    let n = 0;
    const query = jest.fn(async () => ({ read: { text: frames[Math.min(n++, frames.length - 1)], truncated: false } }));
    const live = { query } as unknown as LiveSession;
    let r: ReactTestRenderer | undefined;
    await act(async () => {
      r = create(<PaneView live={live} paneId="w1:p1" agent="claude" agentStatus="blocked" />);
    });
    for (let i = 1; i < frames.length; i++) {
      await act(async () => {
        jest.advanceTimersByTime(1000);
      });
    }
    const data = r!.root.findByProps({ testID: 'pane-output' }).props.data as unknown[];
    expect(data).toHaveLength(14 + 40);
    expect(r!.root.findByProps({ testID: 'history-busy' }).props.children).toBe(
      'Earlier output loads when the agent is idle',
    );
    act(() => r!.unmount());
  });

  it('keeps nothing for a pane without an agent', async () => {
    let n = 0;
    const query = jest.fn(async () => ({ read: { text: frames[Math.min(n++, frames.length - 1)], truncated: false } }));
    const live = { query } as unknown as LiveSession;
    let r: ReactTestRenderer | undefined;
    await act(async () => {
      r = create(<PaneView live={live} paneId="w1:p2" />);
    });
    for (let i = 1; i < frames.length; i++) {
      await act(async () => {
        jest.advanceTimersByTime(1000);
      });
    }
    expect(r!.root.findByProps({ testID: 'pane-output' }).props.data).toHaveLength(40);
    act(() => r!.unmount());
  });
});

describe('PaneView following the end', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  const scrolled = (y: number) => ({
    nativeEvent: { contentOffset: { y }, contentSize: { height: 2000 }, layoutMeasurement: { height: 500 } },
  });

  it('keeps following through its own scrolls, and stops only when the reader scrolls away', async () => {
    const query = jest.fn(async () => ({ read: { text: 'a\nb\n', truncated: false } }));
    const live = { query } as unknown as LiveSession;
    let r: ReactTestRenderer | undefined;
    await act(async () => {
      r = create(<PaneView live={live} paneId="w1:p4" agent="claude" />);
    });
    const list = () => r!.root.findByProps({ testID: 'pane-output' }).props;
    const latest = () => r!.root.findAllByProps({ testID: 'jump-bottom' }).length > 0;
    act(() => list().onScroll(scrolled(1200)));
    expect(latest()).toBe(false);
    act(() => list().onScrollBeginDrag());
    act(() => list().onScroll(scrolled(900)));
    act(() => list().onScrollEndDrag());
    expect(latest()).toBe(true);
    act(() => list().onMomentumScrollBegin());
    act(() => list().onScroll(scrolled(800)));
    act(() => list().onMomentumScrollEnd());
    expect(latest()).toBe(true);
    act(() => list().onScroll(scrolled(1500)));
    expect(latest()).toBe(false);
    act(() => r!.unmount());
  });

  it('follows again after ↓ Latest even when a fling never reported its end', async () => {
    const query = jest.fn(async () => ({ read: { text: 'a\nb\n', truncated: false } }));
    const live = { query } as unknown as LiveSession;
    let r: ReactTestRenderer | undefined;
    await act(async () => {
      r = create(<PaneView live={live} paneId="w1:p5" agent="claude" />);
    });
    const list = () => r!.root.findByProps({ testID: 'pane-output' }).props;
    const latest = () => r!.root.findAllByProps({ testID: 'jump-bottom' }).length > 0;
    act(() => list().onScrollBeginDrag());
    act(() => list().onScroll(scrolled(900)));
    act(() => list().onScrollEndDrag());
    act(() => list().onMomentumScrollBegin());
    act(() => r!.root.findByProps({ testID: 'jump-bottom' }).props.onPress());
    expect(latest()).toBe(false);
    act(() => list().onScroll(scrolled(1300)));
    expect(latest()).toBe(false);
    act(() => r!.unmount());
  });

  it("doesn't pull a drag in progress back to the end as the output grows", async () => {
    const end = jest.spyOn(FlatList.prototype, 'scrollToEnd').mockImplementation(() => {});
    const query = jest.fn(async () => ({ read: { text: 'a\nb\n', truncated: false } }));
    const live = { query } as unknown as LiveSession;
    let r: ReactTestRenderer | undefined;
    await act(async () => {
      r = create(<PaneView live={live} paneId="w1:p3" agent="claude" />);
    });
    const list = () => r!.root.findByProps({ testID: 'pane-output' }).props;
    end.mockClear();
    act(() => list().onContentSizeChange(0, 1000));
    expect(end).toHaveBeenCalledTimes(1);
    act(() => list().onScrollBeginDrag());
    act(() => list().onContentSizeChange(0, 1100));
    expect(end).toHaveBeenCalledTimes(1);
    act(() => list().onScrollEndDrag());
    act(() => list().onContentSizeChange(0, 1200));
    expect(end).toHaveBeenCalledTimes(2);
    act(() => r!.unmount());
  });
});
