import { useState, useCallback } from 'react';
import { useOnSelectionChange, useReactFlow } from '@xyflow/react';
import { flatRegistry } from '../registry';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface SelectedNodeContext {
  nodeId: string;
  componentId: string;
  componentName: string;
  type: 'component' | 'iteration' | 'image' | 'text';
  sourceFilename?: string;
  renderMode?: 'react' | 'html' | 'jsx' | 'embed';
  htmlPageSlug?: string;
  htmlIterationFolder?: string;
  jsxFile?: string;
  embedUrl?: string;
  imagePath?: string;
  imageUrl?: string;
  /** Page nodes: the host route being previewed (e.g. '/new'). */
  pageUrl?: string;
  /** Page nodes that are SPAWNED VARIANT copies: { slot: variantId }. Lets the
   * chat bar offer "This version" (refine) — without this, a variant clone is
   * indistinguishable from its base page (same componentId). */
  previewVariants?: Record<string, string>;
}

export interface UseNodeSelectionReturn {
  selectedNodes: SelectedNodeContext[];
  clearNodeSelection: () => void;
  removeNode: (nodeId: string) => void;
}

// ---------------------------------------------------------------------------
// Hook
// ---------------------------------------------------------------------------

export function useNodeSelection(): UseNodeSelectionReturn {
  const [selectedNodes, setSelectedNodes] = useState<SelectedNodeContext[]>([]);
  const { setNodes } = useReactFlow();

  useOnSelectionChange({
    onChange: useCallback(({ nodes }) => {
      const mapped: SelectedNodeContext[] = [];

      for (const node of nodes) {
        if (node.type !== 'component' && node.type !== 'iteration' && node.type !== 'image' && node.type !== 'text') continue;

        const data = node.data as Record<string, unknown>;

        if (node.type === 'component') {
          const compId = (data.componentId as string) || '';
          const isJsx = data.renderMode === 'jsx';
          const isHtml = data.renderMode === 'html';
          const isEmbed = data.renderMode === 'embed';
          const embedUrl = (data.embedUrl as string) || undefined;
          mapped.push({
            nodeId: node.id,
            componentId: compId,
            componentName: isEmbed
              ? embedUrl || compId
              : isJsx
                ? ((data.jsxFile as string)?.replace('.tsx', '') || compId)
                : isHtml
                  ? ((data.htmlFolder as string) || compId)
                  : flatRegistry[compId]?.label || compId,
            type: 'component',
            renderMode: isEmbed ? 'embed' : isJsx ? 'jsx' : isHtml ? 'html' : 'react',
            htmlPageSlug: isHtml ? (data.htmlFolder as string) : undefined,
            jsxFile: isJsx ? (data.jsxFile as string) : undefined,
            embedUrl: isEmbed ? embedUrl : undefined,
            pageUrl: (data.pageUrl as string) || undefined,
            previewVariants:
              (data.previewVariants as Record<string, string> | undefined) || undefined,
          });
        } else if (node.type === 'image') {
          mapped.push({
            nodeId: node.id,
            componentId: '',
            componentName: (data.originalName as string) || 'Image',
            type: 'image',
            imagePath: (data.imagePath as string) || undefined,
            imageUrl: (data.imageUrl as string) || undefined,
          });
        } else if (node.type === 'text') {
          mapped.push({
            nodeId: node.id,
            componentId: '',
            componentName: 'Text Note',
            type: 'text',
          });
        } else {
          const isJsx = data.renderMode === 'jsx';
          const isHtml = data.renderMode === 'html';
          mapped.push({
            nodeId: node.id,
            componentId: isJsx
              ? `jsx:${data.componentName as string}`
              : isHtml
                ? `html:${data.htmlFolder as string}`
                : (data.componentName as string)
                    ?.replace(/([A-Z])/g, '-$1')
                    .toLowerCase()
                    .replace(/^-/, '') || '',
            componentName: (data.componentName as string) || '',
            type: 'iteration',
            sourceFilename: (data.filename as string) || undefined,
            renderMode: isJsx ? 'jsx' : isHtml ? 'html' : 'react',
            htmlPageSlug: isHtml ? (data.htmlFolder as string) : undefined,
            htmlIterationFolder: isHtml ? (data.htmlIterationFolder as string) : undefined,
            jsxFile: isJsx ? (data.jsxFile as string) : undefined,
          });
        }
      }

      setSelectedNodes(mapped);
    }, []),
  });

  const clearNodeSelection = useCallback(() => {
    setSelectedNodes([]);
    // Write through to React Flow so the deselected nodes don't resurrect on the
    // next selection change (the local mirror is not the source of truth).
    setNodes((nds) => nds.map((n) => (n.selected ? { ...n, selected: false } : n)));
  }, [setNodes]);

  const removeNode = useCallback((nodeId: string) => {
    setSelectedNodes((prev) => prev.filter((n) => n.nodeId !== nodeId));
    // Also clear React Flow's own `selected` flag for this node, otherwise it
    // stays selected:true and re-appears on the next onSelectionChange.
    setNodes((nds) => nds.map((n) => (n.id === nodeId ? { ...n, selected: false } : n)));
  }, [setNodes]);

  return {
    selectedNodes,
    clearNodeSelection,
    removeNode,
  };
}
