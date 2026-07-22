import fs from 'fs';
import path from 'path';
import {
  HTML_TREE_DIR,
  HTML_TREE_FILENAME,
  CANVAS_ITERATION_FILENAME_PATTERN,
} from '../lib/constants';
import {
  resolveCanvasComponentsDir,
  resolveIterationsDirs,
} from '../lib/resolve-playground-dir';
import { syncPublicFrameGitignoreSafe } from '../lib/sync-host-gitignore';
import { generationEvents, currentIterationFiles } from './generate-state';

// ---------------------------------------------------------------------------
// File-watching machinery for progressive iteration detection
// ---------------------------------------------------------------------------
// When the cursor agent writes tree.json (the last step per iteration),
// a debounced event is emitted so SSE clients can trigger a scan immediately.
const fileWatchers: fs.FSWatcher[] = [];
let htmlFileWatcher: fs.FSWatcher | null = null;
let htmlTreeWatcher: fs.FSWatcher | null = null;
let jsxFileWatcher: fs.FSWatcher | null = null;

export function startFileWatcher(htmlPageFolder?: string, jsxFile?: string) {
  stopFileWatcher();
  let debounceTimer: NodeJS.Timeout | null = null;
  const emitIterationAdded = () => {
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      generationEvents.emit('iteration-added');
    }, 500);
  };

  for (const iterationsDir of resolveIterationsDirs()) {
    try {
      const watcher = fs.watch(iterationsDir, (_eventType, filename) => {
        if (filename === 'tree.json' || (filename && filename.endsWith('.tsx'))) {
          if (filename && filename.endsWith('.tsx')) {
            currentIterationFiles.add(path.join(iterationsDir, filename));
          }
          emitIterationAdded();
        }
      });
      watcher.on('error', () => {
        // iterations dir might not exist yet — ignore
      });
      fileWatchers.push(watcher);
    } catch {
      // iterations dir might not exist yet
    }
  }

  // Watch HTML page directory for iteration changes
  if (htmlPageFolder) {
    const htmlDir = path.join(process.cwd(), 'public', htmlPageFolder);
    let htmlDebounceTimer: NodeJS.Timeout | null = null;
    try {
      htmlFileWatcher = fs.watch(htmlDir, { recursive: true }, (_eventType, filename) => {
        if (!filename) return;
        const norm = filename.replace(/\\/g, '/');
        if (!norm.endsWith('.html')) return;
        if (!/iteration-\d+/.test(norm)) return;
        currentIterationFiles.add(path.join(htmlDir, norm));
        if (htmlDebounceTimer) clearTimeout(htmlDebounceTimer);
        htmlDebounceTimer = setTimeout(() => {
          generationEvents.emit('iteration-added');
        }, 500);
      });
      htmlFileWatcher.on('error', () => {
        // dir might not exist yet — ignore
      });
    } catch {
      // dir might not exist yet
    }

    // HTML iterations also update public/.playground/html-tree.json — watch so SSE
    // fires when the manifest changes (OS-specific fs.watch filename quirks).
    const treeDir = path.join(process.cwd(), 'public', HTML_TREE_DIR);
    let treeDebounceTimer: NodeJS.Timeout | null = null;
    try {
      htmlTreeWatcher = fs.watch(treeDir, (_eventType, filename) => {
        if (!filename) return;
        const base = path.basename(filename.replace(/\\/g, '/'));
        if (base !== HTML_TREE_FILENAME) return;
        if (treeDebounceTimer) clearTimeout(treeDebounceTimer);
        treeDebounceTimer = setTimeout(() => {
          generationEvents.emit('iteration-added');
        }, 500);
      });
      htmlTreeWatcher.on('error', () => {
        // .playground dir might not exist yet
      });
    } catch {
      // tree dir might not exist yet
    }
  }

  // Watch canvas-components directory for JSX iteration changes
  if (jsxFile) {
    const canvasDir = resolveCanvasComponentsDir();
    let jsxDebounceTimer: NodeJS.Timeout | null = null;
    try {
      jsxFileWatcher = fs.watch(canvasDir, (_eventType, filename) => {
        if (filename && CANVAS_ITERATION_FILENAME_PATTERN.test(filename)) {
          currentIterationFiles.add(path.join(canvasDir, filename));
          if (jsxDebounceTimer) clearTimeout(jsxDebounceTimer);
          jsxDebounceTimer = setTimeout(() => {
            generationEvents.emit('iteration-added');
          }, 500);
        }
      });
      jsxFileWatcher.on('error', () => {
        // dir might not exist yet — ignore
      });
    } catch {
      // dir might not exist yet
    }
  }
}

export function stopFileWatcher() {
  for (const watcher of fileWatchers) {
    watcher.close();
  }
  fileWatchers.length = 0;
  if (htmlFileWatcher) {
    htmlFileWatcher.close();
    htmlFileWatcher = null;
  }
  if (htmlTreeWatcher) {
    htmlTreeWatcher.close();
    htmlTreeWatcher = null;
  }
  if (jsxFileWatcher) {
    jsxFileWatcher.close();
    jsxFileWatcher = null;
  }
  syncPublicFrameGitignoreSafe();
}
