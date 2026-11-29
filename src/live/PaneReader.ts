/**
 * Where a read came from. `recent` is the pane's scrollback plus screen; a pane
 * whose inner app owns the alternate screen can refuse deep `recent` reads, and
 * `visible` (the current screen only) is the fallback that always answers.
 */
export type ReadSource = 'recent' | 'visible';

export type PaneOutput = { text: string; truncated: boolean; lines: number; source?: ReadSource; refused?: boolean };
export type AgentHistory = { text: string; truncated: boolean; source: ReadSource; refused?: boolean };

type Query = <T>(method: string, params: Record<string, unknown>, timeoutMs?: number) => Promise<T>;

const isNotIdleRefusal = (e: unknown) =>
  e instanceof Error && /can only be captured by scrolling while idle/.test(e.message);

export const DEFAULT_LINES = 300;
export const MAX_LINES = 10_000;
export const HISTORY_LINES = 1000;
export const HISTORY_TIMEOUT_MS = 25_000;
export const MAX_TEXT_CHARS = 1_000_000;

export function capText(text: string, max = MAX_TEXT_CHARS): { text: string; capped: boolean } {
  if (text.length <= max) return { text, capped: false };
  const tail = text.slice(text.length - max);
  const nl = tail.indexOf('\n');
  return { text: nl >= 0 && nl < tail.length - 1 ? tail.slice(nl + 1) : tail, capped: true };
}

export class PaneReader {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private running = false;
  private inFlight = false;
  private last: PaneOutput | null = null;
  private failed = false;
  private lines = DEFAULT_LINES;
  private historyLines = HISTORY_LINES;
  private history: Promise<AgentHistory> | null = null;

  constructor(
    private readonly query: Query,
    private readonly paneId: string,
    private readonly onOutput: (o: PaneOutput) => void,
    private readonly onError: (e: unknown) => void,
    private readonly intervalMs = 1000,
  ) {}

  start(): void {
    if (this.running) return;
    this.running = true;
    void this.tick();
  }

  stop(): void {
    this.running = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  loadMore(): boolean {
    if (this.lines >= MAX_LINES) return false;
    this.lines = Math.min(this.lines * 4, MAX_LINES);
    this.pokeNow();
    return true;
  }

  loadHistory(): Promise<AgentHistory> {
    if (this.history) return this.history;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const read = (async () => {
      try {
        return await this.readText('recent', this.historyLines);
      } catch (recentError) {
        try {
          // A pane whose inner app owns the alternate screen refuses deep
          // reads (Herdr can only capture that history by scrolling while it
          // is idle). The screen itself always answers, so the caller can say
          // so honestly; anything older waits until the app is idle.
          const visible = await this.readText('visible');
          return isNotIdleRefusal(recentError) ? { ...visible, refused: true } : visible;
        } catch {
          throw recentError;
        }
      }
    })();
    this.history = read;
    const resume = () => {
      if (this.history !== read) return;
      this.history = null;
      this.pokeNow();
    };
    read.then(resume, resume);
    return read;
  }

  /**
   * Widen the history window and read again, so "Load earlier" pages back
   * through server-side scrollback beyond the first page.
   */
  loadEarlier(): Promise<AgentHistory> {
    if (this.historyLines < MAX_LINES) this.historyLines = Math.min(this.historyLines * 4, MAX_LINES);
    return this.loadHistory();
  }

  get historyWindow(): number {
    return this.historyLines;
  }

  pokeNow(): void {
    if (!this.running) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    void this.tick();
  }

  get windowLines(): number {
    return this.lines;
  }

  private async tick(): Promise<void> {
    if (!this.running || this.inFlight || this.history) return;
    this.inFlight = true;
    try {
      let out: PaneOutput;
      try {
        out = await this.readAnsi('recent', this.lines);
      } catch (recentError) {
        try {
          // A deep read can be refused while a pane's inner app owns the
          // alternate screen (a full-screen agent TUI at work). The screen
          // still renders, and the next tick tries `recent` again on its own.
          const visible = await this.readAnsi('visible');
          out = isNotIdleRefusal(recentError) ? { ...visible, refused: true } : visible;
        } catch {
          throw recentError;
        }
      }
      if (this.running && (!this.last || this.failed || out.text !== this.last.text || out.lines !== this.last.lines)) {
        this.last = out;
        this.failed = false;
        this.onOutput(out);
      }
    } catch (e) {
      this.failed = true;
      if (this.running) this.onError(e);
    } finally {
      this.inFlight = false;
      if (this.running && !this.timer) this.timer = setTimeout(() => {
        this.timer = null;
        void this.tick();
      }, this.intervalMs);
    }
  }

  private async readAnsi(source: ReadSource, lines?: number): Promise<PaneOutput> {
    const params: Record<string, unknown> =
      source === 'recent'
        ? { pane_id: this.paneId, source, lines, format: 'ansi' }
        : { pane_id: this.paneId, source, format: 'ansi' };
    const res = await this.query<{ read?: { text?: string; truncated?: boolean } }>('pane.read', params);
    const raw = typeof res?.read?.text === 'string' ? res.read.text : '';
    const { text, capped } = capText(raw);
    return { text, truncated: capped || res?.read?.truncated === true, lines: lines ?? 0, source };
  }

  private async readText(source: ReadSource, lines?: number): Promise<AgentHistory> {
    const params: Record<string, unknown> =
      source === 'recent'
        ? { pane_id: this.paneId, source, lines, format: 'text' }
        : { pane_id: this.paneId, source, format: 'text' };
    const res = await this.query<{ read?: { text?: string; truncated?: boolean } }>(
      'pane.read',
      params,
      HISTORY_TIMEOUT_MS,
    );
    const { text, capped } = capText(typeof res?.read?.text === 'string' ? res.read.text : '');
    return { text, truncated: capped || res?.read?.truncated === true, source };
  }
}
