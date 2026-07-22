/**
 * Playground app shell — replaces the Next.js page.tsx/layout.tsx/error.tsx/
 * loading.tsx route segment. Path-switches between the canvas, the standalone
 * iteration viewer (/__playground/iterations/:slug), and the PDF viewer
 * (/__playground/pdf?url=…).
 *
 * Before first render the registry is primed from the server's discovery
 * state (the Vite replacement for the statically-imported
 * registry.generated.ts), and re-primed whenever discovery changes.
 */

import { useEffect, useState } from 'react';
import PlaygroundClient from '../PlaygroundClient';
import PdfViewerClient from '../pdf/PdfViewerClient';
import { parsePdfViewerPages } from '../lib/pdf-utils';
import { initRegistryFromDiscovery } from '../registry';
import { CURSOR_CHAT_ENABLED, PROJECT_ID } from '../lib/playground-env';
import { PlaygroundErrorBoundary } from './PlaygroundErrorBoundary';
import PlaygroundLoading from './PlaygroundLoading';
import IterationViewer from './IterationViewer';

const UI_BASE = '/__playground';

/** Dispatched by PlaygroundClient after discovery analyze/commit succeeds. */
const DISCOVERY_UPDATED_EVENT = 'playground:discovery-updated';

function useRegistryReady(): boolean {
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let mounted = true;
    // Never block the shell on a slow/failed discovery fetch — the registry
    // rebuilds in place and fires its own update event once data arrives.
    const timeout = new Promise<void>((resolve) => setTimeout(resolve, 4000));
    void Promise.race([initRegistryFromDiscovery(), timeout]).then(() => {
      if (mounted) setReady(true);
    });

    const onDiscoveryUpdated = () => void initRegistryFromDiscovery();
    window.addEventListener(DISCOVERY_UPDATED_EVENT, onDiscoveryUpdated);
    return () => {
      mounted = false;
      window.removeEventListener(DISCOVERY_UPDATED_EVENT, onDiscoveryUpdated);
    };
  }, []);

  return ready;
}

function PdfViewerPage() {
  const params = new URLSearchParams(window.location.search);
  const pdfUrl = params.get('url') ?? '';
  const name = params.get('name')?.trim() || 'PDF';
  const pages = parsePdfViewerPages(params.get('pages') ?? undefined);

  if (!pdfUrl) {
    return (
      <div className="fixed inset-0 flex items-center justify-center bg-stone-100 text-stone-500 text-sm">
        Missing PDF URL
      </div>
    );
  }
  return <PdfViewerClient pdfUrl={pdfUrl} name={name} pages={pages} />;
}

export default function App() {
  const registryReady = useRegistryReady();
  const path = window.location.pathname;

  if (!registryReady) return <PlaygroundLoading />;

  let view: React.ReactNode;
  const iterationMatch = path.match(new RegExp(`^${UI_BASE}/iterations/([^/]+)/?$`));
  if (iterationMatch) {
    view = <IterationViewer slug={decodeURIComponent(iterationMatch[1])} />;
  } else if (path === `${UI_BASE}/pdf` || path === `${UI_BASE}/pdf/`) {
    view = <PdfViewerPage />;
  } else {
    view = <PlaygroundClient projectId={PROJECT_ID} cursorChatEnabled={CURSOR_CHAT_ENABLED} />;
  }

  return <PlaygroundErrorBoundary>{view}</PlaygroundErrorBoundary>;
}
