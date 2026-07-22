// ============================================================================
// Playground Constants (barrel)
// All fixed variables used across the playground feature.
//
// The actual definitions live in themed modules under ./constants/*; this file
// re-exports them so every existing `from '../lib/constants'` / `from
// './constants'` import keeps working unchanged. Add new constants to the most
// appropriate part, not here.
// ============================================================================

export * from './constants/events';
export * from './constants/storage-keys';
export * from './constants/generation';
export * from './constants/ui';

// ---------------------------------------------------------------------------
// Provider Types (re-exported from providers module)
// ---------------------------------------------------------------------------
//
// These stay in the barrel because they are runtime-coupled to the providers
// module (the `cursorProvider` value import below), which in turn type-imports
// `ModelOption` from this constants barrel. Keeping this block here preserves
// the existing (type-only) import graph and avoids introducing a new cycle.

import type { ModelOption } from './constants/generation';

export type { ProviderId } from './providers/types';
export { DEFAULT_PROVIDER_ID } from './providers/registry';
export { DEFAULT_CLAUDE_CODE_OPTIONS } from './providers/types';
export type { ClaudeCodeOptions } from './providers/types';

/**
 * Default enabled models for the Cursor provider.
 * Canonical source is `cursorProvider.defaultEnabledModels` — this re-export
 * is kept for backward compatibility with existing consumers.
 */
export { cursorProvider } from './providers/cursor';
import { cursorProvider } from './providers/cursor';
export const DEFAULT_ENABLED_MODELS: string[] = cursorProvider.defaultEnabledModels;
export const FALLBACK_MODELS: ModelOption[] = cursorProvider.fallbackModels;
