import { api } from "../../lib/api";
import type { DashboardDocument } from "./domain";
import { normalizeDashboard } from "./domain";

/** Storage boundary for local documents. Remote BI synchronization is a
 * separate connector concern and never changes this contract. */
export interface DashboardRepository {
  list(): Promise<DashboardDocument[]>;
  save(document: DashboardDocument): Promise<DashboardDocument>;
  publish(document: DashboardDocument): Promise<DashboardDocument>;
  listVersions(id: string): Promise<DashboardDocument[]>;
  delete(id: string): Promise<void>;
}

// Only notify about completed writes. Open editors share the catalogue,
// never their working copies or unsaved history.
type Change = { id: string; saved?: DashboardDocument };
const listeners = new Set<(change: Change) => void>();
function notify(change: Change) {
  for (const listener of listeners) listener(change);
}

export function watchDashboardList(onList: (items: DashboardDocument[], initial: boolean) => void, onError: (e: unknown) => void) {
  let items: Map<string, DashboardDocument> | undefined;
  const pending = new Map<string, Change>();
  const apply = (change: Change) => {
    if (!items) pending.set(change.id, change);
    else if (change.saved) items.set(change.id, change.saved);
    else items.delete(change.id);
  };
  const receive = (change: Change) => {
    apply(change);
    if (items) onList([...items.values()], false);
  };
  listeners.add(receive);
  void dashboardRepository.list().then(snapshot => {
    if (!listeners.has(receive)) return;
    items = new Map(snapshot.map(item => [item.id, item]));
    pending.forEach(apply);
    pending.clear();
    onList([...items.values()], true);
  }).catch(error => {
    if (listeners.delete(receive)) onError(error);
  });
  return () => { listeners.delete(receive); };
}

export const dashboardRepository: DashboardRepository = {
  async list() {
    return (await api.listDashboards()).map(normalizeDashboard);
  },
  async save(document) {
    const saved = normalizeDashboard(await api.saveDashboard(document));
    notify({ id: saved.id, saved });
    return saved;
  },
  async publish(document) {
    const saved = normalizeDashboard(await api.publishDashboard(document));
    notify({ id: saved.id, saved });
    return saved;
  },
  async listVersions(id) {
    return (await api.listDashboardVersions(id)).map(normalizeDashboard);
  },
  async delete(id) {
    await api.deleteDashboard(id);
    notify({ id });
  },
};
