/**
 * Run work when the browser is idle, with a deadline so it still happens on
 * pages that never go idle.
 *
 * Prefetching exists to make the *next* interaction fast, so it must never
 * compete with rendering the current one. requestIdleCallback yields until the
 * main thread has spare time, which matters here because chart construction
 * already costs a couple of hundred milliseconds.
 */
export function onIdle(work: () => void, timeoutMs = 2000): void {
  if (typeof window === 'undefined') {
    return;
  }

  const ric = (window as unknown as {
    requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
  }).requestIdleCallback;

  if (typeof ric === 'function') {
    ric(() => work(), { timeout: timeoutMs });
  } else {
    // Safari lacks requestIdleCallback; a macrotask is enough to get out of the
    // current render.
    setTimeout(work, 200);
  }
}
