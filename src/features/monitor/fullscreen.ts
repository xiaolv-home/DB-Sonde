/** Serialize native transitions. A close can arrive before macOS finishes entering fullscreen. */
export function fullscreenController(setFullscreen: (on: boolean) => Promise<boolean>) {
  let owned = false;
  let desired = false;
  let pending = Promise.resolve();
  return (on: boolean) => {
    desired = on;
    pending = pending.then(async () => {
      if (desired !== on || owned === on) return;
      // Only restore windows that the monitor itself changed.
      const changed = await setFullscreen(on);
      owned = on && changed;
    });
    return pending;
  };
}
