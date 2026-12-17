import { useLayoutEffect, useState, type RefObject } from "react";

/** The owner clears its state immediately. Keep the last displayed value only
 * for the duration of this element's exit, never waiting for child animations.
 * Pass stable state values, not objects constructed during render. */
export function useRetainedContent<T>(value: T | null, ref: RefObject<HTMLElement | null>) {
  const [last, setLast] = useState(value);

  useLayoutEffect(() => {
    if (value === last) return;
    if (value !== null) {
      setLast(value);
      return;
    }

    const transitions = ref.current?.getAnimations?.().filter(animation =>
      "transitionProperty" in animation && animation.playState !== "finished");
    if (!transitions?.length) {
      setLast(null);
      return;
    }
    let cancelled = false;
    void Promise.allSettled(transitions.map(t => t.finished)).then(() => {
      if (!cancelled) setLast(null);
    });
    return () => { cancelled = true; };
  }, [value, last, ref]);

  return value ?? last;
}
