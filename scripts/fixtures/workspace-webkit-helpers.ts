export function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { resolve, promise };
}
export const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
export async function until(ready: () => unknown, reason: string) {
  const end = performance.now() + 2000;
  do {
    await frame();
    if (ready()) return;
  } while (performance.now() < end);
  throw Error(reason);
}
export const get = <T extends HTMLElement = HTMLElement,>(selector: string) => document.querySelector<T>(selector)!;
