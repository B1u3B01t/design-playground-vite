
import fs from 'fs';
import path from 'path';
import {
  ITERATIONS_INDEX_FILENAME,
  ITERATION_FILENAME_PATTERN,
  ITERATION_FILENAME_PARSE_PATTERN,
  TREE_MANIFEST_FILENAME,
} from '../lib/constants';
import {
  resolvePlaygroundDir,
  resolveIterationsDirs,
  resolveHostRoot,
} from '../lib/resolve-playground-dir';
import { guardMutatingRoute } from '../lib/api-guard';

const ITERATIONS_DIR = path.join(resolvePlaygroundDir(), 'iterations');
const INDEX_FILE = path.join(ITERATIONS_DIR, ITERATIONS_INDEX_FILENAME);
const TREE_FILE = path.join(ITERATIONS_DIR, TREE_MANIFEST_FILENAME);
const TRASH_ROOT = path.join(resolveHostRoot(), '.playground-temp', 'trash');

/** Move a file into a trash batch dir (soft-delete). Falls back to copy+unlink across volumes. */
function moveFileToTrash(trashDir: string, filePath: string): void {
  const dest = path.join(trashDir, path.basename(filePath));
  try {
    fs.renameSync(filePath, dest);
  } catch {
    fs.copyFileSync(filePath, dest);
    fs.unlinkSync(filePath);
  }
}

/** Restore every .tsx in a trash batch back into the iterations dir. Returns restored filenames. */
function restoreTrashBatch(trashId: string): string[] {
  const trashDir = path.join(TRASH_ROOT, trashId);
  if (!trashDir.startsWith(TRASH_ROOT + path.sep) || !fs.existsSync(trashDir)) return [];
  const restored: string[] = [];
  for (const name of fs.readdirSync(trashDir)) {
    if (!ITERATION_FILENAME_PATTERN.test(name)) continue;
    const dest = path.join(ITERATIONS_DIR, name);
    const src = path.join(trashDir, name);
    try {
      fs.renameSync(src, dest);
    } catch {
      fs.copyFileSync(src, dest);
      fs.unlinkSync(src);
    }
    restored.push(name);
  }
  try {
    fs.rmSync(trashDir, { recursive: true, force: true });
  } catch {
    /* best-effort cleanup */
  }
  return restored;
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface IterationFile {
  filename: string;
  componentName: string;
  iterationNumber: number;
  parentId: string;
  description: string;
  /** The iteration filename this was derived from, or null if from the original component */
  sourceIteration: string | null;
}

interface TreeManifest {
  version: number;
  entries: Record<string, { parent: string }>;
}

// ---------------------------------------------------------------------------
// Tree manifest helpers
// ---------------------------------------------------------------------------

function readTreeManifest(): TreeManifest {
  try {
    if (fs.existsSync(TREE_FILE)) {
      const content = fs.readFileSync(TREE_FILE, 'utf-8');
      const data = JSON.parse(content) as TreeManifest;
      if (data && typeof data.entries === 'object') {
        return data;
      }
    }
  } catch (e) {
    console.error('[iterations] Error reading tree.json:', e);
  }
  return { version: 1, entries: {} };
}

function writeTreeManifest(manifest: TreeManifest): void {
  try {
    fs.writeFileSync(TREE_FILE, JSON.stringify(manifest, null, 2) + '\n', 'utf-8');
  } catch (e) {
    console.error('[iterations] Error writing tree.json:', e);
  }
}

/**
 * Rebuild tree.json from scratch by scanning all iteration files for @sourceIteration metadata.
 * Falls back to parentId (registry ID) for iterations without @sourceIteration.
 */
function rebuildTreeManifest(iterations: IterationFile[]): TreeManifest {
  const manifest: TreeManifest = { version: 1, entries: {} };
  for (const iter of iterations) {
    manifest.entries[iter.filename] = {
      parent: iter.sourceIteration || iter.parentId,
    };
  }
  writeTreeManifest(manifest);
  return manifest;
}

/**
 * Find all descendants of a given filename in the tree.
 */
function findDescendants(manifest: TreeManifest, filename: string): string[] {
  const descendants: string[] = [];
  const queue = [filename];
  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const [child, entry] of Object.entries(manifest.entries)) {
      if (entry.parent === current && !descendants.includes(child)) {
        descendants.push(child);
        queue.push(child);
      }
    }
  }
  return descendants;
}

// ---------------------------------------------------------------------------
// File parsing
// ---------------------------------------------------------------------------

function parseIterationFile(filename: string, iterationsDir = ITERATIONS_DIR): IterationFile | null {
  // Match pattern: ComponentName.iteration-N.tsx
  const match = filename.match(ITERATION_FILENAME_PARSE_PATTERN);
  if (!match) return null;

  const componentName = match[1];
  const iterationNumber = parseInt(match[2], 10);

  // Try to read metadata from file
  let description = '';
  let sourceIteration: string | null = null;

  try {
    const filePath = path.join(iterationsDir, filename);
    const content = fs.readFileSync(filePath, 'utf-8');

    const descMatch = content.match(/@description\s+(.+)/);
    if (descMatch) {
      description = descMatch[1].trim();
    }

    const sourceMatch = content.match(/@sourceIteration\s+(\S+)/);
    if (sourceMatch) {
      sourceIteration = sourceMatch[1].trim();
    }
  } catch {
    // Ignore read errors
  }

  // Map component name to registry ID
  const parentId = componentName
    .replace(/([A-Z])/g, '-$1')
    .toLowerCase()
    .replace(/^-/, '')
    .replace(/\s+/g, '-');

  return {
    filename,
    componentName,
    iterationNumber,
    parentId,
    description,
    sourceIteration,
  };
}

// ---------------------------------------------------------------------------
// Index generation — REMOVED in the Vite port.
//
// iterations/index.ts is now a static framework module driven by
// import.meta.glob: Vite invalidates it automatically when iteration files are
// created or deleted, so there is nothing to regenerate. Kept as a no-op so
// every historical call site below stays intact.
// ---------------------------------------------------------------------------

function regenerateIndex(): void {}

function orderedIterationsDirs(): string[] {
  const dirs = resolveIterationsDirs();
  return [ITERATIONS_DIR, ...dirs.filter((dir) => dir !== ITERATIONS_DIR)];
}

function scanAllIterationFiles(): IterationFile[] {
  const byFilename = new Map<string, IterationFile>();

  for (const dir of orderedIterationsDirs()) {
    if (!fs.existsSync(dir)) continue;

    for (const file of fs.readdirSync(dir)) {
      if (file === 'index.ts' || file === TREE_MANIFEST_FILENAME) continue;
      if (!file.endsWith('.tsx')) continue;

      const parsed = parseIterationFile(file, dir);
      if (parsed && !byFilename.has(parsed.filename)) {
        byFilename.set(parsed.filename, parsed);
      }
    }
  }

  return Array.from(byFilename.values());
}

function findIterationFilePath(filename: string): string | null {
  for (const dir of orderedIterationsDirs()) {
    const filePath = path.join(dir, filename);
    if (fs.existsSync(filePath)) return filePath;
  }
  return null;
}

// ---------------------------------------------------------------------------
// GET - Scan iterations folder
// ---------------------------------------------------------------------------

export async function GET() {
  try {
    const iterations = scanAllIterationFiles();
    if (iterations.length === 0) {
      return Response.json({ iterations: [] });
    }

    // Merge with tree manifest for any sourceIteration data not in file metadata
    const manifest = readTreeManifest();
    for (const iter of iterations) {
      if (!iter.sourceIteration && manifest.entries[iter.filename]) {
        const parentValue = manifest.entries[iter.filename].parent;
        // If the parent in manifest looks like a filename (contains .tsx), it's a sourceIteration
        if (parentValue.endsWith('.tsx')) {
          iter.sourceIteration = parentValue;
        }
      }
    }

    // Sort by component name and iteration number
    iterations.sort((a, b) => {
      if (a.componentName !== b.componentName) {
        return a.componentName.localeCompare(b.componentName);
      }
      return a.iterationNumber - b.iterationNumber;
    });

    return Response.json({ iterations });
  } catch (error) {
    console.error('Error scanning iterations:', error);
    return Response.json({ error: 'Failed to scan iterations' }, { status: 500 });
  }
}

// ---------------------------------------------------------------------------
// DELETE - Delete iteration(s) with cascade or reparent mode
// ---------------------------------------------------------------------------

export async function DELETE(request: Request) {
  const blocked = guardMutatingRoute(request);
  if (blocked) return blocked;

  try {
    const body = await request.json();
    const { filename, mode } = body as { filename: string; mode?: 'cascade' | 'reparent' };

    if (!filename || typeof filename !== 'string') {
      return Response.json({ error: 'Filename required' }, { status: 400 });
    }

    if (!ITERATION_FILENAME_PATTERN.test(filename)) {
      return Response.json({ error: 'Invalid filename' }, { status: 400 });
    }

    const filePath = findIterationFilePath(filename);

    if (!filePath) {
      return Response.json({ error: 'File not found' }, { status: 404 });
    }

    const manifest = readTreeManifest();
    const deletedFiles: string[] = [filename];

    // Soft-delete: move files into a timestamped trash batch instead of
    // unlinking, so a mis-fired Backspace/trash click is recoverable (the
    // client shows a 10s "Undo" toast that calls the restore branch below).
    const trashId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const trashDir = path.join(TRASH_ROOT, trashId);
    fs.mkdirSync(trashDir, { recursive: true });

    if (mode === 'cascade') {
      // Find and trash all descendants
      const descendants = findDescendants(manifest, filename);
      for (const desc of descendants) {
        const descPath = findIterationFilePath(desc);
        if (descPath) {
          moveFileToTrash(trashDir, descPath);
          deletedFiles.push(desc);
        }
        delete manifest.entries[desc];
      }
    } else if (mode === 'reparent') {
      // Find the deleted node's parent, then reparent its children to that parent
      const deletedParent = manifest.entries[filename]?.parent || '';
      for (const [child, entry] of Object.entries(manifest.entries)) {
        if (entry.parent === filename) {
          manifest.entries[child] = { parent: deletedParent };
        }
      }
    }

    // Trash the target file and remove from manifest
    moveFileToTrash(trashDir, filePath);
    delete manifest.entries[filename];

    // Write updated manifest
    writeTreeManifest(manifest);

    // Regenerate index.ts
    regenerateIndex();

    return Response.json({ success: true, deletedFiles, trashId });
  } catch (error) {
    console.error('Error deleting iteration:', error);
    return Response.json({ error: 'Failed to delete iteration' }, { status: 500 });
  }
}

// ---------------------------------------------------------------------------
// POST - Regenerate index and optionally rebuild tree manifest
// ---------------------------------------------------------------------------

export async function POST(request: Request) {
  const blocked = guardMutatingRoute(request);
  if (blocked) return blocked;

  try {
    let rebuildTree = false;
    let restoreTrashId: string | null = null;
    try {
      const body = await request.json();
      rebuildTree = body?.rebuildTree === true;
      if (typeof body?.restoreTrashId === 'string') restoreTrashId = body.restoreTrashId;
    } catch {
      // No body or invalid JSON — just regenerate index
    }

    // Undo a soft-delete: move the trashed files back, rebuild the tree from
    // their @sourceIteration metadata, and regenerate the index.
    if (restoreTrashId) {
      const restored = restoreTrashBatch(restoreTrashId);
      if (restored.length > 0) {
        const files = fs.readdirSync(ITERATIONS_DIR);
        const iterations: IterationFile[] = [];
        for (const file of files) {
          if (file === ITERATIONS_INDEX_FILENAME || file === TREE_MANIFEST_FILENAME) continue;
          if (file.endsWith('.tsx')) {
            const parsed = parseIterationFile(file);
            if (parsed) iterations.push(parsed);
          }
        }
        rebuildTreeManifest(iterations);
        regenerateIndex();
      }
      return Response.json({ success: true, restored });
    }

    regenerateIndex();

    if (rebuildTree) {
      // Scan all files and rebuild tree.json from @sourceIteration metadata
      const files = fs.readdirSync(ITERATIONS_DIR);
      const iterations: IterationFile[] = [];
      for (const file of files) {
        if (file === 'index.ts' || file === TREE_MANIFEST_FILENAME) continue;
        if (file.endsWith('.tsx')) {
          const parsed = parseIterationFile(file);
          if (parsed) iterations.push(parsed);
        }
      }
      rebuildTreeManifest(iterations);
    }

    return Response.json({ success: true });
  } catch (error) {
    console.error('Error regenerating index:', error);
    return Response.json({ error: 'Failed to regenerate index' }, { status: 500 });
  }
}
