// Serialize writes to one script. A failed save must not prevent retrying the next snapshot.
const pending = new Map<string, Promise<void>>();
const locked = new Set<string>();

export function saveScript(path: string, write: () => Promise<void>, busy: string) {
  if (locked.has(path)) return Promise.reject(new Error(busy));
  const previous = pending.get(path) ?? Promise.resolve();
  const next = previous.then(write, write).finally(() => {
    if (pending.get(path) === next) pending.delete(path);
  });
  pending.set(path, next);
  return next;
}

// Renaming and deleting require an idle path and block new writes until complete.
export async function withScriptLock<T>(path: string, action: () => Promise<T>, busy: string) {
  if (locked.has(path) || pending.has(path)) throw new Error(busy);
  locked.add(path);
  try {
    return await action();
  } finally {
    locked.delete(path);
  }
}

export function flushScriptWrites() {
  return Promise.all(pending.values());
}
