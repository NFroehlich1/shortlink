const intervalMillis = 60_000;
export const APPEND = 'append';
export const REFRESH = 'refresh';
export const SKIPPED = 'skipped';

// Only the latest request owns the list.
export function createPageRequests(refresh, dialog, clock) {
  let active;
  let timer;
  let due;
  let clockOffset;
  const drift = () => clock.Date.now() - clock.performance.now();

  // Sleep can pause the monotonic clock.
  function checkClock() {
    if (Math.abs(drift() - clockOffset) > 1_000) resume();
  }

  const ready = () => document.hasFocus() && !document.hidden && !dialog.open;

  function cancel() {
    active?.controller.abort();
    active = null;
    clock.clearTimeout(timer);
    window.removeEventListener('focus', checkClock);
    window.removeEventListener('focus', resume);
    document.removeEventListener('visibilitychange', resume);
    dialog.removeEventListener('close', resume);
  }

  function resume() {
    if (ready()) return refresh();
    window.addEventListener('focus', resume);
    document.addEventListener('visibilitychange', resume);
    dialog.addEventListener('close', resume);
  }

  function begin(kind) {
    cancel();
    const controller = new AbortController();
    const current = () => controller === active?.controller;
    const readable = () => current() && (kind !== REFRESH || ready());
    active = { kind, controller, current, readable };
    return active;
  }

  function finish(request, outcome) {
    active = null;
    if (outcome === SKIPPED) return resume();
    if (request.kind !== APPEND || outcome !== 'complete') due = clock.performance.now() + intervalMillis;
    clockOffset = drift();
    window.addEventListener('focus', checkClock);
    timer = clock.setTimeout(resume, Math.max(0, due - clock.performance.now()));
  }

  function pauseForEdit() {
    if (active?.kind !== REFRESH) return;
    cancel();
    dialog.addEventListener('close', resume);
  }

  return { begin, finish, cancel, pauseForEdit };
}
