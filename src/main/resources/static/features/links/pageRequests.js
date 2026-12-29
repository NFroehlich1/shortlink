const intervalMillis = 60_000;
export const APPEND = 'append';
export const REFRESH = 'refresh';

// Only the latest request owns the list.
export function createPageRequests(refresh, dialog, clock) {
  let active;
  let timer;
  let due;
  let clockOffset;
  let blockedUntil = 0;
  let penalty = 0;

  function throttle(request, response) {
    request.throttled = true;
    penalty = Math.min(60, penalty * 2 || 2);
    const seconds = Number(response.headers.get('Retry-After')) || 0;
    blockedUntil = clock.performance.now() + Math.max(seconds, penalty) * 1000;
  }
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
    active = { kind, controller, current, readable, throttled: clock.performance.now() < blockedUntil };
    return active;
  }

  function finish(request, outcome) {
    active = null;
    if (!outcome) return resume();
    if (outcome === 'complete') penalty = 0;
    if (request.kind !== APPEND) due = clock.performance.now() + intervalMillis;
    clockOffset = drift();
    window.addEventListener('focus', checkClock);
    const next = Math.max(due, blockedUntil);
    timer = clock.setTimeout(resume, Math.max(0, next - clock.performance.now()));
  }

  function pauseForEdit() {
    if (active?.kind !== REFRESH) return;
    cancel();
    dialog.addEventListener('close', resume);
  }

  return { begin, finish, cancel, pauseForEdit, throttle };
}
