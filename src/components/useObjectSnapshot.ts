import { useEffect, useState } from "react";
import type { DatabaseTab } from "../store/appTypes";

export interface ObjectSnapshot<T> {
  items?: T[];
  loading: boolean;
  error?: string;
}

/** Each catalogue has its own loading and error state. A refresh retains its
 * last successful result (even an empty list) until a newer one is ready. */
export function useObjectSnapshot<T>(
  { connId, database, schema }: DatabaseTab,
  revision: number,
  load: (id: string, database: string, schema: string) => Promise<T[]>,
): ObjectSnapshot<T> {
  const [snapshot, setSnapshot] = useState<ObjectSnapshot<T>>({ loading: true });
  useEffect(() => {
    let cancelled = false;
    setSnapshot(last => last.loading ? last : { items: last.items, loading: true });
    async function refresh() {
      try {
        const items = await load(connId, database, schema);
        if (!cancelled) setSnapshot({ items, loading: false });
      } catch (reason) {
        if (!cancelled) setSnapshot(last => ({ items: last.items, loading: false, error: String(reason) }));
      }
    }
    void refresh();
    return () => { cancelled = true; };
  }, [connId, database, schema, revision, load]);
  return snapshot;
}
