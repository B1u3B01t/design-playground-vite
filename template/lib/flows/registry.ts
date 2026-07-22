import type { FlowDescriptor } from './types';

/**
 * Flow descriptors are host artifacts: any `data/flows/*.ts` module that
 * exports `FlowDescriptor`s (any export name) is picked up automatically —
 * adding a flow file needs no registration step, and a fresh install simply
 * has none. A flow's Decompose chip is offered on its `anchorComponentIds`
 * when declared, else on every stage's componentId.
 */
const flowModules = import.meta.glob('../../data/flows/*.ts', { eager: true }) as Record<
  string,
  Record<string, unknown>
>;

function isFlowDescriptor(value: unknown): value is FlowDescriptor {
  return (
    !!value &&
    typeof value === 'object' &&
    typeof (value as FlowDescriptor).id === 'string' &&
    Array.isArray((value as FlowDescriptor).stages)
  );
}

function collectFlows(): FlowDescriptor[] {
  const flows: FlowDescriptor[] = [];
  const seen = new Set<string>();
  for (const mod of Object.values(flowModules)) {
    for (const value of Object.values(mod)) {
      if (isFlowDescriptor(value) && !seen.has(value.id)) {
        seen.add(value.id);
        flows.push(value);
      }
    }
  }
  return flows;
}

/**
 * Map of flow descriptors keyed by component registry id. Used by
 * ComponentNode/IterationNode to decide whether the Decompose chip should be
 * shown for a given component.
 */
export const flowsByComponentId: Record<string, FlowDescriptor> = (() => {
  const out: Record<string, FlowDescriptor> = {};
  for (const flow of collectFlows()) {
    const anchors = flow.anchorComponentIds?.length
      ? flow.anchorComponentIds
      : flow.stages.map((stage) => stage.componentId);
    for (const componentId of anchors) {
      if (componentId && !(componentId in out)) out[componentId] = flow;
    }
  }
  return out;
})();

export function findFlowDescriptorForComponent(
  componentId: string,
): FlowDescriptor | null {
  return flowsByComponentId[componentId] ?? null;
}

export function findFlowDescriptorById(
  descriptorId: string,
): FlowDescriptor | null {
  return (
    Object.values(flowsByComponentId).find((d) => d.id === descriptorId) ??
    null
  );
}
