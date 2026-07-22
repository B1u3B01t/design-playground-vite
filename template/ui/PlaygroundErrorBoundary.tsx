import { Component, type ReactNode } from 'react';

/**
 * App-level error boundary — replaces the Next.js route-segment error.tsx.
 * Catches uncaught render errors from the canvas and shows a friendly
 * fallback instead of a blank screen.
 */
export class PlaygroundErrorBoundary extends Component<
  { children: ReactNode },
  { error: Error | null }
> {
  state = { error: null as Error | null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error) {
    // Surface the error to the dev terminal / any error reporting hook.
    console.error('[playground] error boundary caught:', error);
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;

    return (
      <div
        className="playground-main-view fixed inset-0 z-50 flex flex-col items-center justify-center overflow-hidden p-6"
        style={{ fontFamily: 'var(--pg-font-sans)', background: '#f5f5f4' }}
      >
        <div className="flex w-full max-w-md flex-col items-center gap-4 rounded-2xl border border-stone-200 bg-white p-8 text-center shadow-[0_1px_3px_rgba(0,0,0,0.04)]">
          <div
            className="flex h-11 w-11 items-center justify-center rounded-full bg-stone-100 text-stone-500"
            aria-hidden
          >
            <svg
              width="22"
              height="22"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0Z" />
              <line x1="12" y1="9" x2="12" y2="13" />
              <line x1="12" y1="17" x2="12.01" y2="17" />
            </svg>
          </div>

          <div className="flex flex-col gap-1.5">
            <h2 className="text-base font-semibold text-stone-800">
              Something went wrong in the playground
            </h2>
            <p className="text-sm text-stone-500">
              An unexpected error interrupted the canvas. You can try again, or
              check the terminal running your dev server for more detail.
            </p>
          </div>

          {error.message ? (
            <pre className="max-h-32 w-full overflow-auto rounded-lg border border-stone-200 bg-stone-50 p-3 text-left text-xs leading-relaxed break-words whitespace-pre-wrap text-stone-600">
              {error.message}
            </pre>
          ) : null}

          <button
            type="button"
            onClick={() => this.setState({ error: null })}
            className="mt-1 inline-flex h-9 items-center justify-center rounded-lg bg-stone-800 px-4 text-sm font-medium text-white transition-colors hover:bg-stone-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-stone-400 focus-visible:ring-offset-2"
          >
            Try again
          </button>
        </div>
      </div>
    );
  }
}
