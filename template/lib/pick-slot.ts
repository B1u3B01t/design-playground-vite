/**
 * Point-and-pick inside a same-origin page iframe — the client half of
 * "make this part changeable".
 *
 * Page previews are same-origin, so the parent can read the iframe's DOM and
 * React fibers directly (`__reactFiber$*` expando keys — property access works
 * across realms; function-identity comparison does not, which is why we only
 * ever extract NAMES and let the server resolve them to source files).
 *
 * No script injection: listeners attach to `iframe.contentDocument`, and the
 * hover highlight is a node appended to the iframe's own body — so no
 * coordinate translation between frames is ever needed.
 */

/** Fired (by the chat bar) to start pick mode on a specific page node. */
export const PICK_SLOT_REQUEST_EVENT = 'playground:pick-slot-request';

export interface PickSlotRequestPayload {
  nodeId: string;
}

/** Fired (by the picker) to select an EXISTING section in the chat bar —
 * picking a part that's already changeable steers there instead of dead-ending. */
export const SELECT_SECTION_EVENT = 'playground:select-section';

export interface SelectSectionPayload {
  slot: string;
}

export interface PickCandidate {
  /** Runtime component name (fiber `type.name` / `displayName`). May be an
   * inner impl name (memo/forwardRef) — the server resolver handles that. */
  name: string;
  /** Iframe-viewport rect of the component's outermost DOM node. */
  rect: { x: number; y: number; width: number; height: number };
  /** That DOM node's className — becomes the slot's rootClassName. */
  className: string;
}

export interface SlotPickHandlers {
  /** Called once with the click point's component candidates (nearest first). */
  onPick(candidates: PickCandidate[]): void;
  /** Escape / detached iframe / no fibers found. */
  onCancel(): void;
}

interface FiberLike {
  type?: unknown;
  return?: FiberLike | null;
  child?: FiberLike | null;
  stateNode?: unknown;
}

const MAX_CANDIDATES = 6;
/** Components covering almost the whole viewport are layout/router shells the
 * user cannot have meant — picking them would slot the entire page. */
const MAX_VIEWPORT_COVERAGE = 0.85;

function getFiber(el: Element): FiberLike | null {
  for (const key of Object.keys(el)) {
    if (key.startsWith('__reactFiber$')) {
      return (el as unknown as Record<string, FiberLike>)[key] ?? null;
    }
  }
  return null;
}

/** The runtime name of a fiber's component, unwrapping memo/forwardRef. */
function componentName(type: unknown): string | null {
  if (typeof type === 'function') {
    const fn = type as { displayName?: string; name?: string };
    return fn.displayName || fn.name || null;
  }
  if (type && typeof type === 'object') {
    const wrapper = type as {
      displayName?: string;
      type?: unknown;
      render?: unknown;
    };
    if (wrapper.displayName) return wrapper.displayName;
    return componentName(wrapper.type ?? wrapper.render);
  }
  return null;
}

/** First host DOM node under a component fiber (its rendered root element). */
function hostNodeOf(fiber: FiberLike): Element | null {
  let current: FiberLike | null | undefined = fiber;
  let depth = 0;
  while (current && depth < 50) {
    const node = current.stateNode as { nodeType?: number } | null | undefined;
    if (node && node.nodeType === 1) return node as unknown as Element;
    current = current.child;
    depth += 1;
  }
  return null;
}

function isPickableName(name: string): boolean {
  return /^[A-Z][A-Za-z0-9]{1,63}$/.test(name) && !name.startsWith('_');
}

/** Walk fibers upward from an element, collecting named components with their
 * rendered rects — nearest (most specific) first. */
function candidatesFor(el: Element, doc: Document): PickCandidate[] {
  const viewportArea =
    (doc.documentElement?.clientWidth ?? 1) * (doc.documentElement?.clientHeight ?? 1);
  const out: PickCandidate[] = [];
  const seen = new Set<string>();
  let fiber = getFiber(el);
  let hops = 0;
  while (fiber && hops < 200 && out.length < MAX_CANDIDATES) {
    hops += 1;
    const name = componentName(fiber.type);
    if (name && isPickableName(name) && !seen.has(name)) {
      const host = hostNodeOf(fiber);
      if (host) {
        const rect = host.getBoundingClientRect();
        const coverage = (rect.width * rect.height) / Math.max(viewportArea, 1);
        if (rect.width > 24 && rect.height > 24 && coverage <= MAX_VIEWPORT_COVERAGE) {
          seen.add(name);
          out.push({
            name,
            rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
            className: typeof host.className === 'string' ? host.className : '',
          });
        }
      }
    }
    fiber = fiber.return ?? null;
  }
  return out;
}

/**
 * Enter pick mode on a page iframe. Returns a cleanup function (also invoked
 * internally on pick/cancel). Highlight + listeners live entirely inside the
 * iframe document, so removal is guaranteed by node removal even if the frame
 * navigates.
 */
export function beginSlotPick(iframe: HTMLIFrameElement, handlers: SlotPickHandlers): () => void {
  const doc = iframe.contentDocument;
  const win = iframe.contentWindow;
  if (!doc || !win || !doc.body) {
    handlers.onCancel();
    return () => undefined;
  }

  // Highlight overlay inside the iframe (no cross-frame coordinate math).
  const highlight = doc.createElement('div');
  highlight.setAttribute('data-pg-pick-highlight', '');
  Object.assign(highlight.style, {
    position: 'fixed',
    zIndex: '2147483646',
    pointerEvents: 'none',
    border: '2px solid #a21caf',
    background: 'rgba(162, 28, 175, 0.08)',
    borderRadius: '6px',
    display: 'none',
    transition: 'all 60ms ease-out',
  });
  const label = doc.createElement('div');
  Object.assign(label.style, {
    position: 'absolute',
    top: '-22px',
    left: '0',
    background: '#a21caf',
    color: 'white',
    font: '600 11px system-ui, sans-serif',
    padding: '2px 8px',
    borderRadius: '4px',
    whiteSpace: 'nowrap',
  });
  highlight.appendChild(label);
  doc.body.appendChild(highlight);

  let disposed = false;
  const cleanup = () => {
    if (disposed) return;
    disposed = true;
    doc.removeEventListener('mousemove', onMove, true);
    doc.removeEventListener('click', onClick, true);
    doc.removeEventListener('keydown', onKey, true);
    highlight.remove();
  };

  const onMove = (e: MouseEvent) => {
    const target = e.target as Element | null;
    if (!target) return;
    const [nearest] = candidatesFor(target, doc);
    if (!nearest) {
      highlight.style.display = 'none';
      return;
    }
    Object.assign(highlight.style, {
      display: 'block',
      left: `${nearest.rect.x}px`,
      top: `${nearest.rect.y}px`,
      width: `${nearest.rect.width}px`,
      height: `${nearest.rect.height}px`,
    });
    label.textContent = nearest.name;
  };

  const onClick = (e: MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const target = e.target as Element | null;
    const candidates = target ? candidatesFor(target, doc) : [];
    cleanup();
    if (candidates.length === 0) handlers.onCancel();
    else handlers.onPick(candidates);
  };

  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    cleanup();
    handlers.onCancel();
  };

  // Capture phase: the page underneath must not react to pick interactions.
  doc.addEventListener('mousemove', onMove, true);
  doc.addEventListener('click', onClick, true);
  doc.addEventListener('keydown', onKey, true);

  return cleanup;
}

/** Highlight one candidate's rect (popover hover) without being in pick mode. */
export function flashCandidateRect(
  iframe: HTMLIFrameElement,
  rect: PickCandidate['rect'] | null,
): void {
  const doc = iframe.contentDocument;
  if (!doc?.body) return;
  let el = doc.querySelector<HTMLElement>('[data-pg-pick-flash]');
  if (!rect) {
    el?.remove();
    return;
  }
  if (!el) {
    el = doc.createElement('div');
    el.setAttribute('data-pg-pick-flash', '');
    Object.assign(el.style, {
      position: 'fixed',
      zIndex: '2147483646',
      pointerEvents: 'none',
      border: '2px solid #a21caf',
      background: 'rgba(162, 28, 175, 0.10)',
      borderRadius: '6px',
    });
    doc.body.appendChild(el);
  }
  Object.assign(el.style, {
    left: `${rect.x}px`,
    top: `${rect.y}px`,
    width: `${rect.width}px`,
    height: `${rect.height}px`,
  });
}
