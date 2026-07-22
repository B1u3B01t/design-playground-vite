import { ComponentType } from 'react';
import { demoRegistryItems } from './examples/welcome/demo-registry';
import { createLazyComponent } from './lib/lazy-component';
import { PLAYGROUND_REL } from './lib/playground-env';
import { loadHostComponent, loadMockData } from './registry-modules';
import { playgroundFetch } from './lib/playground-fetch';
import type { ComponentSize, CursorChatSubmitPayload, StylingMode } from './lib/constants';
import { DEFAULT_STYLING_MODE } from './lib/constants';
import { iterationPrompt } from './prompts/iteration.prompt';
import { iterationFromIterationPrompt } from './prompts/iteration-from-iteration.prompt';
import { adoptIterationPrompt } from './prompts/adopt.prompt';
import {
  elementIterationPrompt,
  elementIterationFromIterationPrompt,
} from './prompts/element-iteration.prompt';
import {
  formatChildrenSection,
  formatCustomInstructionsSection,
  formatSkillSection,
  formatScreenshotSection,
  formatElementSelectionsSection,
  getStylingConstraint,
  getStylingQualityItem,
  getQualityChecklist,
} from './prompts/shared-sections';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface RegistryGroupItem {
  id: string;
  label: string;
  children: RegistryItem[];
}

// Re-export ComponentSize from constants for backward compatibility
export type { ComponentSize } from './lib/constants';

export interface RegistryLeafItem {
  id: string;
  label: string;
  Component: ComponentType<Record<string, unknown>>;
  props?: Record<string, unknown>;
  getProps?: () => Promise<Record<string, unknown>> | Record<string, unknown>;
  parentId?: string; // Optional parent component id for nested discovered components
  // Iteration metadata
  sourcePath: string;
  propsInterface: string;
  childComponents?: string[]; // Child component names that can be iterated
  size?: ComponentSize; // Display size for the component preview
  /** Discovery entry type — sidebar grouping (pages vs components). */
  entryType?: 'page' | 'component';
}

export type RegistryItem = RegistryGroupItem | RegistryLeafItem;

export function isGroup(item: RegistryItem): item is RegistryGroupItem {
  return 'children' in item && !('Component' in item);
}

export function isLeaf(item: RegistryItem): item is RegistryLeafItem {
  return 'Component' in item;
}

// ---------------------------------------------------------------------------
// Mock data imports
// ---------------------------------------------------------------------------


// ---------------------------------------------------------------------------
// Dynamic component imports
// ---------------------------------------------------------------------------


// ---------------------------------------------------------------------------
// Registry tree
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Hand-maintained registry entries.
//
// Discovered components are NO LONGER hand-edited here — they are built at
// runtime from discovery.json entries (status: 'added') using Vite's
// import.meta.glob module maps (see registry-modules.ts; this replaces the
// Next.js version's registry.generated.ts codegen). Any entries added here by
// hand are preserved: the merge de-dupes by id, preferring the generated
// version.
//
// Composed playground/previews/* wrappers (non-invasive Brand Chat shell, etc.)
// live here so we never refactor host containers just for the canvas.
// ---------------------------------------------------------------------------
const handMaintainedRegistry: RegistryItem[] = [
  {
    id: 'brand-chat-page',
    label: 'Brand Chat Page',
    Component: createLazyComponent(
      () => loadHostComponent('playground/previews/BrandChatPage.tsx', 'default'),
      'Brand Chat Page',
    ),
    getProps: async () => (await loadMockData('BrandChatPage')) ?? {},
    sourcePath: 'playground/previews/BrandChatPage.tsx',
    propsInterface: "type BrandChatPagePreviewProps = { mode?: 'landing' | 'active'; title?: string }",
    size: 'laptop',
    entryType: 'component',
  },
  {
    id: 'nav-chats-preview',
    label: 'Nav Chats Preview',
    Component: createLazyComponent(
      () => loadHostComponent('playground/previews/NavChatsPreview.tsx', 'default'),
      'Nav Chats Preview',
    ),
    getProps: async () => (await loadMockData('NavChatsPreview')) ?? {},
    sourcePath: 'playground/previews/NavChatsPreview.tsx',
    propsInterface: 'type NavChatsPreviewProps = { activeChatId?: string }',
    size: 'default',
    entryType: 'component',
  },
];

// ---------------------------------------------------------------------------
// Runtime-generated registry items (from discovery.json via the API).
// ---------------------------------------------------------------------------

/** Discovery entry shape (subset) — mirrors DiscoveryModal's DiscoveryEntry. */
interface DiscoveredEntry {
  id: string;
  status?: string;
  type?: string;
  route?: string;
  path?: string;
  analysis?: {
    registryId?: string;
    label?: string;
    importPath?: string;
    exportName?: string;
    propsInterface?: string;
    sourcePath?: string;
    size?: ComponentSize;
    childComponents?: string[];
    mockDataName?: string;
    parentId?: string;
  };
  parentId?: string;
}

const generatedRegistryItems: RegistryItem[] = [];

function entryToLeaf(entry: DiscoveredEntry): RegistryLeafItem | null {
  const a = entry.analysis;
  if (!a?.registryId || !a.importPath) return null;
  const exportName = a.exportName || 'default';
  const Component = createLazyComponent(
    () => loadHostComponent(a.importPath!, exportName),
    a.label || a.registryId,
  );
  const mockDataName = a.mockDataName;
  return {
    id: a.registryId,
    label: a.label || a.registryId,
    Component,
    getProps: mockDataName ? async () => (await loadMockData(mockDataName)) ?? {} : undefined,
    parentId: a.parentId ?? entry.parentId,
    sourcePath: a.sourcePath || a.importPath,
    propsInterface: a.propsInterface || '',
    childComponents: a.childComponents,
    size: a.size,
    entryType: entry.type === 'page' ? 'page' : 'component',
  };
}

/** Fired on window whenever the registry is rebuilt from fresh discovery data. */
export const REGISTRY_UPDATED_EVENT = 'playground:registry-updated';

// ---------------------------------------------------------------------------
// Page pseudo-items — iteration metadata for app routes.
//
// Pages render as same-origin iframes (never through Component), but the
// Iterate flow resolves prompts through the registry: these stubs give every
// discovered route a resolvable item keyed by its canvas componentId
// (`page:<route>`) carrying the route FILE as sourcePath. Kept out of the
// sidebar tree — resolveRegistryItem falls back to this map, like the demos.
// ---------------------------------------------------------------------------

const PageStubComponent: ComponentType<Record<string, unknown>> = () => null;
const pageRegistryItems: Record<string, RegistryLeafItem> = {};

function rebuildPageItems(entries: DiscoveredEntry[]): void {
  for (const key of Object.keys(pageRegistryItems)) delete pageRegistryItems[key];
  for (const entry of entries) {
    if (entry.type !== 'page' || !entry.route) continue;
    // Runtime-only routes carry no source file — nothing to iterate on.
    if (!entry.path || entry.path.startsWith('route:')) continue;
    const id = `page:${entry.route}`;
    pageRegistryItems[id] = {
      id,
      label: entry.route,
      Component: PageStubComponent,
      sourcePath: entry.path,
      propsInterface:
        '// Full-page route component — renders a complete page and takes no props',
      size: 'laptop',
    };
  }
}

/**
 * Rebuild the registry from the server's discovery state. Mutates the exported
 * `registry` / `flatRegistry` containers IN PLACE so every module that
 * imported them sees the update, then fires REGISTRY_UPDATED_EVENT for UI that
 * needs a re-render. (The Next.js version got this for free via HMR when the
 * codegen rewrote registry.generated.ts.)
 */
export async function initRegistryFromDiscovery(): Promise<void> {
  try {
    const res = await playgroundFetch('/playground/api/discover');
    if (!res.ok) return;
    const data = (await res.json()) as { entries?: DiscoveredEntry[] };
    const entries = Array.isArray(data.entries) ? data.entries : [];
    const leaves = entries
      .filter((e) => e.status === 'added' || e.status === 'enriched')
      .map(entryToLeaf)
      .filter((leaf): leaf is RegistryLeafItem => leaf !== null);

    generatedRegistryItems.length = 0;
    generatedRegistryItems.push(...leaves);

    rebuildPageItems(entries);

    const rebuilt = buildRegistry();
    registry.length = 0;
    registry.push(...rebuilt);

    for (const key of Object.keys(flatRegistry)) delete flatRegistry[key];
    flattenRegistry(registry, flatRegistry);

    window.dispatchEvent(new CustomEvent(REGISTRY_UPDATED_EVENT));
  } catch (err) {
    console.warn('[playground] registry init from discovery failed:', err);
  }
}

/**
 * Build the exported registry tree by merging the generated (discovered) leaves
 * into the hand-maintained entries.
 *
 * - Discovered leaves go under domain subgroups derived from `sourcePath`
 *   (Auth / Onboarding / Brand chat / …) nested under Components or Pages.
 * - The `pages` group is only included when it has children, so the sidebar's
 *   designed empty state can render on a fresh install.
 * - De-dupe by leaf id across generated + hand-maintained, preferring generated.
 */
function subgroupForSourcePath(sourcePath: string | undefined): string {
  const p = (sourcePath || '').replace(/\\/g, '/').toLowerCase();
  if (
    p.includes('/previews/brandchat') ||
    p.includes('brand-chat') ||
    p.includes('brandchat') ||
    p.includes('/routes/_auth/new')
  ) {
    return 'Brand chat';
  }
  if (p.includes('/credits') || p.includes('nav-credits')) return 'Credits';
  if (p.includes('/campaigns')) return 'Campaigns';
  if (p.includes('/brand-review') || p.includes('brand-profile')) return 'Brand profile';
  if (p.includes('/sections/auth') || p.includes('/auth/')) return 'Auth';
  if (p.includes('/onboarding')) return 'Onboarding';
  if (p.includes('/conversation')) return 'Conversation';
  if (p.includes('/discovery')) return 'Discovery';
  if (p.includes('/layouts/') || p.includes('dashboard')) return 'Layout';
  if (p.includes('/components/ui/') || p.includes('/components/logo') || p.includes('/components/loading')) {
    return 'UI';
  }
  if (p.includes('/previews/')) return 'Playground previews';
  return 'Other';
}

function nestByDomain(leaves: RegistryLeafItem[]): RegistryItem[] {
  const buckets = new Map<string, RegistryLeafItem[]>();
  for (const leaf of leaves) {
    const key = subgroupForSourcePath(leaf.sourcePath);
    const list = buckets.get(key) ?? [];
    list.push(leaf);
    buckets.set(key, list);
  }
  const order = [
    'Brand chat',
    'Conversation',
    'Discovery',
    'Campaigns',
    'Credits',
    'Brand profile',
    'Auth',
    'Onboarding',
    'Layout',
    'UI',
    'Playground previews',
    'Other',
  ];
  const keys = [
    ...order.filter((k) => buckets.has(k)),
    ...[...buckets.keys()].filter((k) => !order.includes(k)).sort(),
  ];
  return keys.map((label) => ({
    id: `group-${label.toLowerCase().replace(/\s+/g, '-')}`,
    label,
    children: (buckets.get(label) ?? []).sort((a, b) => a.label.localeCompare(b.label)),
  }));
}

function buildRegistry(): RegistryItem[] {
  const result: RegistryItem[] = [];
  const pagesChildren: RegistryLeafItem[] = [];
  const componentChildren: RegistryLeafItem[] = [];
  const seenLeafIds = new Set<string>();

  // Generated (discovered) leaves win on id collisions — add them first,
  // split by discovery entry type (pages vs components).
  for (const item of generatedRegistryItems) {
    if (isLeaf(item)) {
      if (seenLeafIds.has(item.id)) continue;
      seenLeafIds.add(item.id);
      (item.entryType === 'page' ? pagesChildren : componentChildren).push(item);
    } else if (isGroup(item)) {
      // A generated group (rare) is merged as a top-level group verbatim.
      result.push(item);
    }
  }

  // Fold hand-maintained entries in, preserving any existing structure.
  for (const item of handMaintainedRegistry) {
    if (isGroup(item)) {
      if (item.id === 'pages' || item.id === 'components') {
        const bucket = item.id === 'pages' ? pagesChildren : componentChildren;
        for (const child of item.children) {
          if (isLeaf(child) && !seenLeafIds.has(child.id)) {
            seenLeafIds.add(child.id);
            bucket.push(child);
          }
        }
      } else {
        result.push(item);
      }
    } else if (isLeaf(item)) {
      if (!seenLeafIds.has(item.id)) {
        seenLeafIds.add(item.id);
        (item.entryType === 'page' ? pagesChildren : componentChildren).push(item);
      }
    }
  }

  // Only include groups that actually have children so the sidebar's empty
  // state can show on a fresh install.
  if (componentChildren.length > 0) {
    result.unshift({
      id: 'components',
      label: 'Components',
      children: nestByDomain(componentChildren),
    });
  }
  if (pagesChildren.length > 0) {
    result.unshift({
      id: 'pages',
      label: 'Pages',
      children: nestByDomain(pagesChildren),
    });
  }

  return result;
}

export const registry: RegistryItem[] = buildRegistry();

// ---------------------------------------------------------------------------
// Flatten helper
// ---------------------------------------------------------------------------

export function flattenRegistry(
  items: RegistryItem[],
  result: Record<string, RegistryLeafItem> = {}
): Record<string, RegistryLeafItem> {
  for (const item of items) {
    if (isLeaf(item)) {
      result[item.id] = item;
    } else if (isGroup(item)) {
      flattenRegistry(item.children, result);
    }
  }
  return result;
}

export const flatRegistry = flattenRegistry(registry);

/**
 * Preload all dynamic components in the registry.
 * Calling .preload() on a next/dynamic component triggers chunk compilation
 * without rendering, preventing HMR cascades when components are first dropped
 * onto the canvas in dev mode.
 */
export function preloadAllComponents(): void {
  for (const item of Object.values(flatRegistry)) {
    const Component = item.Component as ComponentType<Record<string, unknown>> & { preload?: () => void };
    if (typeof Component?.preload === 'function') {
      Component.preload();
    }
  }
}

// ---------------------------------------------------------------------------
// Registry resolution
// ---------------------------------------------------------------------------

/**
 * Resolve a component by ID from the flat registry.
 * All components — examples and discovered — live in the registry tree above.
 * Falls back to the built-in onboarding demo components, which are kept out of
 * the registry tree (and sidebar) but must still resolve for the seeded first-run
 * demo nodes. See examples/welcome/demo-registry.tsx.
 */
export function resolveRegistryItem(componentId: string): RegistryLeafItem | null {
  return (
    flatRegistry[componentId] ??
    pageRegistryItems[componentId] ??
    demoRegistryItems[componentId] ??
    null
  );
}

/**
 * Convert a kebab-case registry ID to PascalCase.
 * e.g. "manifesto-page" → "ManifestoPage", "signup-form" → "SignupForm"
 *
 * This is used for iteration filenames so that the filename prefix can be
 * reliably converted back to the registry ID via the inverse transformation
 * (PascalCase → kebab-case) during iteration scanning. Page ids carry route
 * separators ("page:/app/insights") — normalize every non-alphanumeric run to
 * a dash first so the filename stays clean ("PageAppInsights").
 */
export function registryIdToPascalCase(id: string): string {
  return id
    .replace(/[^a-zA-Z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .replace(/(^|-)([a-z])/g, (_, _sep, char) => char.toUpperCase());
}

// ---------------------------------------------------------------------------
// Prompt generator
// ---------------------------------------------------------------------------

export function generateIterationPrompt(
  componentId: string,
  iterationCount: number = 4,
  startNumber: number = 1,
  depth: 'shell' | '1-level' | 'all' = 'all',
  customInstructions?: string,
  skillPrompt?: string,
  stylingMode: StylingMode = DEFAULT_STYLING_MODE,
  screenshotPath?: string,
  referenceNodesSection?: string,
): string {
  const item = resolveRegistryItem(componentId);
  if (!item) return '';

  const componentName = item.label.replace(/\s*\(.*\)/, '');
  const cleanComponentName = registryIdToPascalCase(componentId);
  const depthLabel = depth === 'shell' ? 'Shell only' : depth === '1-level' ? '1 level deep' : 'All levels';

  const childrenSection = formatChildrenSection(item.childComponents);
  const customInstructionsSection = formatCustomInstructionsSection(customInstructions);
  const skillSection = formatSkillSection(skillPrompt);

  const iterationNumbers = Array.from(
    { length: iterationCount },
    (_, i) => startNumber + i,
  );

  const iterationSavesBlock = iterationNumbers
    .map((n) => `   - Save as ${PLAYGROUND_REL}/iterations/${cleanComponentName}.iteration-${n}.tsx`)
    .join('\n');

  return iterationPrompt({
    skillSection,
    componentName,
    sourcePath: item.sourcePath,
    iterationCount: String(iterationCount),
    depthLabel,
    childrenSection,
    propsInterface: item.propsInterface,
    cleanComponentName,
    componentId,
    customInstructionsSection,
    stylingConstraint: getStylingConstraint(stylingMode),
    qualityChecklist: getQualityChecklist(stylingMode),
    iterationNumbersList: iterationNumbers.join(', '),
    iterationSavesBlock,
    screenshotSection: formatScreenshotSection(screenshotPath),
    referenceNodesSection: referenceNodesSection || '',
  });
}

// ---------------------------------------------------------------------------
// Iteration-from-iteration prompt generator
// ---------------------------------------------------------------------------

export function generateIterationFromIterationPrompt(
  componentId: string,
  sourceIterationFilename: string,
  iterationCount: number,
  startNumber: number,
  depth: 'shell' | '1-level' | 'all' = 'all',
  customInstructions?: string,
  skillPrompt?: string,
  stylingMode: StylingMode = DEFAULT_STYLING_MODE,
  screenshotPath?: string,
  referenceNodesSection?: string,
): string {
  const item = resolveRegistryItem(componentId);
  if (!item) return '';

  const componentName = item.label.replace(/\s*\(.*\)/, '');
  const cleanComponentName = registryIdToPascalCase(componentId);
  const depthLabel = depth === 'shell' ? 'Shell only' : depth === '1-level' ? '1 level deep' : 'All levels';
  const endNumber = startNumber + iterationCount - 1;
  const iterationSourcePath = `${PLAYGROUND_REL}/iterations/${sourceIterationFilename}`;

  const childrenSection = formatChildrenSection(item.childComponents);
  const customInstructionsSection = formatCustomInstructionsSection(customInstructions);
  const skillSection = formatSkillSection(skillPrompt);

  const iterationNumbers = Array.from(
    { length: iterationCount },
    (_, i) => startNumber + i,
  );

  const iterationSavesBlock = iterationNumbers
    .map((n) => `   - Save as ${PLAYGROUND_REL}/iterations/${cleanComponentName}.iteration-${n}.tsx`)
    .join('\n');

  return iterationFromIterationPrompt({
    skillSection,
    componentName,
    sourcePath: item.sourcePath,
    iterationSourcePath,
    iterationCount: String(iterationCount),
    startNumber: String(startNumber),
    endNumber: String(endNumber),
    depthLabel,
    childrenSection,
    propsInterface: item.propsInterface,
    iterationSavesBlock,
    treeParent: sourceIterationFilename,
    customInstructionsSection,
    iterationNumbersList: iterationNumbers.join(', '),
    sourceIterationFilename,
    stylingConstraint: getStylingConstraint(stylingMode),
    screenshotSection: formatScreenshotSection(screenshotPath),
    referenceNodesSection: referenceNodesSection || '',
  });
}

// ---------------------------------------------------------------------------
// Element-targeted iteration prompt generator
// ---------------------------------------------------------------------------

export function generateElementIterationPrompt(
  componentId: string,
  startNumber: number,
  iterationCount: number,
  depth: 'shell' | '1-level' | 'all' = 'all',
  elementSelections: CursorChatSubmitPayload['elementSelections'],
  customInstructions?: string,
  skillPrompt?: string,
  stylingMode: StylingMode = DEFAULT_STYLING_MODE,
  screenshotPath?: string,
  referenceNodesSection?: string,
): string {
  const item = flatRegistry[componentId];
  if (!item) return '';

  const componentName = item.label.replace(/\s*\(.*\)/, '');
  const cleanComponentName = registryIdToPascalCase(componentId);
  const depthLabel = depth === 'shell' ? 'Shell only' : depth === '1-level' ? '1 level deep' : 'All levels';

  const childrenSection = formatChildrenSection(item.childComponents);
  const customInstructionsSection = formatCustomInstructionsSection(customInstructions);
  const skillSection = formatSkillSection(skillPrompt);
  const elementSelectionsSection = formatElementSelectionsSection(elementSelections);

  const iterationNumbers = Array.from(
    { length: iterationCount },
    (_, i) => startNumber + i,
  );

  const iterationSavesBlock = iterationNumbers
    .map((n) => `   - Save as ${PLAYGROUND_REL}/iterations/${cleanComponentName}.iteration-${n}.tsx`)
    .join('\n');

  return elementIterationPrompt({
    skillSection,
    componentName,
    sourcePath: item.sourcePath,
    depthLabel,
    childrenSection,
    propsInterface: item.propsInterface,
    cleanComponentName,
    componentId,
    customInstructionsSection,
    elementSelectionsSection,
    iterationCount: String(iterationCount),
    iterationNumbersList: iterationNumbers.join(', '),
    iterationSavesBlock,
    stylingQualityItem: getStylingQualityItem(stylingMode),
    screenshotSection: formatScreenshotSection(screenshotPath),
    referenceNodesSection: referenceNodesSection || '',
  });
}

export function generateElementIterationFromIterationPrompt(
  componentId: string,
  sourceIterationFilename: string,
  startNumber: number,
  iterationCount: number,
  depth: 'shell' | '1-level' | 'all' = 'all',
  elementSelections: CursorChatSubmitPayload['elementSelections'],
  customInstructions?: string,
  skillPrompt?: string,
  stylingMode: StylingMode = DEFAULT_STYLING_MODE,
  screenshotPath?: string,
  referenceNodesSection?: string,
): string {
  const item = flatRegistry[componentId];
  if (!item) return '';

  const componentName = item.label.replace(/\s*\(.*\)/, '');
  const cleanComponentName = registryIdToPascalCase(componentId);
  const depthLabel = depth === 'shell' ? 'Shell only' : depth === '1-level' ? '1 level deep' : 'All levels';
  const iterationSourcePath = `${PLAYGROUND_REL}/iterations/${sourceIterationFilename}`;

  const childrenSection = formatChildrenSection(item.childComponents);
  const customInstructionsSection = formatCustomInstructionsSection(customInstructions);
  const skillSection = formatSkillSection(skillPrompt);
  const elementSelectionsSection = formatElementSelectionsSection(elementSelections);

  const iterationNumbers = Array.from(
    { length: iterationCount },
    (_, i) => startNumber + i,
  );

  const iterationSavesBlock = iterationNumbers
    .map((n) => `   - Save as ${PLAYGROUND_REL}/iterations/${cleanComponentName}.iteration-${n}.tsx`)
    .join('\n');

  return elementIterationFromIterationPrompt({
    skillSection,
    componentName,
    sourcePath: item.sourcePath,
    iterationSourcePath,
    depthLabel,
    childrenSection,
    propsInterface: item.propsInterface,
    cleanComponentName,
    componentId,
    customInstructionsSection,
    elementSelectionsSection,
    iterationCount: String(iterationCount),
    iterationNumbersList: iterationNumbers.join(', '),
    iterationSavesBlock,
    treeParent: sourceIterationFilename,
    sourceIterationFilename,
    stylingQualityItem: getStylingQualityItem(stylingMode),
    screenshotSection: formatScreenshotSection(screenshotPath),
    referenceNodesSection: referenceNodesSection || '',
  });
}

// ---------------------------------------------------------------------------
// Adopt prompt generator
// ---------------------------------------------------------------------------

export function generateAdoptPrompt(
  componentId: string,
  iterationFilename: string
): string {
  const item = resolveRegistryItem(componentId);
  const originalPath = item?.sourcePath || `src/components/${iterationFilename.split('.iteration')[0]}.tsx`;
  const iterationPath = `${PLAYGROUND_REL}/iterations/${iterationFilename}`;

  return adoptIterationPrompt({ originalPath, iterationPath });
}
