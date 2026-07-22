# The page-preview seam (`__pg_*` contract)

Page nodes on the canvas render your **real pages** in same-origin iframes at
their real URLs. To preview them against mock personas, journey states, and
data scenarios — without touching your production code paths — the playground
appends query params to the iframe URL and **your app** decides what they mean.
That app-side code is the *preview seam*. The playground never intercepts your
network traffic; the seam is the only integration point.

## Params the playground sends

| Param | When | Meaning |
|---|---|---|
| `__pg=1` | always | This load is a playground preview. Your app should switch to mock data / a mock session so previews never hit a real backend. |
| `__pg_user=<value>` | user picker | Which mock persona to seed (values from `previewSeam.users`). |
| `__pg_state=<value>` | state picker | Which journey state the persona is in (values from `previewSeam.states`). |
| `__pg_force=1` | "Force mock" checkbox | Seed the mock session even when a real developer session exists. |
| `__pg_scenario=<value>` | data picker | How much data to show (values from `previewSeam.scenarios`, e.g. `typical` / `empty` / `dense` / `error`). |
| `__pg_variant_<slot>=<id>` | variant nodes | Handled by the plugin (module transform), not by your app. |

A param equal to the configured default preset is omitted — your seam's
no-param behavior *is* the default.

## What the host implements

1. **A reader** — a small module that parses `location.search` for the params
   above (only when `__pg=1` or during dev).
2. **A hook-in point** — wherever your app boots its data layer:
   - MSW hosts: consult the scenario/persona when building fixtures or inside
     handlers.
   - Axios/fetch hosts: an interceptor that returns fixtures when the marker
     is present.
   - Auth: when `__pg_user`/`__pg_state` is set (or `__pg_force=1`), seed a
     mock session instead of the real one.
3. **The declaration** — list the presets you implemented in
   `playground.config.tsx`:

```tsx
previewSeam: {
  // Omit any list your seam doesn't support — its picker stays hidden.
  users: [{ value: 'admin', label: 'Admin', default: true }, { value: 'viewer', label: 'Viewer' }],
  states: [{ value: 'onboarded', label: 'Onboarded', default: true }, { value: 'new', label: 'New user' }],
  scenarios: [
    { value: 'typical', label: 'Typical data', default: true },
    { value: 'empty', label: 'Empty' },
    { value: 'dense', label: 'Dense' },
    { value: 'error', label: 'API errors' },
  ],
},
```

`default: true` marks the value your seam assumes when the param is absent
(first entry otherwise).

## Minimal example (MSW host)

```ts
// src/mocks/playground-preview.ts
export type PreviewScenario = 'typical' | 'empty' | 'dense' | 'error';

export function previewScenario(): PreviewScenario {
  const params = new URLSearchParams(window.location.search);
  if (params.get('__pg') !== '1') return 'typical';
  const value = params.get('__pg_scenario');
  return value === 'empty' || value === 'dense' || value === 'error' ? value : 'typical';
}
```

…then consult `previewScenario()` where your fixtures are built, and declare
the four scenarios in `previewSeam.scenarios`. Hosts with a hardcoded mock
session (no real auth) don't need `users`/`states` at all.
