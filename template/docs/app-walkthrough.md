# Playground as an app walkthrough (non-invasive)

This project uses the Design Playground at `/__playground` as a **substitute for
walking the live app**, without refactoring host product views.

## How to walk the product

1. Open `http://localhost:8080/__playground` (this app’s Vite port).
2. Drag a **Route** (e.g. `/new`, `/credits`, `/campaigns`, `/brand-profile`, `/onboarding/brand/...`) onto the canvas.
3. Select the page node and use the **user / state** dropdowns on the node chrome
   to switch `__pg_user` / `__pg_state` (iframe remounts with the new fixture).
   Tick **Force mock** to preview against fixtures even while logged in.
4. For Brand Chat UI states without the live shell, drag **Brand Chat Page**
   under Components → Brand chat (playground composition).

If a route hangs or 404s, the page node now shows a **"Route didn’t respond"**
overlay (Retry / Open in tab) after ~10s instead of a blank frame.

### Preview query params (iframe only)

| Param | Values |
|-------|--------|
| `__pg=1` | Required — enables the auth preview seam (any host in DEV, not just localhost) |
| `__pg_user` | `brand` \| `creator` \| `agency` |
| `__pg_state` | `completed` (default), `onboarding-start`, `onboarding-brand-create`, `onboarding-brand-review`, `enriching`, `enriching-failed` |
| `__pg_force` | `1` — seed the mock session even if a real login is present (preview never hits the real backend) |

The marker survives a full reload **inside** the frame (persisted in the frame’s
`sessionStorage`); the top-level app always reads the query alone, so a stale
flag never leaks preview mode into normal browsing. Open-in-new-tab / double-click
route links intentionally **omit** `__pg` so real auth stays intact. Production
builds compile the bypass away via `import.meta.env.DEV`.

### API fixtures

When the mock session is active, `src/services/api-client.ts` routes calls
through `src/sections/auth/preview/preview-api-mocks.ts`, which answers **every
host API endpoint** (all ~66 client methods across auth, assistant, brand,
campaign, credit, discovery, simulation, niche, lookup, social, upload,
onboarding, agency) — so no page 401s during a preview. Page-critical GETs are
typed fixtures (`satisfies <Dto>`, so a backend schema change is a compile
error); mutations return a correctly-shaped ack (SuccessResponseDto or the
written entity) so a walk survives its first interaction; the assistant chat
turn streams a canned reply. A test (`preview-api-mocks.test.ts`) asserts the
full endpoint list stays covered — add an endpoint without a fixture and it
fails. Genuinely unmatched calls still soft-fail without tearing down the
seeded session.

Fixtures are assembled per persona from a single connected world
(`preview-world.ts`), so switching `__pg_user` changes campaigns / credits /
suggestions too — not just `/me`. Creator and agency personas render populated
(social profiles, niches, managed agency) instead of empty shells. Sending a
chat message in a preview streams a **canned assistant reply** (see
`preview-assistant-stream.ts`) instead of dying on a 401.

Every request (hit or miss) is logged to `window.__pgPreviewCoverage` in dev. A
selected page node shows this inline: a green **“N mocked”** chip (click to list
any **missing** endpoints), or an amber **“Live data”** badge when no fixtures
were used — meaning the frame is on a real session (untick nothing / tick **Force
mock** to switch). A missing fixture also logs `[playground preview] no fixture
for GET …`. The advertised walks below are covered by a test
(`preview-api-mocks.test.ts`, all three personas) so they can’t silently regress
to empty.

### Blocked components

Hook/router-coupled shells (e.g. `BrandChatView`, onboarding rail) stay
**skipped** in discovery. The sidebar **Blocked** section lists them with
reasons — prefer Routes iframes or playground `previews/` compositions.

### v2 route map (vs older playground)

| Walk | Route |
|------|-------|
| New chat / Brand Chat | `/new` |
| Credits | `/credits` |
| Campaigns | `/campaigns` |
| Brand profile / review | `/brand-profile` |
| Auth index `/` | Redirects to `/new` — walk `/new` instead |
