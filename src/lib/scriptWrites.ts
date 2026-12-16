// Serialize writes to one script. A failed save must not prevent retrying the next snapshot.
const pending = new Map<string, Promise<void>>();
const moving = new Set<string>();

export function saveScript(path: string, write: () => Promise<void>, busy: string) {
  if (moving.has(path)) return Promise.reject(new Error(busy));
  const previous = pending.get(path) ?? Promise.resolve();
  const next = previous.then(write, write).finally(() => {
    if (pending.get(path) === next) pending.delete(path);
  });
  pending.set(path, next);
  return next;
}

export async function renameScript<T>(path: string, move: () => Promise<T>, busy: string) {
  if (moving.has(path) || pending.has(path)) throw new Error(busy);
  moving.add(path);
  try {
    return await move();
  } finally {
    moving.delete(path);
  }
}

export function flushScriptWrites() {
  return Promise.all(pending.values());
}
