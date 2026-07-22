'use client';

import type {
  PagePreviewScenario,
  PagePreviewState,
  PagePreviewUser,
} from '../../lib/page-preview';
import {
  PAGE_PREVIEW_SCENARIOS,
  PAGE_PREVIEW_STATES,
  PAGE_PREVIEW_USERS,
} from '../../lib/page-preview';

interface PagePreviewControlsProps {
  previewUser?: PagePreviewUser;
  previewState?: PagePreviewState;
  previewForce?: boolean;
  previewScenario?: PagePreviewScenario;
  onChange: (next: {
    previewUser: PagePreviewUser;
    previewState: PagePreviewState;
    previewForce: boolean;
    previewScenario: PagePreviewScenario;
  }) => void;
}

/**
 * Compact controls on selected page nodes — remount the iframe with new
 * `__pg_user` / `__pg_state` / `__pg_force` without editing the URL by hand.
 * (Section-variant swapping spawns separate nodes — see PageVariantSpawner.)
 */
export function PagePreviewControls({
  previewUser = 'brand',
  previewState = 'completed',
  previewForce = false,
  previewScenario = 'typical',
  onChange,
}: PagePreviewControlsProps) {
  return (
    <div className="flex flex-wrap items-center gap-1.5 nodrag nopan">
      <label className="flex items-center gap-1 text-[10px] text-stone-500">
        <span className="sr-only">Preview user</span>
        <select
          value={previewUser}
          onChange={(e) =>
            onChange({
              previewUser: e.target.value as PagePreviewUser,
              previewState,
              previewForce,
              previewScenario,
            })
          }
          className="h-6 max-w-[6.5rem] rounded-md border border-stone-200 bg-white px-1.5 text-[11px] text-stone-700"
        >
          {PAGE_PREVIEW_USERS.map((u) => (
            <option key={u.value} value={u.value}>
              {u.label}
            </option>
          ))}
        </select>
      </label>
      <label className="flex items-center gap-1 text-[10px] text-stone-500">
        <span className="sr-only">Preview state</span>
        <select
          value={previewState}
          onChange={(e) =>
            onChange({
              previewUser,
              previewState: e.target.value as PagePreviewState,
              previewForce,
              previewScenario,
            })
          }
          className="h-6 max-w-[8.5rem] rounded-md border border-stone-200 bg-white px-1.5 text-[11px] text-stone-700"
        >
          {PAGE_PREVIEW_STATES.map((s) => (
            <option key={s.value} value={s.value}>
              {s.label}
            </option>
          ))}
        </select>
      </label>
      <label
        className="flex items-center gap-1 text-[10px] text-stone-500"
        title="How much data this preview shows — check designs against empty and busy screens too"
      >
        <span className="text-[10px] text-stone-400">Data</span>
        <select
          value={previewScenario}
          onChange={(e) =>
            onChange({
              previewUser,
              previewState,
              previewForce,
              previewScenario: e.target.value as PagePreviewScenario,
            })
          }
          className="h-6 max-w-[9rem] rounded-md border border-stone-200 bg-white px-1.5 text-[11px] text-stone-700"
        >
          {PAGE_PREVIEW_SCENARIOS.map((s) => (
            <option key={s.value} value={s.value}>
              {s.label}
            </option>
          ))}
        </select>
      </label>
      <label
        className="flex items-center gap-1 text-[11px] text-stone-600"
        title="Seed the mock session even if you are logged in, so this preview never hits the real backend with your real account."
      >
        <input
          type="checkbox"
          checked={previewForce}
          onChange={(e) =>
            onChange({ previewUser, previewState, previewForce: e.target.checked, previewScenario })
          }
          className="h-3 w-3 accent-emerald-500"
        />
        Force mock
      </label>
    </div>
  );
}
