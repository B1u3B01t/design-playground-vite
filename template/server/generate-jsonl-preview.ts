import type { ProviderId } from '../lib/providers';
import {
  CURSOR_AUTH_ERROR_PATTERN,
  CURSOR_AUTH_USER_MESSAGE,
} from '../lib/cursor-auth-constants';

/** Max assistant preview string length (tail kept) — caps SSE payload size. */
const AGENT_PREVIEW_MAX_CHARS = 14_000;
/** Ignore absurdly long JSONL lines (e.g. system init) when scanning for text deltas. */
const JSONL_PARSE_MAX_LINE_CHARS = 512_000;

export type StreamJsonProvider = 'claude-code' | 'codex';

export function shouldStreamJsonForPreview(
  providerId: ProviderId,
  body: {
    claudeDetailedStdout?: boolean;
    codexDetailedStdout?: boolean;
  },
): StreamJsonProvider | null {
  if (providerId === 'claude-code' && body.claudeDetailedStdout !== false) {
    return 'claude-code';
  }
  if (providerId === 'codex' && body.codexDetailedStdout !== false) {
    return 'codex';
  }
  return null;
}

const readJsonString = (value: unknown): string | null => {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};

const findSessionId = (value: unknown, depth = 0): string | null => {
  if (depth > 4 || value == null) return null;
  if (Array.isArray(value)) {
    for (const item of value) {
      const nested = findSessionId(item, depth + 1);
      if (nested) return nested;
    }
    return null;
  }
  if (typeof value !== 'object') return null;

  const obj = value as Record<string, unknown>;
  const direct =
    readJsonString(obj.session_id) ??
    readJsonString(obj.sessionId) ??
    readJsonString(obj.conversation_id) ??
    readJsonString(obj.conversationId) ??
    readJsonString(obj.thread_id) ??
    readJsonString(obj.threadId) ??
    readJsonString(obj.chat_id) ??
    readJsonString(obj.chatId);
  if (direct) return direct;

  const messageObj = obj.message;
  if (messageObj && typeof messageObj === 'object' && !Array.isArray(messageObj)) {
    const messageId = readJsonString((messageObj as Record<string, unknown>).id);
    if (messageId) return messageId;
  }

  for (const nestedValue of Object.values(obj)) {
    const nested = findSessionId(nestedValue, depth + 1);
    if (nested) return nested;
  }
  return null;
};

function trimAssistantPreview(assistantPreview: { value: string }): void {
  if (assistantPreview.value.length > AGENT_PREVIEW_MAX_CHARS) {
    assistantPreview.value = assistantPreview.value.slice(-AGENT_PREVIEW_MAX_CHARS);
  }
}

/**
 * Append assistant text from Codex `codex exec --json` JSONL lines.
 * Events: thread.started, item.completed (agent_message / reasoning).
 */
function appendAssistantTextFromCodexJsonlLines(
  lines: string[],
  assistantPreview: { value: string },
): { textChanged: boolean; sessionId: string | null } {
  let changed = false;
  let discoveredSessionId: string | null = null;

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.length === 0 || !trimmed.startsWith('{')) continue;
    if (trimmed.length > JSONL_PARSE_MAX_LINE_CHARS) continue;
    try {
      const obj = JSON.parse(trimmed) as {
        type?: string;
        thread_id?: string;
        item?: { type?: string; text?: string };
        message?: string;
        error?: string | { message?: string };
      };

      if (obj.type === 'item.completed' && obj.item) {
        const itemType = obj.item.type;
        if (
          (itemType === 'agent_message' || itemType === 'reasoning') &&
          typeof obj.item.text === 'string' &&
          obj.item.text.length > 0
        ) {
          // Codex emits complete items (not deltas) — separate them for readability.
          if (assistantPreview.value.length > 0) {
            assistantPreview.value += '\n\n';
          }
          assistantPreview.value += obj.item.text;
          changed = true;
        }
      }

      if (!discoveredSessionId) {
        if (obj.type === 'thread.started' && obj.thread_id) {
          discoveredSessionId = obj.thread_id;
        } else {
          discoveredSessionId = findSessionId(obj);
        }
      }
    } catch {
      /* ignore non-JSON or unexpected shape */
    }
  }

  trimAssistantPreview(assistantPreview);
  return { textChanged: changed, sessionId: discoveredSessionId };
}

/**
 * Append assistant `text_delta` chunks from complete JSONL lines (Claude Code stream-json).
 * Also scans event payloads for session/chat identifiers that can be surfaced to callers.
 */
function appendAssistantTextFromClaudeJsonlLines(
  lines: string[],
  assistantPreview: { value: string },
): { textChanged: boolean; sessionId: string | null } {
  let changed = false;
  let discoveredSessionId: string | null = null;

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.length === 0 || !trimmed.startsWith('{')) continue;
    if (trimmed.length > JSONL_PARSE_MAX_LINE_CHARS) continue;
    try {
      const obj = JSON.parse(trimmed) as {
        type?: string;
        event?: {
          type?: string;
          delta?: { type?: string; text?: string };
        };
      };
      if (
        obj.type === 'stream_event' &&
        obj.event?.type === 'content_block_delta' &&
        obj.event.delta?.type === 'text_delta' &&
        typeof obj.event.delta.text === 'string'
      ) {
        assistantPreview.value += obj.event.delta.text;
        changed = true;
      }
      if (!discoveredSessionId) {
        discoveredSessionId = findSessionId(obj);
      }
    } catch {
      /* ignore non-JSON or unexpected shape */
    }
  }
  trimAssistantPreview(assistantPreview);
  return { textChanged: changed, sessionId: discoveredSessionId };
}

export function appendAssistantTextFromJsonlLines(
  lines: string[],
  assistantPreview: { value: string },
  provider: StreamJsonProvider,
): { textChanged: boolean; sessionId: string | null } {
  if (provider === 'codex') {
    return appendAssistantTextFromCodexJsonlLines(lines, assistantPreview);
  }
  return appendAssistantTextFromClaudeJsonlLines(lines, assistantPreview);
}

/** Pull a user-facing error from JSONL stdout when stderr is empty. */
export function extractStreamJsonError(
  lines: string[],
  provider: StreamJsonProvider,
): string | null {
  for (let i = lines.length - 1; i >= 0; i--) {
    const trimmed = lines[i]?.trim();
    if (!trimmed?.startsWith('{')) continue;
    try {
      const obj = JSON.parse(trimmed) as {
        type?: string;
        is_error?: boolean;
        result?: string;
        error?: string | { message?: string };
        message?: string | { content?: Array<{ type?: string; text?: string }> };
      };

      if (provider === 'codex' && obj.type === 'error') {
        if (typeof obj.message === 'string' && obj.message.trim()) {
          return obj.message.trim();
        }
        if (typeof obj.error === 'string' && obj.error.trim()) {
          return obj.error.trim();
        }
        if (obj.error && typeof obj.error === 'object' && typeof obj.error.message === 'string') {
          return obj.error.message.trim() || null;
        }
      }

      if (obj.type === 'result' && obj.is_error && typeof obj.result === 'string') {
        return obj.result.trim() || null;
      }
      if (obj.type === 'assistant' && obj.error && obj.message && typeof obj.message === 'object' && Array.isArray(obj.message.content)) {
        const text = obj.message.content
          .filter((c) => c.type === 'text' && typeof c.text === 'string')
          .map((c) => c.text)
          .join('')
          .trim();
        if (text) return text;
      }
    } catch {
      /* ignore */
    }
  }
  return null;
}

/**
 * Codex stderr always contains "Reading prompt from stdin..." plus raw
 * timestamped log lines — strip the noise so real errors surface cleanly.
 */
function cleanCodexStderr(stderr: string): string {
  return stderr
    .split('\n')
    .filter((line) => {
      const trimmed = line.trim();
      if (!trimmed) return false;
      if (trimmed.startsWith('Reading prompt from stdin')) return false;
      return true;
    })
    .join('\n')
    .trim();
}

/** Build a user-facing error, appending Codex auth guidance when login failures are detected. */
export function formatAgentErrorMessage(
  providerId: ProviderId,
  stderr: string,
  streamError: string | null,
  previewError: string,
  exitCode: number | null,
  providerName: string,
): string {
  const fallback = `${providerName} agent exited with code ${exitCode}`;

  let base: string;
  if (providerId === 'codex') {
    // Prefer the structured JSONL error — Codex stderr is noisy log output.
    base = streamError || cleanCodexStderr(stderr) || previewError || fallback;
    const authPattern = /not\s+logged\s+in|login|unauthorized|authentication|auth\s+required|invalid\s+api\s+key/i;
    if (authPattern.test(base) || authPattern.test(stderr)) {
      return `${base}\n\nRun \`codex login\` to authenticate the Codex CLI.`;
    }
    return base;
  }

  if (providerId === 'cursor') {
    base = stderr.trim() || streamError || previewError || fallback;
    if (CURSOR_AUTH_ERROR_PATTERN.test(base) || CURSOR_AUTH_ERROR_PATTERN.test(stderr)) {
      return CURSOR_AUTH_USER_MESSAGE;
    }
    return base;
  }

  return stderr.trim() || streamError || previewError || fallback;
}
