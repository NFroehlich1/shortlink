const intervalMillis = 60_000;
export const livePages = 3;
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
  const drift = () => clock.Date.now() - clock.performance.now();
  const ready = () => document.hasFocus() && !document.hidden && !dialog.open;

  function throttle(request, response) {
    request.throttled = true;
    penalty = Math.min(60, penalty * 2 || 2);
    const retry = response.headers.get('Retry-After');
    const start = Date.parse(response.headers.get('Date')) || clock.Date.now();
    const delay = /^\d+$/.test(retry) ? Number(retry) * 1000 : Date.parse(retry) - start;
    blockedUntil = clock.performance.now() + Math.max(penalty * 1000, Number.isFinite(delay) ? delay : 0);
  }

  // Sleep can pause the monotonic clock.
  function checkClock() {
    if (Math.abs(drift() - clockOffset) > 1_000) resume();
  }

  function cancel() {
    active?.controller.abort();
    active = null;
    clock.clearTimeout(timer);
    window.removeEventListener('focus', checkClock);
    window.removeEventListener('focus', resume);
    document.removeEventListener('visibilitychange', resume);
    dialog.removeEventListener('close', resume);
  }

  function schedule(deadline) {
    clock.clearTimeout(timer);
    const delay = Math.max(0, deadline - clock.performance.now());
    timer = clock.setTimeout(resume, Math.min(delay, 2_147_483_647));
  }

  function resume() {
    if (clock.performance.now() < blockedUntil) return schedule(blockedUntil);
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

  function finish(request, outcome, depth) {
    active = null;
    if (!outcome) return resume();
    if (outcome === 'complete') penalty = 0;
    if (request.kind !== APPEND) due = clock.performance.now() + intervalMillis;
    clockOffset = drift();
    window.addEventListener('focus', checkClock);
    if (depth <= livePages || outcome === 'failed') schedule(Math.max(due, blockedUntil));
  }

  function pauseForEdit() {
    if (active?.kind !== REFRESH) return;
    cancel();
    dialog.addEventListener('close', resume);
  }

  return { begin, finish, cancel, pauseForEdit, throttle };
}
