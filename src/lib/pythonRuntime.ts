import type { PyStatus } from "./platform/python";

interface RuntimeApi {
  pythonEnsure(): Promise<PyStatus>;
  pythonInstall(): Promise<PyStatus>;
  pythonStatus(): Promise<PyStatus>;
}

interface Snapshot {
  status: PyStatus | null;
  installing: boolean;
  error: string;
}

const initial: Snapshot = { status: null, installing: false, error: "" };

/** All open Python tabs share one installation and one status request at a time. */
export function createPythonRuntime(api: RuntimeApi, interval = 800) {
  const listeners = new Set<() => void>();
  let snapshot = initial;
  let generation = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const publish = (next: Snapshot) => {
    snapshot = next;
    listeners.forEach(notify => notify());
  };

  async function request(action: keyof RuntimeApi) {
    const current = ++generation;
    clearTimeout(timer);
    if (action === "pythonInstall") publish({ ...snapshot, installing: true, error: "" });
    try {
      const status = await api[action]();
      if (current !== generation) return;
      const active = !status.installed && !status.error && (status.extracting || status.downloading);
      if (active) timer = setTimeout(() => void request("pythonStatus"), interval);
      publish({ status, installing: active, error: "" });
    } catch (error) {
      if (current === generation) publish({ ...snapshot, installing: false, error: String(error) });
    }
  }

  return {
    getSnapshot: () => snapshot,
    subscribe(notify: () => void) {
      listeners.add(notify);
      if (listeners.size === 1) void request("pythonEnsure");
      return () => {
        listeners.delete(notify);
        if (!listeners.size) {
          ++generation;
          clearTimeout(timer);
          snapshot = initial;
        }
      };
    },
    retry: () => request("pythonStatus"),
    install() {
      if (listeners.size && !snapshot.installing && !snapshot.status?.installed) return request("pythonInstall");
    },
  };
}
