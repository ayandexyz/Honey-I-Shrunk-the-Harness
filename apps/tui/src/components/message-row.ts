import {
  Box,
  Image,
  Markdown,
  Text,
  truncateToWidth,
  type Component,
} from "@earendil-works/pi-tui";
import chalk from "chalk";
import { palette } from "../palette.js";
import { defaultMarkdownTheme } from "../themes.js";
import type { MessageType } from "./message-types.js";
import { formatTokenCount } from "../utils/format-tokens.js";
import {
  formatDuration,
  formatDurationSeconds,
} from "../utils/format-duration.js";
import { shimmer } from "../utils/shimmer.js";

// Live output-token estimate for the streaming turn, fed from the streamed
// text length in index.ts (see setLiveOutputTokens). Used by the in-progress
// line while it has no final count yet, so the number tracks real generated
// tokens instead of a time-based guess.
let liveOutputTokens = 0;

/** Set the live output-token estimate for the currently streaming turn. */
export function setLiveOutputTokens(n: number): void {
  liveOutputTokens = n;
}

/** Clear the live output-token estimate at the start/end of a turn. */
export function resetLiveOutputTokens(): void {
  liveOutputTokens = 0;
}

// What the model is producing right now when that is not text: a tool call
// whose arguments are still streaming (`tool_input_progress`). Without it a
// two-minute `write` showed only the elapsed phrase, and looked hung.
let liveActivity = "";

/** Set the live activity note shown after the counts (`""` hides it). */
export function setLiveActivity(note: string): void {
  liveActivity = note;
}

// Live input-token growth on top of the initial per-turn estimate, fed from
// tool results as they land (each one gets fed back into context for the
// next internal turn) — see bumpLiveInputTokens in index.ts. Keeps ↓ moving
// during long multi-tool-call turns instead of sitting flat until the final
// usage arrives.
let liveInputGrowth = 0;

/** Add to the live input-token growth estimate (e.g. per tool result). */
export function bumpLiveInputTokens(n: number): void {
  liveInputGrowth += n;
}

/** Clear the live input-token growth at the start/end of a turn. */
export function resetLiveInputTokens(): void {
  liveInputGrowth = 0;
}

// Provider-reported run totals, delivered by core's `usage_totals` stream event
// once per completed internal turn (spec 2026-08-05-token-efficiency, D7).
//
// Everything above this line is a ~4 chars/token guess, which is all the TUI had
// mid-run: the final `result.usage` only lands when the whole run ends, so a
// long multi-turn run showed estimates for minutes. These are the real numbers,
// so they win as the baseline the moment they arrive, and the estimates resume
// on top of them for the turn currently in flight.
let liveUsageTotals: {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
} | null = null;

/**
 * Adopt provider-reported run totals as the new baseline.
 *
 * Clears this module's estimate accumulators as part of the same step. Both
 * they and the reported figure are run-cumulative, so leaving them standing
 * would count every turn up to this point twice; making that the caller's job
 * is a contract nobody can see from the call site. `streamedChars` in index.ts
 * feeds `setLiveOutputTokens` and belongs to that module, so it resets there.
 */
export function setLiveUsageTotals(totals: {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
}): void {
  liveUsageTotals = totals;
  liveOutputTokens = 0;
  liveInputGrowth = 0;
}

/** Drop the reported totals at the start/end of a run. */
export function resetLiveUsageTotals(): void {
  liveUsageTotals = null;
}

/**
 * In-progress message component with live timer and token counts.
 * Renders "phrase (Xs) ↓inputTokens ↑outputTokens (xN)"
 * Output tokens track the live streamed-text estimate until the final usage
 * arrives; input tokens show the real value once known (0 while streaming).
 * ↓/↑ are run totals (billed tokens summed over every turn); context
 * occupancy lives in the /context overlay, not on this row.
 */
class InProgressMessage implements Component {
  private phrase: string;
  private startTime: number;
  private baseInputTokens: number;
  private outputTokens: number;
  private contextLimit: number;
  private turns: number;
  private cachedTokens: number;
  private contextTokens?: number;

  constructor(
    phrase: string,
    startTime: number,
    baseInputTokens: number,
    outputTokens: number,
    contextLimit: number,
    turns: number,
    cachedTokens = 0,
    contextTokens?: number,
  ) {
    this.phrase = phrase;
    this.startTime = startTime;
    this.baseInputTokens = baseInputTokens;
    this.outputTokens = outputTokens;
    this.contextLimit = contextLimit;
    this.turns = turns;
    this.cachedTokens = cachedTokens;
    this.contextTokens = contextTokens;
  }

  render(width: number): string[] {
    const elapsed = Math.floor((Date.now() - this.startTime) / 1000);
    const duration = formatDurationSeconds(elapsed);
    // Three sources per number, in descending order of truth: the final usage
    // for the whole run, the provider's per-turn running totals, then the
    // local estimate. Estimates ride on top of a reported baseline rather than
    // replacing it, so ↓/↑ keep moving between turns instead of freezing.
    const outputTokens =
      this.outputTokens > 0
        ? this.outputTokens
        : (liveUsageTotals?.outputTokens ?? 0) + liveOutputTokens;
    const inputTokens =
      (liveUsageTotals?.inputTokens ?? this.baseInputTokens) + liveInputGrowth;
    const cachedTokens =
      this.cachedTokens > 0
        ? this.cachedTokens
        : (liveUsageTotals?.cacheReadTokens ?? 0);
    const inStr = formatTokenCount(inputTokens);
    const outStr = formatTokenCount(outputTokens);
    let display = `${shimmer(this.phrase)}${chalk.dim(` (${duration})`)} ${chalk.dim(`↓${inStr}`)} ${chalk.dim(`↑${outStr}`)}`;
    if (cachedTokens > 0) {
      display += ` ${chalk.dim(`cached: ${formatTokenCount(cachedTokens)}`)}`;
    }
    display += ` ${chalk.dim(`(x${this.turns})`)}`;
    if (liveActivity) display += ` ${chalk.dim(`· ${liveActivity}`)}`;

    // Always use a reasonable max width to ensure fit on all screens
    // 80 is safe minimum, but use actual width if reasonable
    // Subtract 1 to account for ANSI codes throwing off truncateToWidth
    const maxWidth = Math.max(40, Math.min(width, 200)) - 1;
    const truncated = truncateToWidth(display, maxWidth);
    // Blank above: the row sits directly under whatever was last (the prompt,
    // a tool summary), none of which leave space below themselves. Blank
    // below: the borderless composer starts on the very next row.
    return ["", truncated, ""];
  }

  invalidate(): void {}

  getMinWidth(): number {
    return 10;
  }

  getMinHeight(): number {
    return 1;
  }

  addChild(_component: Component): void {}

  destroy(): void {}
}

// Regex to strip message prefixes (e.g., **You:** or **FreeCode:**)
const MESSAGE_PREFIX_RE = /^\*\*.*?:\*\*\s*/;

function stripPrefix(content: string): string {
  return content.replace(MESSAGE_PREFIX_RE, "");
}

/**
 * Wrapper that truncates child component output to fit available width.
 * Use this instead of hardcoding widths - respects actual terminal width.
 */
class WidthBounded implements Component {
  private inner: Component;
  /**
   * Keyed on the inner render's array identity: pi-tui's Markdown/Box cache
   * and return the same array while their input is unchanged, and re-running
   * truncateToWidth per line per frame threw that caching away for every
   * message in the re-rendered tail.
   */
  private last?: { innerLines: string[]; width: number; out: string[] };

  constructor(inner: Component) {
    this.inner = inner;
  }

  render(width: number): string[] {
    const safeWidth = Math.max(20, width - 1);
    const innerLines = this.inner.render(safeWidth);
    if (
      this.last &&
      this.last.innerLines === innerLines &&
      this.last.width === safeWidth
    ) {
      return this.last.out;
    }
    const out = innerLines.map((line) => truncateToWidth(line, safeWidth));
    this.last = { innerLines, width: safeWidth, out };
    return out;
  }

  invalidate(): void {
    if (typeof this.inner.invalidate === "function") this.inner.invalidate();
  }

  addChild(_component: Component): void {}
  destroy(): void {}
}

/**
 * Create a user message component — gray background with markdown content
 */
/** A pasted image echoed under the user's message. */
export interface UserImage {
  data: string;
  mediaType: string;
}

export function createUserMessageComponent(
  content: string,
  images: UserImage[] = [],
): Component {
  const displayContent = stripPrefix(content);

  // Box invokes this formatter once per rendered line, so it can't tell which
  // line is the first — testing `lines[0]` matched every call and stamped the
  // ❯ onto every wrapped line of a multi-line message. Track the first content
  // line across the whole render pass instead; render() resets it.
  let prefixPending = true;

  const box = new Box(0, 0, (text: string) => {
    return text
      .split("\n")
      .map((line) => {
        if (prefixPending && line.startsWith("  ")) {
          prefixPending = false;
          return chalk.dim("❯") + line.slice(1);
        }
        return line;
      })
      .map((line) => palette.bgUserMessage(line))
      .join("\n");
  });
  const markdown = new Markdown(displayContent, 2, 0, defaultMarkdownTheme);
  box.addChild(markdown);

  const boundedBox = new WidthBounded(box);
  // Images sit outside WidthBounded: truncateToWidth would cut the Kitty /
  // iTerm2 escape sequence, which carries the whole file. On a terminal
  // without an image protocol, Image renders a one-line `[Image: …]` fallback.
  const imageRows = images.map(
    (img) =>
      new Image(
        img.data,
        img.mediaType,
        { fallbackColor: chalk.dim },
        {
          maxWidthCells: 60,
          maxHeightCells: 20,
        },
      ),
  );

  return {
    render(width: number): string[] {
      prefixPending = true;
      const lines = boundedBox.render(width);
      if (imageRows.length === 0) return lines;
      return [
        ...lines,
        ...imageRows.flatMap((img) => ["", ...img.render(width)]),
      ];
    },
    invalidate() {
      if (typeof boundedBox.invalidate === "function") boundedBox.invalidate();
      for (const img of imageRows) img.invalidate();
    },
    addChild() {},
    destroy() {},
  } as Component;
}

/**
 * Queued user message — looks like a normal user message but carries a dim
 * "(queued)" badge above the content (spec 2026-08-05). The badge is rendered
 * inline so the layout matches the normal user message; on Ctrl+Backspace
 * the TUI calls session.dequeue and either drops this row or restores the
 * content to the editor.
 *
 * Once the turn actually starts, index.ts replaces this component with a
 * normal user message + an in-progress line — no special upgrade logic here.
 */
export function createQueuedUserMessageComponent(
  content: string,
  kind: "steer" | "followUp" = "followUp",
): Component {
  const displayContent = stripPrefix(content);

  let prefixPending = true;
  const box = new Box(0, 0, (text: string) => {
    return text
      .split("\n")
      .map((line) => {
        if (prefixPending && line.startsWith("  ")) {
          prefixPending = false;
          return chalk.dim("❯") + line.slice(1);
        }
        return line;
      })
      .map((line) => palette.bgUserMessage(line))
      .join("\n");
  });
  const markdown = new Markdown(displayContent, 2, 0, defaultMarkdownTheme);
  box.addChild(markdown);

  const boundedBox = new WidthBounded(box);

  return {
    render(width: number): string[] {
      prefixPending = true;
      // Badge first (sits on its own line, dim, narrow), then the regular
      // user-message block below. The trailing blank matches createUserMessageComponent.
      const badge = chalk.dim(
        kind === "steer"
          ? "(steering — delivered at the next tool boundary)"
          : "(queued — Ctrl+Backspace to remove or edit)",
      );
      return [badge, ...boundedBox.render(width), ""];
    },
    invalidate() {
      if (typeof boundedBox.invalidate === "function") boundedBox.invalidate();
    },
    addChild() {},
    destroy() {},
  } as Component;
}

/**
 * Create an assistant message component — markdown with colored output
 */
export function createAssistantMessageComponent(content: string): Component {
  const displayContent = stripPrefix(content);

  const box = new Box(1, 1);
  const markdown = new Markdown(displayContent, 1, 0, defaultMarkdownTheme);
  box.addChild(markdown);

  return new WidthBounded(box);
}

/**
 * Live assistant prose, streamed in via `text_delta` events. Deltas append
 * into a text buffer; the markdown pipeline (the same Box + Markdown +
 * WidthBounded a settled assistant message uses, so the look never changes)
 * is rebuilt lazily — at most once per frame, and only when new deltas
 * arrived since the last render. The live tail is re-rendered every frame
 * anyway (VirtualMessageList.renderMessages), so mutation-in-place plus a
 * requestRender is enough — the same pattern ThinkingMessage uses.
 */
export class StreamingAssistantMessage implements Component {
  /** One Markdown rebuild per display frame is enough; deltas arriving inside
   * the same frame stay buffered and are rendered together. */
  private static readonly MIN_REBUILD_INTERVAL_MS = 16;
  private text: string;
  private inner: Component | null = null;
  private dirty = true;
  private isDone = false;
  private lastRebuildAt = Number.NEGATIVE_INFINITY;
  private rebuilds = 0;

  constructor(
    initial = "",
    private readonly now: () => number = Date.now,
  ) {
    this.text = initial;
  }

  get done(): boolean {
    return this.isDone;
  }

  get content(): string {
    return this.text;
  }

  /** Exposed for the local performance harness and deterministic tests. */
  get markdownRebuilds(): number {
    return this.rebuilds;
  }

  append(delta: string): void {
    this.text += delta;
    this.dirty = true;
  }

  /**
   * Settle the row. `content`, when given, is the turn's authoritative
   * snapshot (core emits `text` citation-stripped at each internal turn's
   * end) and replaces whatever streamed — it wins over any delta the wire
   * dropped. Without it the streamed buffer stands (abort/error paths).
   */
  finalize(content?: string): void {
    if (content !== undefined && content !== this.text) {
      this.text = content;
    }
    // Even when the snapshot matches, the live renderer may intentionally be
    // one frame behind. Force one canonical full render so settled output is
    // byte-for-byte identical to createAssistantMessageComponent().
    this.dirty = true;
    this.inner = null;
    this.isDone = true;
  }

  render(width: number): string[] {
    const now = this.now();
    const rebuildDue =
      !this.inner ||
      this.isDone ||
      now - this.lastRebuildAt >=
        StreamingAssistantMessage.MIN_REBUILD_INTERVAL_MS;
    if (this.dirty && rebuildDue) {
      this.inner = createAssistantMessageComponent(this.text);
      this.dirty = false;
      this.rebuilds += 1;
      // Timestamp after construction so an expensive parse does not make the
      // immediately following delta look overdue already.
      this.lastRebuildAt = this.now();
    }
    return this.inner?.render(width) ?? [];
  }

  invalidate(): void {
    if (typeof this.inner?.invalidate === "function") this.inner.invalidate();
  }

  getMinWidth(): number {
    return 10;
  }

  getMinHeight(): number {
    return 1;
  }

  addChild(_component: Component): void {}
  destroy(): void {}
}

export class ThinkingMessage implements Component {
  private content: string;
  private isCollapsed = true;
  private isDone = false;
  private startTime: number;
  private endTime?: number;

  constructor(content: string, startTime?: number) {
    this.content = content;
    this.startTime = startTime ?? Date.now();
  }

  get done(): boolean {
    return this.isDone;
  }

  updateContent(content: string) {
    this.content = content;
  }

  /** Append a streamed reasoning chunk (`thinking_delta`); the turn-end
   * `thinking` snapshot still replaces the whole buffer via updateContent. */
  appendContent(delta: string) {
    this.content += delta;
  }

  setDone() {
    this.isDone = true;
    this.endTime = Date.now();
  }

  toggle() {
    this.isCollapsed = !this.isCollapsed;
  }

  invalidate(): void {}

  render(width: number): string[] {
    const lines: string[] = [];
    const maxContentWidth = Math.max(20, width - 4);

    let header = "";
    if (!this.isDone) {
      const elapsedMs = Date.now() - this.startTime;
      const duration = formatDuration(elapsedMs);
      header = palette.yellow(
        this.isCollapsed
          ? `▶ Thinking (${duration})...`
          : `▼ Thinking (${duration})...`,
      );
    } else {
      const elapsedMs = this.endTime ? this.endTime - this.startTime : 0;
      const duration = formatDuration(elapsedMs);
      header = chalk.dim(
        this.isCollapsed
          ? `▶ Thought (${duration})`
          : `▼ Thought (${duration})`,
      );
    }

    lines.push(header);

    if (!this.isCollapsed) {
      const rawLines = this.content.split("\n");
      for (const line of rawLines) {
        const truncated = truncateToWidth(line, maxContentWidth);
        const prefix = this.isDone
          ? chalk.dim("  │")
          : chalk.dim(palette.yellow("  │"));
        const text = this.isDone
          ? chalk.dim(truncated)
          : chalk.dim(palette.yellow(truncated));
        lines.push(`${prefix} ${text}`);
      }
    }

    return lines;
  }

  getMinWidth(): number {
    return 10;
  }

  getMinHeight(): number {
    return 1;
  }

  addChild(_component: Component): void {}
  destroy(): void {}
}

/**
 * Create a thinking message component — yellow/dim yellow text with left-border decoration
 */
export function createThinkingMessageComponent(
  content: string,
  startTime?: number,
): Component {
  return new ThinkingMessage(content, startTime);
}
export function createSystemMessageComponent(content: string): Component {
  const displayContent = stripPrefix(content);

  const box = new Box(1, 0);
  const text = new Text(chalk.dim(displayContent), 1, 0);
  box.addChild(text);

  return new WidthBounded(box);
}

/**
 * Create an in-progress message component — dimmed yellow text (for "Simmering...", etc.)
 */
export function createInProgressMessageComponent(
  phrase: string,
  startTime: number,
  inputTokens: number,
  outputTokens: number,
  contextLimit: number,
  turns: number,
  cachedTokens = 0,
  contextTokens?: number,
): Component {
  return new InProgressMessage(
    phrase,
    startTime,
    inputTokens,
    outputTokens,
    contextLimit,
    turns,
    cachedTokens,
    contextTokens,
  );
}

/**
 * Factory function to create the appropriate component based on message type
 */
export function createMessageComponent(
  type: MessageType,
  content: string,
  startTime?: number,
  inputTokens?: number,
  outputTokens?: number,
  contextLimit?: number,
  turns?: number,
  cachedTokens?: number,
  contextTokens?: number,
): Component {
  switch (type) {
    case "user":
      return createUserMessageComponent(content);
    case "queued_user":
      // Spec 2026-08-05: same body as a user message, but with a "queued" badge.
      return createQueuedUserMessageComponent(content);
    case "assistant":
      return createAssistantMessageComponent(content);
    case "system":
      return createSystemMessageComponent(content);
    case "thinking":
      return createThinkingMessageComponent(content, startTime);
    case "in_progress":
      return createInProgressMessageComponent(
        content,
        startTime ?? Date.now(),
        inputTokens ?? 0,
        outputTokens ?? 0,
        contextLimit ?? 0,
        turns ?? 1,
        cachedTokens ?? 0,
        contextTokens,
      );
    default:
      return createSystemMessageComponent(content);
  }
}
