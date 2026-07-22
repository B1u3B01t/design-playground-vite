/**
 * In-process mutex for discovery.json read-modify-write sections.
 *
 * Multiple analyze agents can finish near-simultaneously (the user clicks Add
 * on several components); each completion rewrites the whole manifest, so
 * unserialized writers lose entries (last-writer-wins). One dev-server process
 * owns the file, so a simple promise chain is a sufficient lock.
 */

let chain: Promise<unknown> = Promise.resolve();

export function withDiscoveryLock<T>(fn: () => Promise<T> | T): Promise<T> {
  const next = chain.then(fn, fn);
  // Keep the chain alive regardless of individual outcomes.
  chain = next.catch(() => undefined);
  return next;
}

// Separate mutex for registry.tsx read-modify-write (pages.ts). Kept distinct
// from the discovery chain so a slow discovery write can't stall a page delete
// and vice-versa; both files have exactly one dev-server-process owner.
let registryChain: Promise<unknown> = Promise.resolve();

export function withRegistryLock<T>(fn: () => Promise<T> | T): Promise<T> {
  const next = registryChain.then(fn, fn);
  registryChain = next.catch(() => undefined);
  return next;
}
