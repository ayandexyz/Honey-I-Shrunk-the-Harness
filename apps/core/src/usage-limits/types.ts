// =============================================================================
// A provider subscription's live limits, as `freecode usage` reports them.
// Spec: docs/specs/2026-12-22-provider-usage-limits.md §3.1
//
// Close to Omarchy's record (vendor/omarchy-agents) on purpose, so a re-port
// maps field for field.
// =============================================================================

import type { UsageLimitWindow } from "@thisisayande/freecode-shared";

// The record crosses IPC, so it lives in packages/shared.
export type { ProviderUsage, UsageLimitWindow } from "@thisisayande/freecode-shared";

/** What a collector's fetch yields before caching decides what to show. */
export interface Measured {
  limits: UsageLimitWindow[];
  plan?: string;
}

/** A failure a collector names for the person reading the footer. */
export class LimitsError extends Error {
  constructor(
    message: string,
    readonly status: string,
  ) {
    super(message);
  }
}
