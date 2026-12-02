/**
 * Runs `task` once the JS thread is idle. React Native 0.87 removed
 * `InteractionManager.runAfterInteractions`; `requestIdleCallback` is its
 * replacement. Browsers without it (older Safari) get a zero timeout.
 */
export function runWhenIdle(task: () => void): { cancel: () => void } {
  if (typeof globalThis.requestIdleCallback === "function") {
    const id = globalThis.requestIdleCallback(() => task());
    return { cancel: () => globalThis.cancelIdleCallback?.(id) };
  }
  const id = setTimeout(task, 0);
  return { cancel: () => clearTimeout(id) };
}
