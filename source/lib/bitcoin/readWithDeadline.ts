// Bound the whole read, including body consumption. Some fetch adapters
// ignore abort, so reject the caller independently of transport cancellation.
export async function readWithDeadline<T>(
  ms: number,
  read: (signal?: AbortSignal) => Promise<T>,
  timeoutError = new Error(`timeout after ${ms}ms`),
): Promise<T> {
  const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(timeoutError);
      controller?.abort();
    }, ms);
  });
  try {
    return await Promise.race([read(controller?.signal), deadline]);
  } finally {
    clearTimeout(timer);
  }
}
