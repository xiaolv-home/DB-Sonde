interface PythonEvent {
  runId: string;
  kind: string;
  text?: string;
  lines?: string[];
  code?: number;
}

interface Task {
  prepare?: () => Promise<void>;
  launch: (id: string) => Promise<void>;
  busy: (running: boolean) => void;
  event: (event: PythonEvent) => void;
  error: (reason: unknown) => void;
  cancelled?: () => void;
}

type Listen = (receive: (event: PythonEvent) => void) => Promise<() => void>;

async function listenToPython(receive: (event: PythonEvent) => void) {
  const { listen } = await import("@tauri-apps/api/event");
  return listen<PythonEvent>("python://event", e => receive(e.payload));
}

/** The native process only becomes stoppable once launch resolves. Output can arrive earlier. */
export function createPythonTask(stop: (id: string) => Promise<void>, listen: Listen = listenToPython) {
  interface Run {
    id: string;
    ready: boolean;
    cancelled: boolean;
    unlisten?: () => void;
    task: Task;
  }
  let active: Run | undefined;

  function finish(run: Run) {
    if (active !== run) return;
    active = undefined;
    run.unlisten?.();
    run.task.busy(false);
  }

  async function start(task: Task) {
    if (active) return;
    const run: Run = { id: crypto.randomUUID(), ready: false, cancelled: false, task };
    active = run;
    task.busy(true);
    try {
      await task.prepare?.();
      if (active !== run) return;
      if (!run.cancelled) {
        const remove = await listen(event => {
          if (active !== run || event.runId !== run.id) return;
          if (event.kind === "exit") finish(run);
          task.event(event);
        });
        if (active !== run) return remove();
        run.unlisten = remove;
      }
      if (run.cancelled) {
        finish(run);
        task.cancelled?.();
        return;
      }
      await task.launch(run.id);
      if (active !== run) return;
      run.ready = true;
      if (run.cancelled) await sendStop(run);
    } catch (error) {
      if (active !== run) return;
      finish(run);
      task.error(error);
    }
  }

  async function sendStop(run: Run) {
    try {
      await stop(run.id);
    } catch (error) {
      if (active !== run) return;
      // Keep the run registered so Stop can be retried without starting a second process.
      run.cancelled = false;
      run.task.error(new Error("停止失败，进程可能仍在运行，请重试。" + String(error)));
    }
  }

  return {
    start,
    stop() {
      if (!active || active.cancelled) return;
      active.cancelled = true;
      if (active.ready) return sendStop(active);
    },
    dispose() {
      const run = active;
      active = undefined;
      run?.unlisten?.();
    },
  };
}
