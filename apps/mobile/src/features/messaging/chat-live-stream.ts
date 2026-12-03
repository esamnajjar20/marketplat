import { fetch as expoFetch } from 'expo/fetch';
import { z } from 'zod';
import type { MessagingLiveEvent } from '@marketplat/contracts';
import { chatMessageResponseSchema } from '@/api/response-schemas';
import { getApiBaseUrl, refreshAccessTokenForStream } from '@/api/client';

export type ChatLiveEvent = MessagingLiveEvent | { type: 'notification' | 'resync' | 'connected' };

export type ChatLiveStreamOptions = {
  /** @deprecated prefer getToken(). */
  token: string;
  getToken?: () => string;
  getLastEventId: () => string | null;
  onEvent: (event: ChatLiveEvent, eventId: string | null) => void;
  /** Called only when the platform cannot consume a stream or the endpoint is unsupported. */
  onUnsupported: () => void;
  /** Called after repeated transport failures so the screen can enable slow REST reconciliation. */
  onRetry?: () => void;
  signal?: AbortSignal;
};

function wait(ms: number, signal: AbortSignal): Promise<boolean> {
  return new Promise(resolve => {
    if (signal.aborted) return resolve(false);
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort);
      resolve(true);
    }, ms);
    const abort = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      resolve(false);
    };
    signal.addEventListener('abort', abort, { once: true });
  });
}

const chatLiveEventSchema = z.object({
  type: z.string().min(1).max(80).optional(),
  conversationId: z.string().min(1).optional(),
  message: chatMessageResponseSchema.optional(),
  messageId: z.string().min(1).optional(),
  messageIds: z.array(z.string().min(1)).max(500).optional(),
  readerId: z.string().min(1).optional(),
  readAt: z.string().optional(),
  deletedAt: z.string().optional(),
  action: z.enum(['updated', 'deleted']).optional(),
  settings: z.object({
    pinnedAt: z.string().nullable().optional(),
    archivedAt: z.string().nullable().optional(),
    deletedAt: z.string().nullable().optional(),
    mutedUntil: z.string().nullable().optional(),
  }).optional(),
}).passthrough();

const MAX_SSE_BUFFER_BYTES = 1_000_000;
const MAX_SSE_FRAME_BYTES = 256_000;
const MAX_SSE_CHUNK_BYTES = 512_000;
const SSE_HEARTBEAT_TIMEOUT_MS = 70_000;

async function readWithHeartbeatTimeout(
  reader: ReadableStreamDefaultReader<Uint8Array>,
): Promise<ReadableStreamReadResult<Uint8Array>> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      reader.read(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('SSE heartbeat timeout')), SSE_HEARTBEAT_TIMEOUT_MS);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function utf8ByteLength(value: string): number {
  let bytes = 0;
  for (const character of value) {
    const point = character.codePointAt(0) ?? 0;
    bytes += point <= 0x7f ? 1 : point <= 0x7ff ? 2 : point <= 0xffff ? 3 : 4;
  }
  return bytes;
}

function parseFrame(frame: string): { eventName: string; id: string | null; data: string } | null {
  let eventName = 'message';
  let id: string | null = null;
  const data: string[] = [];
  for (const line of frame.split(/\r?\n/)) {
    if (!line || line.startsWith(':')) continue;
    const colon = line.indexOf(':');
    const field = colon < 0 ? line : line.slice(0, colon);
    const value = colon < 0 ? '' : line.slice(colon + 1).replace(/^ /, '');
    if (field === 'event') eventName = value || 'message';
    else if (field === 'id' && !value.includes('\0')) id = value;
    else if (field === 'data') data.push(value);
  }
  if (!data.length) return null;
  return { eventName, id, data: data.join('\n') };
}

/**
 * Authenticated, resumable SSE connection to the existing unified notification/chat stream.
 * It reconnects with Last-Event-ID and bounded backoff; it never writes to the database.
 */
export function subscribeChatLiveStream(options: ChatLiveStreamOptions): () => void {
  const outer = new AbortController();
  let stopped = false;
  let activeRequest: AbortController | null = null;
  const abortOuter = () => outer.abort();
  options.signal?.addEventListener('abort', abortOuter, { once: true });

  const run = async () => {
    let failures = 0;
    // A long-lived stream can outlive several access tokens. Permit one
    // refresh per expired token instead of one refresh for the whole stream.
    let lastRefreshAttemptedToken: string | null = null;
    while (!stopped && !outer.signal.aborted) {
      const controller = new AbortController();
      activeRequest = controller;
      const abortCurrent = () => controller.abort();
      outer.signal.addEventListener('abort', abortCurrent, { once: true });
      try {
        let baseUrl: string;
        try { baseUrl = getApiBaseUrl(); } catch {
          // A missing build-time API origin is a terminal configuration error, not a retryable network failure.
          stopped = true;
          return;
        }
        const lastEventId = options.getLastEventId();
        const currentToken = options.getToken ? options.getToken() : options.token;
        if (!currentToken) { stopped = true; return; }
        const response = await expoFetch(`${baseUrl}/api/v1/notifications/stream`, {
          method: 'GET',
          headers: {
            Accept: 'text/event-stream',
            Authorization: `Bearer ${currentToken}`,
            ...(lastEventId ? { 'Last-Event-ID': lastEventId } : {}),
          },
          signal: controller.signal,
        });

        if (response.status === 404 || response.status === 405 || response.status === 501) {
          stopped = true;
          options.onUnsupported();
          return;
        }
        if (response.status === 401) {
          // A stream can outlive its access token. Share the REST refresh single-flight,
          // then reconnect once with the updated token and the last acknowledged event ID.
          try { await response.body?.cancel(); } catch { /* best effort */ }
          if (lastRefreshAttemptedToken === currentToken) { stopped = true; return; }
          lastRefreshAttemptedToken = currentToken;
          const refreshedToken = await refreshAccessTokenForStream();
          if (outer.signal.aborted || stopped) return;
          if (!refreshedToken) { stopped = true; return; }
          failures = 0;
          continue;
        }
        if (response.status === 403) {
          // 403 is an authorization decision, not token expiry; refreshing cannot fix it.
          try { await response.body?.cancel(); } catch { /* best effort */ }
          stopped = true;
          return;
        }
        if (!response.ok) throw new Error(`SSE request failed (${response.status})`);
        const body = response.body as ReadableStream<Uint8Array> | null | undefined;
        if (!body || typeof body.getReader !== 'function') {
          try { await response.body?.cancel(); } catch { /* best effort */ }
          stopped = true;
          options.onUnsupported();
          return;
        }

        // Do not reset the retry streak merely because the server returned
        // HTTP 200. A proxy can accept the stream and then stop forwarding
        // bytes; only a received heartbeat or real event proves liveness.
        const reader = body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        try {
          while (!stopped && !outer.signal.aborted) {
            let chunk: ReadableStreamReadResult<Uint8Array>;
            try {
              chunk = await readWithHeartbeatTimeout(reader);
            } catch (error) {
              // A silent half-open connection never reaches EOF. Cancel it so
              // the normal bounded reconnect path can resume from Last-Event-ID.
              try { await reader.cancel(error); } catch { /* best effort */ }
              throw error;
            }
            if (chunk.done) {
              buffer += decoder.decode();
              break;
            }
            if (chunk.value.byteLength > MAX_SSE_CHUNK_BYTES) {
              throw new Error('SSE network chunk exceeded the client safety limit');
            }
            buffer += decoder.decode(chunk.value, { stream: true });
            let boundary = buffer.search(/\r?\n\r?\n/);
            while (boundary >= 0) {
              const frame = buffer.slice(0, boundary);
              if (utf8ByteLength(frame) > MAX_SSE_FRAME_BYTES) {
                throw new Error('SSE frame exceeded the client safety limit');
              }
              const separator = buffer.slice(boundary).match(/^\r?\n\r?\n/)?.[0] ?? '\n\n';
              buffer = buffer.slice(boundary + separator.length);
              const parsed = parseFrame(frame);
              if (!parsed) {
                // SSE comments carry the server heartbeat.
                failures = 0;
              } else {
                if (parsed.eventName !== 'connected') failures = 0;
                let payload: unknown;
                try { payload = JSON.parse(parsed.data); } catch { payload = null; }
                const validatedEvent = chatLiveEventSchema.safeParse(payload);
                if (validatedEvent.success) {
                  const event = validatedEvent.data as ChatLiveEvent;
                  if (parsed.eventName === 'resync') event.type = 'resync';
                  if (parsed.eventName === 'connected') event.type = 'connected';
                  try { options.onEvent(event, parsed.id); } catch {
                    // Consumer bugs must not tear down the transport and cause a reconnect loop.
                  }
                }
              }
              boundary = buffer.search(/\r?\n\r?\n/);
            }
            if (utf8ByteLength(buffer) > MAX_SSE_BUFFER_BYTES) {
              // Reject a missing-delimiter/oversized frame instead of retaining unbounded memory.
              throw new Error('SSE frame exceeded the client safety limit');
            }
          }
        } finally {
          try { await reader.cancel(); } catch { /* connection already closed */ }
        }
        if (!stopped && !outer.signal.aborted) throw new Error('SSE stream closed');
      } catch {
        if (stopped || outer.signal.aborted) return;
        failures += 1;
        if (failures === 2) options.onRetry?.();
      } finally {
        outer.signal.removeEventListener('abort', abortCurrent);
        if (activeRequest === controller) activeRequest = null;
      }
      const baseDelay = Math.min(30_000, 1_000 * (2 ** Math.min(failures, 5)));
      const delay = Math.round(baseDelay * (0.75 + Math.random() * 0.5));
      if (!(await wait(delay, outer.signal))) return;
    }
  };

  void run();
  return () => {
    stopped = true;
    options.signal?.removeEventListener('abort', abortOuter);
    outer.abort();
    activeRequest?.abort();
  };
}
