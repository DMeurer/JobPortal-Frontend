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

/**
 * Run work only after the browser has actually painted.
 *
 * Setting a "busy" flag and then doing the blocking work in the same task is
 * useless: the browser never gets a chance to paint the spinner before the
 * thread is occupied, so nothing appears until the work is already finished.
 * Two frames are needed - the first lets change detection render the flag, the
 * second runs once that render has been painted.
 */
export function afterNextPaint(work: () => void): void {
  if (typeof requestAnimationFrame !== 'function') {
    setTimeout(work, 32);
    return;
  }
  requestAnimationFrame(() => requestAnimationFrame(work));
}

/**
 * Run a batch of speculative tasks one at a time, spaced apart, each waiting for
 * an idle moment.
 *
 * Firing several prefetches at once looked harmless but was not: their responses
 * all came back during chart construction, and parsing them on the main thread
 * pushed navigation blocking from ~260ms to ~650ms. requestIdleCallback only
 * defers the *request*, not the arrival of the response, so the batch has to be
 * spread out in time as well.
 */
export function onIdleSequence(tasks: Array<() => void>, spacingMs = 350): void {
  if (typeof window === 'undefined' || tasks.length === 0) {
    return;
  }

  tasks.forEach((task, i) => {
    setTimeout(() => onIdle(task), i * spacingMs);
  });
}

