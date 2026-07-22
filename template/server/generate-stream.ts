import { generationEvents, getGenerationStatus } from './generate-state';

/**
 * Build the SSE `Response` for `GET ?action=events`.
 *
 * The client connects when generation starts and receives events each time
 * tree.json changes (i.e. a new iteration was registered), plus throttled
 * assistant-preview text and a terminal `done`.
 */
export function createEventStreamResponse(): Response {
  // SSE stream for progressive iteration detection.
  // The client connects when generation starts and receives events
  // each time tree.json changes (i.e. a new iteration was registered).
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      // If no generation is active (including lockfile/PID recovery signal),
      // send done immediately and close.
      const status = getGenerationStatus();
      if (!status.generationActive) {
        controller.enqueue(encoder.encode('data: {"type":"done"}\n\n'));
        controller.close();
        return;
      }

      const onIteration = () => {
        try {
          controller.enqueue(encoder.encode('data: {"type":"iteration-added"}\n\n'));
        } catch { /* stream may already be closed */ }
      };

      const onDone = () => {
        try {
          controller.enqueue(encoder.encode('data: {"type":"done"}\n\n'));
          controller.close();
        } catch { /* stream may already be closed */ }
        cleanup();
      };

      const onAgentPreview = (payload: { componentId: string; text: string }) => {
        try {
          controller.enqueue(
            encoder.encode(
              `data: ${JSON.stringify({
                type: 'agent-preview',
                componentId: payload.componentId,
                text: payload.text,
              })}\n\n`,
            ),
          );
        } catch { /* stream may already be closed */ }
      };

      const cleanup = () => {
        generationEvents.removeListener('iteration-added', onIteration);
        generationEvents.removeListener('done', onDone);
        generationEvents.removeListener('agent-preview', onAgentPreview);
      };

      generationEvents.on('iteration-added', onIteration);
      generationEvents.on('done', onDone);
      generationEvents.on('agent-preview', onAgentPreview);
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
    },
  });
}
