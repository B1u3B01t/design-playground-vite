'use client';

import { useEffect } from 'react';
import type { Dispatch, RefObject, SetStateAction } from 'react';
import type { Node, useReactFlow } from '@xyflow/react';
import { toast } from 'sonner';
import { playgroundFetch } from '../lib/playground-fetch';
import { wrapHtmlFragment, parsePastedHttpUrl } from '../lib/html-utils';
import { looksLikeJsx, wrapJsxComponent } from '../lib/jsx-utils';
import {
  DEFAULT_COMPONENT_NODE_WIDTH,
  DEFAULT_COMPONENT_NODE_HEIGHT,
  JSX_ID_PREFIX,
  JSX_COMPONENT_ADDED_EVENT,
} from '../lib/constants';

// ---------------------------------------------------------------------------
// useCanvasClipboard
// ---------------------------------------------------------------------------
// The clipboard paste handler extracted from PlaygroundCanvas as a pure move.
// It listens for `paste` on the React Flow wrapper and creates image / JSX /
// URL-embed / HTML nodes from the clipboard payload. Behavior, ordering, and
// the dependency array are preserved exactly.
// ---------------------------------------------------------------------------

type ScreenToFlowPosition = ReturnType<typeof useReactFlow>['screenToFlowPosition'];

export interface UseCanvasClipboardArgs {
  reactFlowWrapper: RefObject<HTMLDivElement | null>;
  screenToFlowPosition: ScreenToFlowPosition;
  getNodeId: () => string;
  setNodes: Dispatch<SetStateAction<Node[]>>;
}

export function useCanvasClipboard({
  reactFlowWrapper,
  screenToFlowPosition,
  getNodeId,
  setNodes,
}: UseCanvasClipboardArgs): void {
  // Paste images or HTML from clipboard onto the canvas
  useEffect(() => {
    const wrapper = reactFlowWrapper.current;
    if (!wrapper) return;

    const handlePaste = async (e: ClipboardEvent) => {
      // Don't intercept pastes into text inputs
      const active = document.activeElement;
      if (
        active &&
        (active.tagName === 'INPUT' ||
          active.tagName === 'TEXTAREA' ||
          (active as HTMLElement).isContentEditable)
      ) {
        return;
      }

      const items = e.clipboardData?.items;
      if (!items) return;

      // --- Image paste (takes priority) ---
      for (let i = 0; i < items.length; i++) {
        if (items[i].type.startsWith('image/')) {
          const file = items[i].getAsFile();
          if (!file) continue;
          e.preventDefault();
          const reader = new FileReader();
          reader.onload = async () => {
            const base64 = reader.result as string;
            try {
              const res = await playgroundFetch('/playground/api/images', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  imageBase64: base64,
                  originalName: file.name || `pasted-image.${file.type.split('/')[1] || 'png'}`,
                }),
              });
              const data = await res.json();
              if (data.success) {
                const wrapperBounds = wrapper.getBoundingClientRect();
                const position = screenToFlowPosition({
                  x: wrapperBounds.left + wrapperBounds.width / 2,
                  y: wrapperBounds.top + wrapperBounds.height / 2,
                });
                const newNode: Node = {
                  id: getNodeId(),
                  type: 'image',
                  position,
                  style: { width: 300, height: 250 },
                  data: {
                    imagePath: data.path,
                    imageUrl: data.url,
                    filename: data.filename,
                    originalName: file.name || 'Pasted Image',
                  },
                };
                setNodes((nds) => nds.concat(newNode));
              }
            } catch (err) {
              console.error('[Playground] Image paste upload failed:', err);
            }
          };
          reader.readAsDataURL(file);
          return;
        }
      }

      // --- JSX paste (checked before HTML since JSX also contains HTML tags) ---
      const rawPlain = (e.clipboardData?.getData('text/plain') || '').trim();
      if (rawPlain && looksLikeJsx(rawPlain)) {
        e.preventDefault();
        try {
          // Determine next frame number by scanning existing JSX components and HTML pages
          let frameNumber = 1;
          const [jsxRes, htmlRes] = await Promise.all([
            playgroundFetch('/playground/api/oncanvas-components').catch(() => null),
            playgroundFetch('/playground/api/html-pages').catch(() => null),
          ]);
          if (jsxRes?.ok) {
            const { components } = await jsxRes.json() as { components: { filename: string }[] };
            for (const comp of components) {
              const match = comp.filename.match(/^frame-(\d+)\.tsx$/);
              if (match) frameNumber = Math.max(frameNumber, parseInt(match[1], 10) + 1);
            }
          }
          if (htmlRes?.ok) {
            const { pages } = await htmlRes.json() as { pages: { folder: string }[] };
            for (const page of pages) {
              const match = page.folder.match(/^frame-(\d+)$/);
              if (match) frameNumber = Math.max(frameNumber, parseInt(match[1], 10) + 1);
            }
          }

          const frameName = `frame-${frameNumber}`;
          const componentName = `Frame${frameNumber}`;
          const filename = `${frameName}.tsx`;
          const wrappedJsx = wrapJsxComponent(rawPlain, componentName);

          const res = await playgroundFetch('/playground/api/oncanvas-components', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ filename, content: wrappedJsx }),
          });
          const data = await res.json();

          if (!res.ok) {
            console.error('[Playground] JSX paste failed:', data.error);
            toast.error(data.error || 'Failed to create frame from pasted JSX');
            return;
          }

          const wrapperBounds = wrapper.getBoundingClientRect();
          const position = screenToFlowPosition({
            x: wrapperBounds.left + wrapperBounds.width / 2,
            y: wrapperBounds.top + wrapperBounds.height / 2,
          });

          const newNode: Node = {
            id: getNodeId(),
            type: 'component',
            position,
            data: {
              componentId: `${JSX_ID_PREFIX}${frameName}`,
              renderMode: 'jsx' as const,
              jsxFile: filename,
            },
          };
          setNodes((nds) => nds.concat(newNode));

          // Delay event dispatch to give the bundler (HMR) time to recompile
          // the updated barrel index after the new file is written to disk.
          // Retry a few times in case the first attempt is too early.
          const dispatchWithRetry = (attempts: number, delay: number) => {
            setTimeout(() => {
              window.dispatchEvent(new Event(JSX_COMPONENT_ADDED_EVENT));
              if (attempts > 1) {
                dispatchWithRetry(attempts - 1, delay * 2);
              }
            }, delay);
          };
          dispatchWithRetry(3, 500);
        } catch (err) {
          console.error('[Playground] JSX paste failed:', err);
          toast.error('Failed to create frame from pasted JSX');
        }
        return;
      }

      // --- Single-line URL paste → remote iframe embed (no file on disk) ---
      const plainOneLine = rawPlain.replace(/\r\n/g, '\n').trim();
      const pastedHttpUrl = plainOneLine && !plainOneLine.includes('\n') ? parsePastedHttpUrl(plainOneLine) : null;
      if (pastedHttpUrl) {
        e.preventDefault();
        const wrapperBounds = wrapper.getBoundingClientRect();
        const position = screenToFlowPosition({
          x: wrapperBounds.left + wrapperBounds.width / 2,
          y: wrapperBounds.top + wrapperBounds.height / 2,
        });
        const embedComponentId = `url-embed:${crypto.randomUUID()}`;
        const newNode: Node = {
          id: getNodeId(),
          type: 'component',
          position,
          style: { width: DEFAULT_COMPONENT_NODE_WIDTH, height: DEFAULT_COMPONENT_NODE_HEIGHT },
          data: {
            componentId: embedComponentId,
            renderMode: 'embed' as const,
            embedUrl: pastedHttpUrl,
          },
        };
        setNodes((nds) => nds.concat(newNode));
        return;
      }

      // --- HTML paste ---
      const rawHtml = (e.clipboardData?.getData('text/html') || '').trim();
      const looksLikeHtmlContent = (s: string) => /<[a-z][\s\S]*>/i.test(s);

      let pastedHtml: string | null = null;
      if (rawHtml && looksLikeHtmlContent(rawHtml)) {
        pastedHtml = rawHtml;
      } else if (rawPlain && looksLikeHtmlContent(rawPlain)) {
        pastedHtml = rawPlain;
      }
      if (!pastedHtml) return;

      e.preventDefault();

      try {
        // Determine next frame number by scanning existing HTML pages and JSX components
        let frameNumber = 1;
        const [htmlRes2, jsxRes2] = await Promise.all([
          playgroundFetch('/playground/api/html-pages').catch(() => null),
          playgroundFetch('/playground/api/oncanvas-components').catch(() => null),
        ]);
        if (htmlRes2?.ok) {
          const { pages } = await htmlRes2.json() as { pages: { folder: string }[] };
          for (const page of pages) {
            const match = page.folder.match(/^frame-(\d+)$/);
            if (match) frameNumber = Math.max(frameNumber, parseInt(match[1], 10) + 1);
          }
        }
        if (jsxRes2?.ok) {
          const { components } = await jsxRes2.json() as { components: { filename: string }[] };
          for (const comp of components) {
            const match = comp.filename.match(/^frame-(\d+)\.tsx$/);
            if (match) frameNumber = Math.max(frameNumber, parseInt(match[1], 10) + 1);
          }
        }

        const frameName = `frame-${frameNumber}`;
        const wrappedHtml = wrapHtmlFragment(pastedHtml);

        const res = await playgroundFetch('/playground/api/html-pages', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: frameName, content: wrappedHtml }),
        });
        const data = await res.json();

        if (!res.ok) {
          console.error('[Playground] HTML paste failed:', data.error);
          toast.error(data.error || 'Failed to create frame from pasted HTML');
          return;
        }

        const wrapperBounds = wrapper.getBoundingClientRect();
        const position = screenToFlowPosition({
          x: wrapperBounds.left + wrapperBounds.width / 2,
          y: wrapperBounds.top + wrapperBounds.height / 2,
        });

        const pageId = data.page.id as string;
        const folder = data.page.folder as string;

        const newNode: Node = {
          id: getNodeId(),
          type: 'component',
          position,
          data: {
            componentId: pageId,
            renderMode: 'html' as const,
            htmlFolder: folder,
          },
        };
        setNodes((nds) => nds.concat(newNode));
      } catch (err) {
        console.error('[Playground] HTML paste failed:', err);
        toast.error('Failed to create frame from pasted HTML');
      }
    };

    wrapper.addEventListener('paste', handlePaste);
    return () => wrapper.removeEventListener('paste', handlePaste);
  }, [screenToFlowPosition, getNodeId, setNodes]);
}
