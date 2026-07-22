/**
 * Playground UI entry — mounted by the plugin's /__playground HTML.
 *
 * Import order matters:
 *   1. Host CSS (theme tokens + utilities for host components on the canvas)
 *   2. playground-global.css (--pg-* chrome tokens, host-independent)
 *   3. playground-tailwind-entry.css (utilities for the playground's own code)
 * Host first / playground last so chrome styles win ties.
 */
import '../playground-global.css';
import '../playground-tailwind-entry.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { playgroundConfig } from '../playground.config';
import App from './App';

// Host stylesheets come from playground.config so any Vite host can point the
// playground at its global CSS. Loaded dynamically (they're host-app paths the
// bundler can't statically know); dev-only, so a microtask of FOUC is fine.
for (const href of playgroundConfig.hostCss ?? []) {
  void import(/* @vite-ignore */ href);
}

const rootElement = document.getElementById('pg-root');
if (!rootElement) throw new Error('[playground] #pg-root missing from entry HTML');

createRoot(rootElement).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
