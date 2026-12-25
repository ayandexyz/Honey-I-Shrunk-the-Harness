// =============================================================================
// Agent Types - Canonical Runtime Contracts
// PRIMARY: Define all core types used throughout the agent system
// INPUT: N/A (type definitions only)
// OUTPUT: Exported types: ModelTurn, ToolCall, ToolResult, SessionState, LoopHealth, etc.
// PURPOSE: Single source of truth for agent domain types - stabilizing these early
//          is critical as changing them later becomes painful
// =============================================================================

import type { AgentEnvelope, AgentRole } from "./definitions/types.js";
import type { EffortLevel } from "@thisisayande/freecode-shared";
import type { ReasoningBlock } from "../providers/types.js";
import { createRedirectState, type RedirectState } from "./redirect/policy.js";

// =============================================================================
// Agent Mode - First-class operating modes
// plan: read-only planning/review mode
// build: normal editing mode
// review: code review mode
// explore: exploration mode
// =============================================================================
export type AgentMode = "plan" | "build" | "review" | "explore" | "danger";

export const AGENT_MODES: AgentMode[] = [
  "plan",
  "build",
  "review",
  "explore",
  "danger",
];

export const AGENT_MODE_LABELS: Record<AgentMode, string> = {
  plan: "Plan",
  build: "Build",
  review: "Review",
  explore: "Explore",
  danger: "Danger",
};

// =============================================================================
// Subagent Types - Specialized agent roles for delegation
// =============================================================================
export type SubagentType =
  | "explorer"
  | "reviewer"
  | "tester"
  | "summarizer"
  | "verifier";

export interface SubagentConfig {
  type: SubagentType;
  /** Model to use for this subagent (defaults to main model) */
  model?: string;
  /** Max iterations for this subagent */
  maxIterations?: number;
  /** Whether this subagent can modify files */
  readOnly?: boolean;
  /**
   * The spawning run's effective envelope — a ceiling this subagent inherits
   * and cannot widen (spec §5.4). Absent only for the exported helpers that
   * predate the envelope; the finish-gate verifier passes its parent's.
   */
  envelope?: AgentEnvelope;
  /** System prompt additions */
  systemPrompt?: string;
  /** Task-specific prompt */
  taskPrompt: string;
  /** Parent session ID to fork: the sub-agent's session starts with the
   * parent's full conversation history instead of just the task prompt.
   * Omit for the default isolated-context behavior. */
  forkFrom?: string;
}

export const SUBAGENT_DEFINITIONS: Record<
  SubagentType,
  { description: string; defaultReadOnly: boolean }
> = {
  explorer: {
    description:
      "Explore codebase structure, find patterns, understand architecture",
    defaultReadOnly: true,
  },
  reviewer: {
    description: "Review code for bugs, security issues, performance problems",
    defaultReadOnly: true,
  },
  tester: {
    description: "Write and run tests, verify functionality",
    defaultReadOnly: false,
  },
  summarizer: {
    description: "Summarize long conversations, documents, or code",
    defaultReadOnly: true,
  },
  verifier: {
    description:
      "Independently and adversarially verify that completed changes satisfy the request and are correct; assigns a PASS/FAIL/PARTIAL verdict",
    defaultReadOnly: true,
  },
};

// =============================================================================
// Execution Modes
// Sequential: tools run one after another (edit, write, bash, agent)
// Parallel-safe: independent tools run concurrently (read, grep, glob)
// =============================================================================
export type ExecutionMode = "sequential" | "parallel-safe";

// =============================================================================
// Core Turn Types
// ModelTurn: Complete response from AI provider
// ToolCall: Single tool invocation request
// ToolResult: Execution result of a tool call
// =============================================================================

export interface ModelTurn {
  id: string;
  provider: ProviderID;
  reasoning?: string;
  content: AssistantContent[];
  toolCalls: ToolCall[];
  stopReason: StopReason;
  usage?: { inputTokens?: number; outputTokens?: number };
  raw?: unknown;
}

export type StopReason =
  | "tool_use"
  | "completed"
  | "max_tokens"
  | "error"
  | "interrupted";

export type AssistantContent =
  | { type: "text"; text: string }
  | {
      type: "tool_use";
      id: string;
      name: string;
      input: Record<string, unknown>;
    };

export interface ToolCall {
  id: string;
  tool: string;
  args: unknown;
  execution: ExecutionMode;
}

export interface ToolResult {
  id: string;
  toolCallId: string;
  tool: string;
  title: string;
  /** Full output for UI display */
  displayOutput?: string;
  /** Truncated output for model (capped at ~500 chars to save tokens) */
  modelOutput?: string;
  /** Path to full artifact file if output was truncated */
  artifactPath?: string;
  /** Legacy field - use displayOutput/modelOutput instead */
  stdout?: string;
  stderr?: string;
  exitCode?: number;
  duration_ms?: number;
  artifacts?: Artifact[];
  structuredData?: unknown;
  truncated?: boolean;
  error?: string;
}

export interface Artifact {
  type: string;
  content: string;
  language?: string;
}

export type ProviderID = "chatgpt" | "claude" | "gemini" | string;

// =============================================================================
// Recovery System
// RecoveryPolicy: Defines how to handle different error types
// =============================================================================

export interface RecoveryPolicy {
  canRecover(error: unknown): boolean;
  strategy:
    | "retry"
    | "restart-provider"
    | "restart-browser"
    | "rollback-turn"
    | "abort-session";
  maxAttempts: number;
  initialDelay?: number;
  backoff?: "linear" | "exponential" | "fixed";
}

// =============================================================================
// Loop Health - Multi-heuristic detection for stuck patterns
// =============================================================================

export interface LoopHealth {
  repeatedTools: number; // Same tool+args repeated
  stagnantTurns: number; // Turns that changed no file (advanced once per turn)
  oscillationScore: number; // Reverts inside the recent-edit window
  repeatedReasoningScore: number; // Similar reasoning repeated
  repeatedError: number; // Same located error back after edits (agent/repeated-error.ts)
}

export interface LoopHeuristics {
  // A. Repeated identical tool call - same tool + same args 3x → hard stop
  repeatedIdenticalThreshold: number;
  // B. No state change - 5 turns with no file changes → warning
  stagnantTurnsThreshold: number;
  // B, read-only modes (plan/review/explore): "no file changed" is always
  // true there, so the 1x `warn` tier is noise (measured, Phase 2 probe: a
  // legitimate 6-turn explore case tripped the old undifferentiated warn) —
  // but nothing bounded these modes at all otherwise. This is the only tier
  // that still applies, counting plain turns (not stagnation in the
  // mutation sense, since there is none to track) toward `force_text`.
  readOnlyExplorationLimit: number;
  // C. Oscillation - edit A, revert A, edit A → block
  oscillationScoreThreshold: number;
  // D. Repeated reasoning similarity - >90% for N turns → likely stuck
  reasoningSimilarityThreshold: number;
  reasoningSimilarityTurns: number;
  // E. Same error line back in bash output across this many edits → warn.
  // Warn-only: no recorded run reached 2×, so a stop would be uncalibrated.
  repeatedErrorThreshold: number;
  // F. Hard cap on total iterations
  totalIterationLimit: number;
}

export const DEFAULT_LOOP_HEURISTICS: LoopHeuristics = {
  repeatedIdenticalThreshold: 3,
  stagnantTurnsThreshold: 5,
  // 4x the build-mode stagnation threshold: generous enough that a
  // thorough review or explore task is never interrupted early (the
  // Phase-2 regression this guards against was a 6-turn case), but bounded
  // instead of the Infinity read-only modes had until now. The session
  // that exposed this ran 21 turns of varied read/grep/glob/webfetch in
  // `review` mode and was cut off mid-generation, with zero text, only by
  // the eval harness's own trial timeout — no loop-health signal applied.
  readOnlyExplorationLimit: 20,
  oscillationScoreThreshold: 4,
  reasoningSimilarityThreshold: 0.9,
  reasoningSimilarityTurns: 3,
  // Calibrated offline (spec 2026-10-13-stuck-loop-recovery.md §5.1.1): the
  // lowest threshold with zero legitimate hits; at 4 a pre-existing failure
  // crossed. Nothing in 2,915 everyday runs reaches 3.
  repeatedErrorThreshold: 5,
  // Unbounded by default, matching AgentLoopConfig.maxIterations — the
  // repeated-tool/stagnation/oscillation heuristics above are what actually
  // catch stuck patterns. Callers that want a hard turn cap (subagents,
  // headless/-p invocations) already pass maxIterations explicitly, which
  // trips before this would.
  totalIterationLimit: Infinity,
};

export interface LoopAction {
  // `force_text` is distinct from `stop`: `stop` ends the run with a
  // synthetic "Loop stopped" message and no model answer. `force_text` lets
  // the model answer for itself — same `toolChoice: "none"` mechanism the
  // iteration-cap safety valve already uses (opencode's MAX_STEPS_PROMPT
  // pattern), just reached by a loop-health signal instead of a turn count.
  action: "continue" | "warn" | "stop" | "force_text";
  reason?: string;
}

// =============================================================================
// Session State Machine
// States: idle → starting → running → error/stopped
// =============================================================================

export interface SessionState {
  status: "idle" | "starting" | "running" | "error" | "stopped";
  sessionId: string;
  projectPath: string;
  turnCount: number;
  iterationCount: number;
  agentMode: AgentMode;
  loopHealth: LoopHealth;
  /** Per-run caps for trajectory redirection (`agent/redirect/policy.ts`). */
  redirect: RedirectState;
  pendingToolCalls: ToolCall[];
  activeToolChain?: string[]; // For compaction awareness
  effort?: EffortLevel;
  /** Set for a subagent spawned from a definition; see UserInput.role. */
  role?: AgentRole;
  /**
   * The ceiling in force for this run: the spawning loop's effective envelope
   * intersected with this run's own (spec §5.4). Undefined at the top level.
   */
  envelope?: AgentEnvelope;
}

export function createInitialSessionState(
  sessionId: string,
  projectPath: string,
): SessionState {
  return {
    status: "idle",
    sessionId,
    projectPath,
    turnCount: 0,
    iterationCount: 0,
    agentMode: "build",
    loopHealth: {
      repeatedTools: 0,
      stagnantTurns: 0,
      oscillationScore: 0,
      repeatedReasoningScore: 0,
      repeatedError: 0,
    },
    redirect: createRedirectState(),
    pendingToolCalls: [],
  };
}

// =============================================================================
// Message Types - Conversation history
// =============================================================================

export interface Message {
  id: string;
  role: "user" | "assistant";
  parts: MessagePart[];
  timestamp: number;
}

export type MessagePart =
  | { type: "text"; content: string }
  | { type: "code"; language: string; content: string }
  | { type: "tool"; tool: ToolCall; result?: string }
  /**
   * A signed thinking block, replayed only to the provider that produced it
   * (`convertToCoreMessages`). The signature binds it to every byte before it,
   * so it may only travel in an append-only history: in-memory only, never
   * persisted, which a reload (next prompt, compaction) drops whole. Pruning
   * is safe because it never rewrites a result already sent.
   */
  | { type: "reasoning"; provider: string; block: ReasoningBlock }
  | {
      type: "image";
      /** Base64-encoded image data (without the data:image/xxx;base64, prefix) */
      data: string;
      /** Media type: image/png, image/jpeg, image/gif, image/webp */
      mediaType: string;
      /** Optional plain-text description for providers without vision support */
      altText?: string;
    };

// =============================================================================
// User Input / Loop Result - Main entry/exit types
// =============================================================================

export interface UserInput {
  prompt: string;
  /** Images attached to the prompt, shown to vision-capable providers. */
  images?: Array<{ data: string; mediaType: string; altText?: string }>;
  sessionId: string;
  provider: string;
  model?: string;
  projectPath: string;
  agentMode?: AgentMode;
  effort?: EffortLevel;
  /** Set when the harness, not the user, wrote the prompt (a task notification or a hidden system reminder). */
  synthetic?: "task_notification" | "context";
  /** A subagent's definition (`agent({ subagent_type })`): its prompt and tool allowlist. */
  role?: AgentRole;
  /**
   * The spawning run's effective envelope. `run()` intersects it with
   * `role.envelope`, so a child can narrow what it inherits and never widen it.
   */
  envelope?: AgentEnvelope;
}

/**
 * Why a run ended without doing its work. `success: false` plus a message
 * string is enough for a human reading a terminal; an unattended orchestrator
 * has to tell a spent quota window (wait) from spent credits (abort) from a
 * model that gave up (retry the step).
 * Spec: docs/specs/2026-09-28-overnight-runs.md §4.7
 */
export type LoopFailure =
  | {
      kind: "quota";
      scope: "window" | "credits" | "unknown";
      resetAt?: number;
      provider: string;
    }
  | { kind: "auth" }
  | { kind: "interrupted" }
  | { kind: "turn_cap" }
  | { kind: "timeout" }
  | { kind: "stuck"; reason?: string }
  /** A UserPromptSubmit hook refused the prompt before the model saw it. */
  | { kind: "hook_blocked"; reason?: string }
  | { kind: "provider"; message: string };

export interface LoopResult {
  success: boolean;
  /**
   * Set whenever the run did not finish its work — including the exits that
   * report `success: true` because they hand back the model's last words
   * (turn cap, loop-health stop, interrupt).
   */
  failure?: LoopFailure;
  message?: string;
  content?: string;
  thinking?: string; // Extended thinking content from provider
  turnCount: number;
  iterationCount: number;
  finalState: SessionState;
  usage?: {
    // NOTE: already includes cache writes — they are billed input, so folding
    // them in keeps ↓ honest on turn 1. `cacheCreationInputTokens` below is the
    // same tokens reported separately for the cache hit rate, NOT an addition.
    inputTokens: number;
    outputTokens: number;
    cacheReadInputTokens?: number;
    cacheCreationInputTokens?: number;
    // Last API call's full input — true context-window occupancy
    contextTokens?: number;
  };
}

// =============================================================================
// Hook System - 10 event types for extensibility
// =============================================================================

export interface HookContext {
  sessionId: string;
  turnCount: number;
  toolName?: string;
  [key: string]: unknown;
}

export interface HookResult {
  action: "continue" | "block" | "inject";
  reason?: string;
  injectContext?: Record<string, unknown>;
}
