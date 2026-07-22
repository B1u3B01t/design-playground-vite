'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useReactFlow } from '@xyflow/react';
import {
  InlineReference,
  InlineReferenceInput,
  InlineReferenceContent,
  type Segment,
  type InlineReferenceHandle,
} from './ui/inline-reference';
import type { PlaygroundSkill } from './skills';
import { ImpeccableSkillPicker } from './ui/impeccable-skill-picker';
import { ImpeccableDemoteMenu } from './ui/impeccable-demote-menu';
import { useImpeccableSkillPicker } from './hooks/useImpeccableSkillPicker';
import { extractChatPayload } from './lib/extract-payload';
import { useAvailableModels } from './nodes/shared/IterateDialogParts';
import { useModelCycle } from './hooks/useModelCycle';
import { useSkills } from './hooks/useSkills';
import { captureClient } from './lib/telemetry/client';
import { safeModel, safeSkills } from './lib/telemetry/schema';
import { getModelIconConfig } from './lib/model-icons';
import {
  CURSOR_CHAT_ACTIVE_EVENT,
  CURSOR_CHAT_DEFAULT_COUNT,
  DOCKED_CHAT_BAR_MODE,
  ENABLE_FREEFORM_CHAT,
  GENERATION_START_EVENT,
  GENERATION_COMPLETE_EVENT,
  GENERATION_ERROR_EVENT,
  GENERATION_AGENT_PREVIEW_EVENT,
  canSubmitReferenceOnlyChat,
  type CursorChatActivePayload,
  type CursorChatSubmitPayload,
  type GenerationStartPayload,
  type GenerationCompletePayload,
  type GenerationErrorPayload,
  type GenerationAgentPreviewPayload,
} from './lib/constants';
import { matchesAction, formatKeyCombo, getCombo } from './lib/keybindings';
import type { SelectedElement } from './lib/element-context';
import type { SelectedNodeContext } from './hooks/useNodeSelection';
import { useModelSettingsStore } from './lib/model-settings-store';
import { useDevModeStore } from './lib/dev-mode-store';
import { toast } from 'sonner';
import { playgroundFetch } from './lib/playground-fetch';
import {
  SPAWN_VARIANT_NODES_EVENT,
  VARIANTS_CHANGED_EVENT,
  type SpawnVariantNodesPayload,
} from './lib/spawn-variant-nodes';
import {
  PICK_SLOT_REQUEST_EVENT,
  SELECT_SECTION_EVENT,
  type PickSlotRequestPayload,
  type SelectSectionPayload,
} from './lib/pick-slot';
import {
  EditIcon,
  ExploreIcon,
  FrameIcon,
  BracketIcon,
  PillLeadingRemoveSlot,
  IterationCountDragger,
  SendArrowIcon,
} from './ui/chat-bits';

// ---------------------------------------------------------------------------
// Section-variant run records (mirror of server/variant-runs.ts VariantRun —
// just the fields this surface reads)
// ---------------------------------------------------------------------------

interface VariantRunInfo {
  runId: string;
  slot: string;
  prompt: string;
  count: number;
  status: 'queued' | 'generating' | 'validating' | 'retrying' | 'done' | 'failed';
  createdIds: string[];
  failedIds: string[];
  warnings: string[];
  error: string | null;
  endedAt: number | null;
  sourceNodeId?: string;
  baseVariantId?: string;
}

// How many designs a run makes. The server caps at 6; refines default to 1
// (focused change), fresh generations to 3 (enough to compare).
const MAX_VARIANT_COUNT = 6;
const DEFAULT_GENERATE_COUNT = 3;
const DEFAULT_REFINE_COUNT = 1;

const COUNT_WORDS: Record<string, number> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
};

/**
 * An explicit "2 variations" / "four designs" in the prompt sets how many
 * files the run creates — without it, users asking for 2 always got 3.
 */
function parseRequestedCount(promptText: string): number | undefined {
  const match = promptText.match(
    /\b(\d{1,2}|one|two|three|four|five|six)\s+(?:new\s+|more\s+|different\s+)?(?:designs?|versions?|variations?|variants?|options?|layouts?|ideas?)\b/i,
  );
  if (!match) return undefined;
  const raw = match[1].toLowerCase();
  const parsed = COUNT_WORDS[raw] ?? Number(raw);
  if (!Number.isFinite(parsed) || parsed < 1) return undefined;
  return Math.min(parsed, MAX_VARIANT_COUNT);
}

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

interface DockedChatBarProps {
  isGenerating: boolean;
  onSubmit: (payload: CursorChatSubmitPayload) => Promise<void>;
  selectedElements?: SelectedElement[];
  onRemoveElement?: (index: number) => void;
  onClearElements?: () => void;
  selectedNodes?: SelectedNodeContext[];
  onRemoveNode?: (nodeId: string) => void;
  onClearNodes?: () => void;
}

// ---------------------------------------------------------------------------
// Small node-reference glyphs (match CursorChat's reference chips)
// ---------------------------------------------------------------------------

function ImageRefIcon() {
  return (
    <svg width="10" height="10" viewBox="0 0 16 16" fill="none" className="flex-shrink-0">
      <rect x="2" y="2" width="12" height="12" rx="2" stroke="currentColor" strokeWidth="1.5" />
      <circle cx="6" cy="6" r="1.5" stroke="currentColor" strokeWidth="1" />
      <path d="M2 11l3-3 2 2 3-3 4 4" stroke="currentColor" strokeWidth="1" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function NodeRefIcon() {
  return (
    <svg width="10" height="10" viewBox="0 0 16 16" fill="none" className="flex-shrink-0">
      <rect x="2" y="2" width="12" height="12" rx="2" stroke="currentColor" strokeWidth="1.5" />
      <path d="M5 6h6M5 8h4" stroke="currentColor" strokeWidth="1" strokeLinecap="round" />
    </svg>
  );
}

// ---------------------------------------------------------------------------
// DockedChatBar — always-on, bottom-center composer
// ---------------------------------------------------------------------------
// A new chat surface that COEXISTS with the cursor-following CursorChat. It is
// docked at the bottom-center of the screen, collapsed to a slim pill when idle
// and expanded on focus. It reuses the same submit→generate pipeline
// (CursorChatSubmitPayload → onSubmit) as CursorChat: raw freeform generation
// with nothing selected, or Edit/Explore against the current canvas selection.
// ---------------------------------------------------------------------------

// Cursor-proximity thresholds (px) for the minimise/expand hysteresis.
const NEAR_PX = 44;
const FAR_PX = 120;

export default function DockedChatBar({
  onSubmit,
  selectedElements,
  onRemoveElement,
  onClearElements,
  selectedNodes,
  onRemoveNode,
  onClearNodes,
}: DockedChatBarProps) {
  const [expanded, setExpanded] = useState(false);
  const [segments, setSegments] = useState<Segment[]>([]);
  const skills = useSkills();
  // Default to Explore: editing mutates the user's real source files in place,
  // so it must be an explicit choice, not the default (audit F21).
  const [chatMode, setChatMode] = useState<'edit' | 'explore' | 'raw'>('explore');
  const [iterationCount, setIterationCount] = useState(CURSOR_CHAT_DEFAULT_COUNT);
  // While the cursor-following CursorChat is active, the dock defers entirely.
  const [cursorChatActive, setCursorChatActive] = useState(false);
  // Pinned edit/explore target. Once a draft is non-empty, the target is PINNED
  // so that clicking another node on the canvas adds it as a reference instead
  // of stealing the target (React Flow's default click replaces selection). The
  // snapshot keeps the target chip alive even if the pinned node is deselected.
  const [pinnedTargetId, setPinnedTargetId] = useState<string | null>(null);
  const [pinnedTargetSnapshot, setPinnedTargetSnapshot] =
    useState<SelectedNodeContext | null>(null);

  const rootRef = useRef<HTMLDivElement | null>(null);
  const inlineRefContainerRef = useRef<HTMLDivElement | null>(null);
  const inlineRefHandle = useRef<InlineReferenceHandle | null>(null);
  // Proximity state-machine refs (read by the global mousemove listener so it
  // never closes over stale state or re-subscribes).
  const expandedRef = useRef(false);
  const dismissedRef = useRef(false); // Esc suppresses re-expand until cursor leaves
  const dwellTimerRef = useRef<number | null>(null);
  const rectRef = useRef<DOMRect | null>(null);
  const cursorChatActiveRef = useRef(false);
  const rafRef = useRef<number | null>(null);
  const lastPointRef = useRef<{ x: number; y: number } | null>(null);

  const { screenToFlowPosition, getNodes } = useReactFlow();
  const { models, isLoading: isLoadingModels } = useAvailableModels();
  const { model, cycleModel, isSwitching, nextModel } = useModelCycle(models);
  const activeProvider = useModelSettingsStore((s) => s.activeProvider);

  const {
    impeccableSubMenuOpen,
    setImpeccableSubMenuOpen,
    demoteState,
    skillPickerItems,
    skillPickerFilterFn,
    handleSelectItem,
    handleImpeccableCommandCleared,
    closeDemoteMenu,
    resetImpeccablePicker,
  } = useImpeccableSkillPicker(skills);

  const skillsById = useMemo(() => {
    const map = new Map<string, PlaygroundSkill>();
    for (const skill of skills) map.set(skill.id, skill);
    return map;
  }, [skills]);

  const getInputEl = useCallback(() => {
    return (
      inlineRefContainerRef.current?.querySelector<HTMLDivElement>(
        '[data-slot="inline-reference-input"]',
      ) ?? null
    );
  }, []);

  // -------------------------------------------------------------------------
  // Derived selection / mode state
  // -------------------------------------------------------------------------

  const hasContent = useMemo(
    () =>
      segments.some(
        (s) => (s.type === 'text' && s.value.trim().length > 0) || s.type === 'reference',
      ),
    [segments],
  );

  const isValidTarget = useCallback(
    (n: SelectedNodeContext) =>
      (n.type === 'component' || n.type === 'iteration') && n.renderMode !== 'embed',
    [],
  );

  // The "auto" target is the FIRST selected node that is a valid target (a
  // React/HTML/JSX component or iteration — not an embed/image/text). This is
  // the status-quo behavior used while the draft is empty.
  const autoTarget = useMemo<SelectedNodeContext | null>(() => {
    const candidates = (selectedNodes ?? []).filter(isValidTarget);
    return candidates[0] ?? null;
  }, [selectedNodes, isValidTarget]);

  // The resolved edit/explore target. If a target is pinned, prefer the live
  // node from the current selection; otherwise fall back to the last-known
  // snapshot so the target chip survives a selection change. If nothing is
  // pinned, use the auto target.
  const editTarget = useMemo<SelectedNodeContext | null>(() => {
    if (pinnedTargetId) {
      const live = (selectedNodes ?? []).find((n) => n.nodeId === pinnedTargetId);
      if (live) return live;
      if (pinnedTargetSnapshot && pinnedTargetSnapshot.nodeId === pinnedTargetId) {
        return pinnedTargetSnapshot;
      }
    }
    return autoTarget;
  }, [pinnedTargetId, pinnedTargetSnapshot, selectedNodes, autoTarget]);

  // Reference chips = all selected valid nodes except the resolved target.
  const referenceNodes = useMemo(
    () => (selectedNodes ?? []).filter((n) => n.nodeId !== editTarget?.nodeId),
    [selectedNodes, editTarget],
  );

  // Pinning effect: watch the selection and decide whether a newly-selected node
  // should become the target or a reference.
  //  - Draft EMPTY: selecting a valid node auto-targets AND pins it (status-quo
  //    feel — the target follows the selection while nothing is typed).
  //  - Draft NON-EMPTY with a pin already set: keep the pin; the newly-selected
  //    node falls through to referenceNodes and does NOT steal the target.
  useEffect(() => {
    if (!hasContent) {
      // Draft empty: keep the pin in lock-step with the newest valid selection.
      if (autoTarget) {
        if (autoTarget.nodeId !== pinnedTargetId) setPinnedTargetId(autoTarget.nodeId);
        setPinnedTargetSnapshot(autoTarget);
      } else if (pinnedTargetId) {
        setPinnedTargetId(null);
        setPinnedTargetSnapshot(null);
      }
      return;
    }
    // Draft non-empty: if nothing is pinned yet but a valid node is selected,
    // adopt it as the pinned target (first typed char after a bare selection).
    if (!pinnedTargetId && autoTarget) {
      setPinnedTargetId(autoTarget.nodeId);
      setPinnedTargetSnapshot(autoTarget);
    } else if (pinnedTargetId) {
      // Keep the snapshot fresh while the pinned node is still selected.
      const live = (selectedNodes ?? []).find((n) => n.nodeId === pinnedTargetId);
      if (live) setPinnedTargetSnapshot(live);
    }
  }, [hasContent, autoTarget, pinnedTargetId, selectedNodes]);

  // Reconcile: if the pinned node no longer exists on the canvas, clear the pin
  // (and its snapshot) so a stale target chip can't linger.
  useEffect(() => {
    if (!pinnedTargetId) return;
    const stillOnCanvas = getNodes().some((n) => n.id === pinnedTargetId);
    if (!stillOnCanvas) {
      setPinnedTargetId(null);
      setPinnedTargetSnapshot(null);
    }
  }, [pinnedTargetId, selectedNodes, getNodes]);

  // Clear-pin helper used by the target chip's X and the first Escape press.
  const clearPin = useCallback(() => {
    setPinnedTargetId(null);
    setPinnedTargetSnapshot(null);
  }, []);

  const hasSelection =
    !!editTarget || (selectedElements?.length ?? 0) > 0 || (selectedNodes?.length ?? 0) > 0;

  // Visible-expanded state: proximity drives `expanded`; typing or a selection
  // also keeps the bar open. Render uses this so it never minimises mid-use.
  // In 'always-on' mode the composer is kept expanded/active at all times
  // (proximity reveal is bypassed — see DOCKED_CHAT_BAR_MODE).
  const alwaysOn = DOCKED_CHAT_BAR_MODE === 'always-on';
  const shouldExpand = alwaysOn || expanded || hasContent || hasSelection;

  // Edit/Explore only make sense against an editable target or an element
  // selection; a selection of only embed/image/text nodes runs as raw (with the
  // nodes attached as references), so the toggle is hidden in that case.
  const canEditOrExplore = !!editTarget || (selectedElements?.length ?? 0) > 0;
  const isFreeformMode = !hasSelection && ENABLE_FREEFORM_CHAT;
  // 'raw' is a dev-only explicit mode (a Raw pill next to Explore) that sends the
  // typed prompt verbatim plus the selected context to the model provider,
  // bypassing skill/explore templating. Ignore a stale raw selection when dev
  // mode is off so turning it off can't wedge the composer in raw.
  const devMode = useDevModeStore((s) => s.enabled);
  const safeChatMode: 'edit' | 'explore' | 'raw' =
    chatMode === 'raw' && !devMode ? 'explore' : chatMode;
  const effectiveChatMode: 'edit' | 'explore' | 'raw' =
    canEditOrExplore ? safeChatMode : (isFreeformMode ? 'raw' : 'explore');
  const showModeToggle = shouldExpand && canEditOrExplore;

  // ── Page target: choose "Whole page" vs a section (e.g. Discover) ──────────
  const isPageTarget = (editTarget?.componentId ?? '').startsWith('page:');
  // A SPAWNED VARIANT copy of a page (carries previewVariants) can be refined:
  // "This version" adjusts that specific design instead of starting fresh.
  const targetVariant = useMemo(() => {
    const entries = Object.entries(editTarget?.previewVariants ?? {}).filter(([, id]) => id);
    return entries.length > 0 ? { slot: entries[0][0], id: entries[0][1] } : null;
  }, [editTarget?.previewVariants]);
  const [pageScope, setPageScope] = useState<string>('page');
  // Labeled sections from /slots (never show raw slot ids to users), refreshed
  // whenever slots/variants change — e.g. right after point-and-pick creates one.
  const [sections, setSections] = useState<{ slot: string; label: string }[]>([]);
  const [selectedSection, setSelectedSection] = useState<string>('');
  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const res = await playgroundFetch('/playground/api/slots');
        const data = (await res.json().catch(() => null)) as {
          success?: boolean;
          slots?: { slot?: string; label?: string }[];
        } | null;
        if (cancelled || !data?.success || !Array.isArray(data.slots)) return;
        setSections(
          data.slots
            .filter((s): s is { slot: string; label?: string } => typeof s?.slot === 'string')
            .map((s) => ({ slot: s.slot, label: s.label ?? s.slot })),
        );
      } catch {
        /* endpoint unavailable — the selector just won't show */
      }
    };
    void load();
    const onChanged = () => void load();
    window.addEventListener(VARIANTS_CHANGED_EVENT, onChanged);
    return () => {
      cancelled = true;
      window.removeEventListener(VARIANTS_CHANGED_EVENT, onChanged);
    };
  }, []);
  useEffect(() => {
    if (!isPageTarget) setPageScope('page');
    // Selecting a variant copy defaults to refining THAT design; leaving one
    // clears the now-meaningless 'version' scope.
    else if (targetVariant) setPageScope('version');
    else setPageScope((prev) => (prev === 'version' ? 'page' : prev));
  }, [isPageTarget, targetVariant]);
  // The picker steers here when a picked part is already changeable.
  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent<SelectSectionPayload>).detail;
      if (!detail?.slot) return;
      setPageScope('section');
      setSelectedSection(detail.slot);
    };
    window.addEventListener(SELECT_SECTION_EVENT, handler);
    return () => window.removeEventListener(SELECT_SECTION_EVENT, handler);
  }, []);

  // Keep the section choice valid as the list changes.
  useEffect(() => {
    if (sections.length === 0) setSelectedSection('');
    else if (!sections.some((s) => s.slot === selectedSection)) {
      setSelectedSection(sections[0].slot);
    }
  }, [sections, selectedSection]);
  // Typing a section's name in the prompt preselects it (never a hard error).
  const typedText = useMemo(
    () =>
      segments
        .filter((seg): seg is Segment & { type: 'text' } => seg.type === 'text')
        .map((seg) => seg.value)
        .join(' ')
        .toLowerCase(),
    [segments],
  );
  useEffect(() => {
    if (pageScope !== 'section' || sections.length < 2 || !typedText) return;
    const match = sections.find(
      (s) => typedText.includes(s.label.toLowerCase()) || typedText.includes(s.slot.toLowerCase()),
    );
    if (match && match.slot !== selectedSection) setSelectedSection(match.slot);
  }, [typedText, pageScope, sections, selectedSection]);
  const showScopeSelect = isPageTarget && sections.length > 0;

  // ── Section-variant runs (async): POST enqueues on the server and returns a
  // runId immediately; we show a presence bubble, poll the run, and only place
  // nodes once generation AND validation succeeded. Survives long runs, queued
  // runs, and even a tab reload (see the reconciliation effect below).
  const runSectionVariantRef = useRef<
    | ((
        slot: string,
        promptText: string,
        sourceNodeId: string,
        baseVariantId?: string,
      ) => Promise<void>)
    | null
  >(null);

  const settleVariantRun = useCallback(
    (run: VariantRunInfo, componentId: string, sourceNodeId: string) => {
      window.dispatchEvent(new CustomEvent(VARIANTS_CHANGED_EVENT));
      if (run.status === 'done') {
        if (run.createdIds.length > 0) {
          window.dispatchEvent(
            new CustomEvent<SpawnVariantNodesPayload>(SPAWN_VARIANT_NODES_EVENT, {
              detail: { sourceNodeId, slot: run.slot, ids: run.createdIds },
            }),
          );
        }
        window.dispatchEvent(
          new CustomEvent<GenerationCompletePayload>(GENERATION_COMPLETE_EVENT, {
            detail: { componentId, parentNodeId: sourceNodeId, output: '', variantRun: true },
          }),
        );
        const failed = run.failedIds.length;
        const ready = run.createdIds.length;
        toast.success(
          failed === 0
            ? `${ready} new design${ready === 1 ? '' : 's'} ready — added next to your page.`
            : `${ready} of ${ready + failed} designs are ready. ` +
                `${failed === 1 ? 'One' : `${failed}`} didn't work and ${failed === 1 ? 'was' : 'were'} set aside.`,
          { duration: 8000 },
        );
        return;
      }
      // failed
      window.dispatchEvent(
        new CustomEvent<GenerationErrorPayload>(GENERATION_ERROR_EVENT, {
          detail: {
            componentId,
            parentNodeId: sourceNodeId,
            error: run.error ?? 'Generation failed',
            variantRun: true,
          },
        }),
      );
      toast.error(run.error ?? 'The designs could not be created.', {
        duration: 12000,
        action: {
          label: 'Try again',
          onClick: () => {
            void runSectionVariantRef.current?.(run.slot, run.prompt, sourceNodeId, run.baseVariantId);
          },
        },
      });
    },
    [],
  );

  const pollVariantRun = useCallback(
    (runId: string, componentId: string, sourceNodeId: string) => {
      let polls = 0;
      let lastCaption = '';
      const tick = async () => {
        // Server wall-clock caps a run at 18m — past 20m of polling something
        // is wrong; stop looping and clear the bubble.
        polls += 1;
        if (polls > 600) {
          window.dispatchEvent(
            new CustomEvent<GenerationErrorPayload>(GENERATION_ERROR_EVENT, {
              detail: {
                componentId,
                parentNodeId: sourceNodeId,
                error: 'Lost track of this run.',
                variantRun: true,
              },
            }),
          );
          return;
        }
        try {
          const res = await playgroundFetch(
            `/playground/api/variants?action=run&runId=${encodeURIComponent(runId)}`,
          );
          const data = (await res.json().catch(() => null)) as {
            success?: boolean;
            run?: VariantRunInfo;
          } | null;
          const run = data?.run;
          if (run && (run.status === 'done' || run.status === 'failed')) {
            settleVariantRun(run, componentId, sourceNodeId);
            return;
          }
          if (run) {
            const caption =
              run.status === 'validating'
                ? 'Making sure the designs work…'
                : run.status === 'retrying'
                  ? 'Fixing a few problems…'
                  : run.status === 'queued'
                    ? 'Waiting in line…'
                    : 'Designing…';
            if (caption !== lastCaption) {
              lastCaption = caption;
              window.dispatchEvent(
                new CustomEvent<GenerationAgentPreviewPayload>(GENERATION_AGENT_PREVIEW_EVENT, {
                  detail: { componentId, text: caption },
                }),
              );
            }
          }
        } catch {
          /* transient network blip — keep polling */
        }
        window.setTimeout(() => void tick(), 2000);
      };
      window.setTimeout(() => void tick(), 2000);
    },
    [settleVariantRun],
  );

  const runSectionVariant = useCallback(
    async (slot: string, promptText: string, sourceNodeId: string, baseVariantId?: string) => {
      const componentId = `variant:${slot}`;
      const count =
        parseRequestedCount(promptText) ??
        (baseVariantId ? DEFAULT_REFINE_COUNT : DEFAULT_GENERATE_COUNT);
      try {
        const res = await playgroundFetch('/playground/api/variants', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ slot, prompt: promptText, count, sourceNodeId, baseVariantId }),
        });
        const data = (await res.json().catch(() => null)) as {
          success?: boolean;
          runId?: string;
          queuePosition?: number;
          error?: string;
        } | null;
        if (!res.ok || !data?.success || !data.runId) {
          toast.error(data?.error ?? 'Could not start creating designs. Try again.');
          return;
        }
        // Presence bubble (header + canvas, anchored to the page node).
        window.dispatchEvent(
          new CustomEvent<GenerationStartPayload>(GENERATION_START_EVENT, {
            detail: {
              componentId,
              componentName: `${slot} designs`,
              parentNodeId: sourceNodeId,
              targetNodeId: sourceNodeId,
              iterationCount: count,
              variantRun: true,
            },
          }),
        );
        toast(
          (data.queuePosition ?? 0) > 0
            ? 'Added to the line — this starts when the current one finishes.'
            : 'Working on new designs — they’ll appear on the canvas when ready.',
          { duration: 5000 },
        );
        pollVariantRun(data.runId, componentId, sourceNodeId);
      } catch (e) {
        toast.error(e instanceof Error ? e.message : 'Could not start creating designs.');
      }
    },
    [pollVariantRun],
  );
  useEffect(() => {
    runSectionVariantRef.current = runSectionVariant;
  }, [runSectionVariant]);

  // Reload reconciliation: a run started before this tab (re)loaded may still
  // be going — or may have finished with nobody listening. Re-arm bubbles +
  // polling for live runs; offer to place nodes for recent finished runs whose
  // nodes never landed on the canvas.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await playgroundFetch('/playground/api/variants?action=runs');
        const data = (await res.json().catch(() => null)) as {
          success?: boolean;
          runs?: VariantRunInfo[];
        } | null;
        if (cancelled || !data?.success || !Array.isArray(data.runs)) return;
        const LIVE = new Set(['queued', 'generating', 'validating', 'retrying']);
        for (const run of data.runs) {
          const componentId = `variant:${run.slot}`;
          const sourceNodeId = run.sourceNodeId ?? '';
          if (LIVE.has(run.status)) {
            window.dispatchEvent(
              new CustomEvent<GenerationStartPayload>(GENERATION_START_EVENT, {
                detail: {
                  componentId,
                  componentName: `${run.slot} designs`,
                  parentNodeId: sourceNodeId,
                  targetNodeId: sourceNodeId || null,
                  iterationCount: run.count ?? DEFAULT_GENERATE_COUNT,
                  variantRun: true,
                },
              }),
            );
            pollVariantRun(run.runId, componentId, sourceNodeId);
            continue;
          }
          // Finished < 30 min ago with results that never made it onto the canvas.
          if (
            run.status === 'done' &&
            run.createdIds.length > 0 &&
            sourceNodeId &&
            Date.now() - (run.endedAt ?? 0) < 30 * 60 * 1000
          ) {
            const nodes = getNodes();
            if (!nodes.some((n) => n.id === sourceNodeId)) continue; // page node gone
            const missing = run.createdIds.filter(
              (id) => !nodes.some((n) => n.id === `${sourceNodeId}::var::${run.slot}::${id}`),
            );
            if (missing.length === 0) continue;
            toast(
              `${missing.length} finished design${missing.length === 1 ? ' is' : 's are'} not on your canvas yet.`,
              {
                duration: 15000,
                action: {
                  label: 'Add to canvas',
                  onClick: () =>
                    window.dispatchEvent(
                      new CustomEvent<SpawnVariantNodesPayload>(SPAWN_VARIANT_NODES_EVENT, {
                        detail: { sourceNodeId, slot: run.slot, ids: missing },
                      }),
                    ),
                },
              },
            );
          }
        }
      } catch {
        /* reconciliation is best-effort */
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const canReferenceOnlySubmit =
    !editTarget &&
    referenceNodes.length > 0 &&
    segments.some((s) => s.type === 'reference' && s.trigger === '/');
  const canSubmit =
    hasContent &&
    (editTarget != null ||
      canEditOrExplore ||
      (ENABLE_FREEFORM_CHAT && !editTarget && !canEditOrExplore) ||
      canReferenceOnlySubmit);
  const hasAnyPill =
    !!editTarget || (selectedElements?.length ?? 0) > 0 || referenceNodes.length > 0;
  const showPillsRow = shouldExpand && hasAnyPill;

  // -------------------------------------------------------------------------
  // Minimise (orange bubble) ⇄ expand (composer)
  //
  // Resting state is a small orange bubble. The bar expands when the cursor
  // comes near it, or while it's "held" open (focused / has text / has a canvas
  // selection), and minimises again once the cursor leaves and none of those
  // hold.
  // -------------------------------------------------------------------------

  const clearDwell = useCallback(() => {
    if (dwellTimerRef.current != null) {
      clearTimeout(dwellTimerRef.current);
      dwellTimerRef.current = null;
    }
  }, []);

  const openAndFocus = useCallback(() => {
    dismissedRef.current = false;
    clearDwell();
    setExpanded(true);
    requestAnimationFrame(() => getInputEl()?.focus());
  }, [clearDwell, getInputEl]);

  // Mirror `expanded` into a ref for the closure-captured mousemove listener.
  useEffect(() => {
    expandedRef.current = expanded;
  }, [expanded]);

  // Defer to the cursor-following chat: hide the dock (display:none, so the
  // draft survives) while CursorChat is up — they do the same thing.
  useEffect(() => {
    const handler = (e: Event) => {
      const active = !!(e as CustomEvent<CursorChatActivePayload>).detail?.active;
      cursorChatActiveRef.current = active;
      setCursorChatActive(active);
      if (active) {
        clearDwell();
        setExpanded(false);
      }
    };
    window.addEventListener(CURSOR_CHAT_ACTIVE_EVENT, handler);
    return () => window.removeEventListener(CURSOR_CHAT_ACTIVE_EVENT, handler);
  }, [clearDwell]);

  // Cache the bar's rect so the hot mousemove path doesn't force a layout read
  // every move. It only changes when the bar resizes (expand/collapse), hides,
  // or the window resizes.
  useEffect(() => {
    const update = () => {
      rectRef.current = rootRef.current?.getBoundingClientRect() ?? null;
    };
    update();
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, [shouldExpand, cursorChatActive]);

  // Proximity (mouse only — desktop). rAF-coalesced; reads the cached rect.
  // Expanding requires a brief dwell so brushing past the bottom doesn't pop it
  // open; collapsing past FAR is immediate. After an explicit Esc dismiss it
  // stays minimised until the cursor leaves the halo, then re-arms. Text /
  // selection keep it open independently via `shouldExpand`.
  useEffect(() => {
    // Always-on mode keeps the bar expanded via `shouldExpand`; the proximity
    // reveal machinery is unnecessary, so don't attach the global mousemove
    // listener at all.
    if (alwaysOn) return;
    const process = () => {
      rafRef.current = null;
      const pt = lastPointRef.current;
      const rect = rectRef.current;
      if (!pt || !rect || cursorChatActiveRef.current) {
        clearDwell();
        return;
      }
      const dx = Math.max(rect.left - pt.x, 0, pt.x - rect.right);
      const dy = Math.max(rect.top - pt.y, 0, pt.y - rect.bottom);
      const dist = Math.hypot(dx, dy);

      if (rootRef.current?.contains(document.activeElement)) {
        dismissedRef.current = false;
        clearDwell();
        setExpanded(true);
        return;
      }

      if (expandedRef.current) {
        if (dist > FAR_PX) {
          clearDwell();
          setExpanded(false);
        }
        return;
      }

      // Minimised.
      if (dismissedRef.current) {
        if (dist > FAR_PX) dismissedRef.current = false;
        clearDwell();
        return;
      }
      if (dist <= NEAR_PX) {
        if (dwellTimerRef.current == null) {
          dwellTimerRef.current = window.setTimeout(() => {
            dwellTimerRef.current = null;
            if (!dismissedRef.current && !cursorChatActiveRef.current) setExpanded(true);
          }, 150);
        }
      } else {
        clearDwell();
      }
    };
    const onMove = (e: MouseEvent) => {
      lastPointRef.current = { x: e.clientX, y: e.clientY };
      if (rafRef.current == null) rafRef.current = requestAnimationFrame(process);
    };
    window.addEventListener('mousemove', onMove);
    return () => {
      window.removeEventListener('mousemove', onMove);
      if (rafRef.current != null) cancelAnimationFrame(rafRef.current);
      clearDwell();
    };
  }, [clearDwell, alwaysOn]);

  const pickerOpen = useCallback(
    () =>
      !!document.querySelector('[data-slot="inline-reference-content"]') ||
      !!document.querySelector('[data-slot="impeccable-demote-menu"]'),
    [],
  );

  // -------------------------------------------------------------------------
  // Payload
  // -------------------------------------------------------------------------

  const computeCanvasPosition = useCallback(() => {
    try {
      return screenToFlowPosition({ x: window.innerWidth / 2, y: window.innerHeight / 2 });
    } catch {
      return { x: 0, y: 0 };
    }
  }, [screenToFlowPosition]);

  const extractPayload = useCallback(
    () => extractChatPayload(segments, skillsById),
    [segments, skillsById],
  );

  const handleSubmit = useCallback(async () => {
    const { text, skillPrompts, skillIds } = extractPayload();
    if (!text && skillPrompts.length === 0) return;

    // Page node + "A section" chosen → restyle only the selected section inside
    // the real route, and drop variant nodes on the canvas — instead of
    // reimplementing the page. The dropdown owns the choice (typing a section's
    // name preselects it), so there is no "name the section" dead end.
    // Variant copy + "This version" → refine that design (new files, base kept).
    if (isPageTarget && pageScope === 'version' && targetVariant && editTarget?.nodeId) {
      setSegments([]);
      const inputEl = getInputEl();
      if (inputEl) {
        inputEl.textContent = '';
        inputEl.blur();
      }
      void runSectionVariant(targetVariant.slot, text, editTarget.nodeId, targetVariant.id);
      return;
    }

    if (isPageTarget && pageScope === 'section' && editTarget?.nodeId) {
      const slot = sections.some((s) => s.slot === selectedSection)
        ? selectedSection
        : (sections[0]?.slot ?? null);
      if (!slot) {
        toast.error(
          'No changeable sections yet — select the page node and use “✛ New section” to pick one.',
        );
        return;
      }
      setSegments([]);
      const inputEl = getInputEl();
      if (inputEl) {
        inputEl.textContent = '';
        inputEl.blur();
      }
      void runSectionVariant(slot, text, editTarget.nodeId);
      return;
    }

    if (
      !editTarget &&
      !ENABLE_FREEFORM_CHAT &&
      !canSubmitReferenceOnlyChat({
        hasEditTarget: false,
        referenceNodeCount: referenceNodes.length,
        skillPromptCount: skillPrompts.length,
        text,
      })
    ) {
      return;
    }

    // With a selection, honour an explicit Raw pick (dev-only); otherwise the
    // chosen edit/explore mode. With no selection, freeform runs raw.
    const rawAllowed = useDevModeStore.getState().enabled;
    const mode: 'edit' | 'explore' | 'raw' = canEditOrExplore
      ? chatMode === 'raw' && !rawAllowed
        ? 'explore'
        : chatMode
      : 'raw';

    // Adoption metric (dev-only, content-free) — schema in lib/telemetry/schema.
    captureClient('docked_chat_submit', {
      provider: useModelSettingsStore.getState().activeProvider,
      model: safeModel(model),
      mode,
      has_target: !!editTarget,
      iteration_count: mode === 'explore' ? iterationCount : 1,
      skills: safeSkills(skillIds),
    });

    const payload: CursorChatSubmitPayload = {
      text,
      skillPrompts,
      skillIds,
      model,
      provider: useModelSettingsStore.getState().activeProvider,
      targetNodeId: editTarget?.nodeId ?? null,
      targetComponentId: editTarget?.componentId ?? null,
      targetComponentName: editTarget?.componentName ?? null,
      targetType: editTarget?.type ?? null,
      sourceFilename: editTarget?.sourceFilename,
      iterationCount: mode === 'explore' ? iterationCount : 1,
      canvasPosition: computeCanvasPosition(),
      editMode: mode === 'edit',
      chatMode: mode,
      renderMode: editTarget?.renderMode,
      htmlPageSlug: editTarget?.htmlPageSlug,
      htmlIterationFolder: editTarget?.htmlIterationFolder,
      jsxFile: editTarget?.jsxFile,
      embedUrl: editTarget?.embedUrl,
      elementSelections:
        selectedElements && selectedElements.length > 0
          ? selectedElements.map((sel) => ({
              tagName: sel.context.tagName,
              displayName: sel.context.displayName,
              textContent: sel.context.textContent,
              cssSelector: sel.context.cssSelector,
              htmlSource: sel.context.htmlSource,
              ancestorComponents: sel.context.ancestorComponents,
              nodeId: sel.nodeId,
              componentName: sel.componentName,
            }))
          : undefined,
      referenceNodes:
        referenceNodes.length > 0
          ? referenceNodes.map((node) => ({
              nodeId: node.nodeId,
              componentId: node.componentId,
              componentName: node.componentName,
              type: node.type,
              sourceFilename: node.sourceFilename,
              ...(node.renderMode === 'embed' && node.embedUrl ? { embedUrl: node.embedUrl } : {}),
              ...(node.type === 'image'
                ? { imagePath: node.imagePath, imageUrl: node.imageUrl }
                : {}),
            }))
          : undefined,
    };

    // Clear input + blur; the proximity/held state governs whether the bar
    // minimises back to the bubble.
    setSegments([]);
    const el = getInputEl();
    if (el) {
      el.textContent = '';
      el.blur();
    }
    onClearElements?.();
    onClearNodes?.();
    clearPin();
    resetImpeccablePicker();

    await onSubmit(payload);
  }, [
    extractPayload,
    canEditOrExplore,
    chatMode,
    model,
    editTarget,
    referenceNodes,
    selectedElements,
    iterationCount,
    computeCanvasPosition,
    getInputEl,
    onClearElements,
    onClearNodes,
    clearPin,
    resetImpeccablePicker,
    onSubmit,
    isPageTarget,
    pageScope,
    sections,
    selectedSection,
    targetVariant,
    runSectionVariant,
    setSegments,
  ]);

  // -------------------------------------------------------------------------
  // Keyboard (scoped to the input subtree — capture phase, defers to the picker)
  // -------------------------------------------------------------------------

  const handleKeyDownCapture = useCallback(
    (e: React.KeyboardEvent) => {
      // Esc: first press unpins the target (if pinned); a subsequent press
      // clears + minimises. Suppress proximity re-expand until the cursor leaves
      // the halo so it doesn't immediately re-pop while still hovering.
      if (e.key === 'Escape') {
        if (pickerOpen()) return;
        e.preventDefault();
        e.stopPropagation();
        if (pinnedTargetId) {
          clearPin();
          return;
        }
        setSegments([]);
        const el = getInputEl();
        if (el) {
          el.textContent = '';
          el.blur();
        }
        clearDwell();
        dismissedRef.current = true;
        setExpanded(false);
        return;
      }

      // Cycle model (default Shift+Tab). Defer to the picker (Tab accepts an item).
      if (matchesAction(e.nativeEvent, 'cursor-chat.cycle-model')) {
        if (pickerOpen()) return;
        e.preventDefault();
        cycleModel();
        return;
      }

      // Toggle Edit/Explore (default Cmd+E).
      if (matchesAction(e.nativeEvent, 'cursor-chat.toggle-edit-mode')) {
        e.preventDefault();
        setChatMode((prev) => (prev === 'edit' ? 'explore' : 'edit'));
        return;
      }

      // Enter: submit (unless the picker is open — then Enter accepts an item).
      if (e.key === 'Enter' && !e.shiftKey) {
        if (pickerOpen()) return;
        e.preventDefault();
        handleSubmit();
        return;
      }
    },
    [pickerOpen, getInputEl, cycleModel, handleSubmit, clearDwell, pinnedTargetId, clearPin],
  );

  // -------------------------------------------------------------------------
  // Model labels / icons
  // -------------------------------------------------------------------------

  const shortModelName = useMemo(() => {
    if (isLoadingModels) return 'AI';
    const found = models.find((m) => m.value === model);
    const label = found?.label || model;
    const cleaned = label
      .replace(/^Claude\s+\d+(\.\d+)?\s*/i, '')
      .replace(/^GPT-?\s*/i, '')
      .replace(/^Gemini\s+\d*\s*/i, '')
      .replace(/\(.*?\)/g, '')
      .trim();
    return cleaned || label;
  }, [models, model, isLoadingModels]);

  const currentConfig = getModelIconConfig(model, activeProvider);
  const nextConfig = nextModel ? getModelIconConfig(nextModel, activeProvider) : currentConfig;

  const placeholder =
    isFreeformMode
      ? 'Ask anything, or / for skills…'
      : !hasSelection
        ? 'Select a frame to edit or explore'
        : !editTarget && referenceNodes.length > 0
          ? 'Type / for skills…'
          : effectiveChatMode === 'edit'
            ? 'Describe edits…'
            : editTarget
              ? 'Describe variations… (try "depth: shell")'
              : `Explore, using ${shortModelName}`;

  // -------------------------------------------------------------------------
  // Render
  // -------------------------------------------------------------------------

  const bubbleFaces = (
    <>
      <span
        className="bubble-face bubble-face--current"
        style={{ backgroundColor: currentConfig.bg, backgroundImage: `url(${currentConfig.src})` }}
      />
      <span
        className="bubble-face bubble-face--next"
        style={{ backgroundColor: nextConfig.bg, backgroundImage: `url(${nextConfig.src})` }}
      />
    </>
  );

  return (
    <div
      ref={rootRef}
      data-docked-chat
      role="region"
      aria-label="AI chat"
      className={`fixed bottom-6 left-1/2 z-[9998] flex -translate-x-1/2 flex-col items-center ${cursorChatActive ? 'hidden' : ''}`}
      style={{ pointerEvents: 'none' }}
    >
      {!shouldExpand ? (
        <button
          type="button"
          aria-label="Open chat"
          onClick={openAndFocus}
          className="docked-chat-minimized pointer-events-auto"
        />
      ) : (
      <div
        className="docked-chat-expand-anim relative text-sm duration-150 animate-in fade-in-0 zoom-in-95"
        style={{ width: 'min(520px, calc(100vw - 32px))', pointerEvents: 'auto' }}
      >
        {/* Floating model bubble — top-left */}
        {shouldExpand && (
          <div
            className="absolute left-1.5 flex items-center gap-1.5"
            style={{ bottom: 'calc(100% + 10px)' }}
          >
            <button
              type="button"
              aria-hidden
              tabIndex={-1}
              onMouseDown={(e) => e.preventDefault()}
              onClick={cycleModel}
              className={`cursor-bubble inline-block border-0 bg-transparent p-0 ${isSwitching ? 'is-switching' : ''}`}
              style={{ width: 16, height: 16 }}
            >
              {bubbleFaces}
            </button>
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={cycleModel}
              aria-label="Switch model"
              title={`Switch model (${formatKeyCombo(getCombo('cursor-chat.cycle-model'))})`}
              className="select-none whitespace-nowrap text-[11px] font-medium text-stone-400 transition-colors hover:text-stone-600"
            >
              {shortModelName}
            </button>
          </div>
        )}

        {/* Floating cluster — top-right, only with a selection. The page-scope
            selector (Whole page vs a section) sits ALONGSIDE Edit/Explore/Raw. */}
        {showModeToggle && (
          <div
            className="absolute right-1.5 inline-flex items-center gap-1.5"
            style={{ bottom: 'calc(100% + 10px)' }}
          >
            {/* Page target: choose Whole page vs a specific section, by name. */}
            {showScopeSelect && (
              <label
                className="inline-flex items-center gap-1.5 rounded-full border border-stone-200/70 bg-white/95 px-2 py-1 text-[11px] text-stone-600 shadow-[0_6px_20px_-8px_rgba(0,0,0,0.25)] backdrop-blur nodrag"
                title="Redesign the whole page, or change just one section of it"
              >
                <span className="text-stone-400">Change</span>
                <select
                  value={pageScope}
                  onMouseDown={(e) => e.stopPropagation()}
                  onChange={(e) => setPageScope(e.target.value)}
                  className="h-6 rounded-full border border-stone-200 bg-white px-1.5 text-[11px] font-medium text-stone-700"
                >
                  {targetVariant && <option value="version">This version</option>}
                  <option value="page">Whole page</option>
                  <option value="section">A section</option>
                </select>
                {pageScope === 'section' && (
                  <select
                    value={selectedSection}
                    onMouseDown={(e) => e.stopPropagation()}
                    onChange={(e) => {
                      if (e.target.value === '__pick_new__') {
                        // Hand off to the page node's picker; keep the current choice.
                        if (editTarget?.nodeId) {
                          window.dispatchEvent(
                            new CustomEvent<PickSlotRequestPayload>(PICK_SLOT_REQUEST_EVENT, {
                              detail: { nodeId: editTarget.nodeId },
                            }),
                          );
                        }
                        return;
                      }
                      setSelectedSection(e.target.value);
                    }}
                    className="h-6 max-w-40 rounded-full border border-stone-200 bg-white px-1.5 text-[11px] font-medium text-stone-700"
                    aria-label="Which section to change"
                  >
                    {sections.map((s) => (
                      <option key={s.slot} value={s.slot}>
                        {s.label}
                      </option>
                    ))}
                    <option value="__pick_new__">✛ Make another part changeable…</option>
                  </select>
                )}
              </label>
            )}

            {/* Edit / Explore (+ Raw) mode toggle */}
            <div className="inline-flex items-center gap-0.5 rounded-full border border-stone-200/70 bg-white/95 px-0.5 py-0.5 shadow-[0_6px_20px_-8px_rgba(0,0,0,0.25)] backdrop-blur">
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => setChatMode('edit')}
                className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors ${
                  effectiveChatMode === 'edit'
                    ? 'bg-stone-100 text-stone-900'
                    : 'text-stone-500 hover:text-stone-800'
                }`}
                aria-pressed={effectiveChatMode === 'edit'}
                title={`Edit design (${formatKeyCombo(getCombo('cursor-chat.toggle-edit-mode'))})`}
              >
                <EditIcon className="flex-shrink-0" />
                <span>Edit</span>
              </button>
              <div
                className={`inline-flex items-center gap-1 rounded-full transition-colors ${
                  effectiveChatMode === 'explore' ? 'bg-stone-100 pr-1' : ''
                }`}
              >
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => setChatMode('explore')}
                  className={`inline-flex items-center gap-1 rounded-full pl-2.5 text-[11px] font-medium transition-colors ${
                    effectiveChatMode === 'explore' ? 'py-1 pr-0 text-stone-900' : 'py-1 pr-2.5 text-stone-500 hover:text-stone-800'
                  }`}
                  aria-pressed={effectiveChatMode === 'explore'}
                  title={`Explore (${formatKeyCombo(getCombo('cursor-chat.toggle-edit-mode'))})`}
                >
                  <ExploreIcon className="flex-shrink-0" />
                  <span>Explore</span>
                </button>
                {effectiveChatMode === 'explore' && (
                  <IterationCountDragger count={iterationCount} onChange={setIterationCount} />
                )}
              </div>
              {/* Raw (dev-only): send the typed prompt verbatim + the selected
                  context straight to the model provider, skipping skill/explore
                  templating. Handy for probing the agent with exact instructions. */}
              {devMode && (
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => setChatMode('raw')}
                  className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 font-mono text-[11px] font-medium transition-colors ${
                    effectiveChatMode === 'raw'
                      ? 'bg-stone-900 text-white'
                      : 'text-stone-500 hover:text-stone-800'
                  }`}
                  aria-pressed={effectiveChatMode === 'raw'}
                  title="Raw (dev): send the prompt verbatim + selected context to the model provider — no skill or explore templating."
                >
                  Raw
                </button>
              )}
            </div>
          </div>
        )}

        {/* The pill */}
        <div
          className="docked-chat-pill"
          style={{ borderRadius: showPillsRow ? 22 : 9999 }}
        >

          <div
            className="docked-chat-pill__surface flex flex-col"
            onMouseDown={(e) => {
              // Clicking empty pill chrome focuses the input; let buttons and the
              // input itself handle their own clicks.
              const target = e.target as HTMLElement;
              if (target.closest('button') || target.closest('[data-slot="inline-reference-input"]')) {
                return;
              }
              e.preventDefault();
              openAndFocus();
            }}
          >
            {/* Selection pills row */}
            {showPillsRow && (
              <div className="flex flex-wrap items-center gap-1 px-3.5 pt-2.5">
                {/* Target chip (only when no element selection) */}
                {editTarget && (!selectedElements || selectedElements.length === 0) && (
                  <div
                    className="group flex select-none items-center gap-1 px-2.5 py-1.5"
                    style={{
                      background: 'rgb(250, 250, 249)',
                      border: '1px solid rgb(147, 197, 253)',
                      borderRadius: '50px',
                      color: 'rgb(59, 130, 246)',
                      fontSize: '10px',
                      fontWeight: 500,
                    }}
                  >
                    <PillLeadingRemoveSlot
                      slotClassName="h-2.5 w-2.5"
                      icon={<FrameIcon />}
                      onRemove={() => {
                        // Clearing the target chip drops the pin AND deselects
                        // the node so it doesn't linger as a reference / re-pin.
                        clearPin();
                        onRemoveNode?.(editTarget.nodeId);
                      }}
                    />
                    <span>{editTarget.componentName}</span>
                  </div>
                )}

                {/* Element chips */}
                {selectedElements &&
                  selectedElements.length > 0 &&
                  selectedElements.map((sel, i) => (
                    <div
                      key={i}
                      className="group flex select-none items-center gap-1 px-2.5 py-1.5"
                      style={{
                        background: 'rgb(239, 246, 255)',
                        border: '1px solid rgb(147, 197, 253)',
                        borderRadius: '50px',
                        color: 'rgb(59, 130, 246)',
                        fontSize: '10px',
                        fontWeight: 500,
                      }}
                    >
                      <PillLeadingRemoveSlot
                        slotClassName="h-2.5 w-2.5"
                        icon={<BracketIcon />}
                        onRemove={onRemoveElement ? () => onRemoveElement(i) : undefined}
                      />
                      <span>
                        &lt;{sel.context.tagName}&gt; {sel.componentName}
                      </span>
                    </div>
                  ))}

                {/* Node reference chips */}
                {referenceNodes.map((node) => (
                  <div
                    key={node.nodeId}
                    className="group flex select-none items-center gap-1 px-2.5 py-1.5"
                    style={
                      node.type === 'image'
                        ? {
                            background: 'rgb(245, 243, 255)',
                            border: '1px solid rgb(167, 139, 250)',
                            borderRadius: '50px',
                            color: 'rgb(109, 40, 217)',
                            fontSize: '10px',
                            fontWeight: 500,
                          }
                        : {
                            background: 'rgb(236, 253, 245)',
                            border: '1px solid rgb(110, 231, 183)',
                            borderRadius: '50px',
                            color: 'rgb(5, 150, 105)',
                            fontSize: '10px',
                            fontWeight: 500,
                          }
                    }
                  >
                    <PillLeadingRemoveSlot
                      slotClassName="h-2.5 w-2.5"
                      icon={node.type === 'image' ? <ImageRefIcon /> : <NodeRefIcon />}
                      onRemove={onRemoveNode ? () => onRemoveNode(node.nodeId) : undefined}
                    />
                    {isValidTarget(node) ? (
                      <button
                        type="button"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => setPinnedTargetId(node.nodeId)}
                        title="Make target"
                        className="cursor-pointer bg-transparent p-0 text-inherit"
                      >
                        {node.componentName}
                      </button>
                    ) : (
                      <span>{node.componentName}</span>
                    )}
                  </div>
                ))}
              </div>
            )}

            {/* Input row */}
            <div
              ref={inlineRefContainerRef}
              className="flex items-center gap-2 px-3.5 py-2.5"
              onKeyDownCapture={handleKeyDownCapture}
            >
              <InlineReference
                ref={inlineRefHandle}
                value={segments}
                onValueChange={setSegments}
                onSelectItem={handleSelectItem}
                onImpeccableCommandCleared={(pillEl) => {
                  handleImpeccableCommandCleared(pillEl, inlineRefContainerRef.current);
                }}
                onSkillPillPendingDelete={() => closeDemoteMenu()}
                className="w-full cursor-chat-inline-input"
              >
                <InlineReferenceInput
                  placeholder={placeholder}
                  aria-label="Chat prompt"
                  className="w-full rounded-none border-none px-0 py-1 text-left leading-[1.4] shadow-none outline-none ring-0 focus-visible:border-none focus-visible:ring-0"
                  style={{
                    background: 'transparent',
                    border: 'none',
                    boxShadow: 'none',
                    color: 'rgb(41, 37, 36)',
                    caretColor: 'rgb(87, 83, 78)',
                  }}
                />
                <InlineReferenceContent
                  trigger="/"
                  items={skillPickerItems}
                  filterFn={skillPickerFilterFn}
                  placement="top"
                  className="rounded-xl border border-stone-200 shadow-lg"
                >
                  <ImpeccableSkillPicker
                    impeccableSubMenuOpen={impeccableSubMenuOpen}
                    onBackFromSubMenu={() => setImpeccableSubMenuOpen(false)}
                    showAddSkillButton={false}
                  />
                </InlineReferenceContent>

                {demoteState && (
                  <ImpeccableDemoteMenu
                    demoteState={demoteState}
                    onSelect={(command) => {
                      inlineRefHandle.current?.updateImpeccablePill(demoteState.pillEl, command);
                      closeDemoteMenu();
                    }}
                    onClose={closeDemoteMenu}
                  />
                )}
              </InlineReference>

              {/* Send button */}
              <button
                type="button"
                disabled={!canSubmit}
                onMouseDown={(e) => e.preventDefault()}
                onClick={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  handleSubmit();
                }}
                className="flex flex-shrink-0 items-center justify-center transition-colors hover:bg-stone-700 disabled:cursor-default disabled:hover:bg-[rgb(41,37,36)]"
                style={{
                  width: 28,
                  height: 28,
                  borderRadius: '50%',
                  background: 'rgb(41, 37, 36)',
                  color: 'white',
                  opacity: canSubmit ? 1 : 0.4,
                }}
                aria-label="Send"
              >
                <SendArrowIcon />
              </button>
            </div>
          </div>
        </div>
      </div>
      )}
    </div>
  );
}
