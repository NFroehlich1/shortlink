const intervalMillis = 60_000;
export const APPEND = 'append';
export const REFRESH = 'refresh';
export const SKIPPED = 'skipped';

// Only the latest request owns the list. A skipped check waits for focus, a finished one waits a minute.
export function createPageRequests(refresh, dialog, clock) {
  let active;
  let timer;
  let due;
  const ready = () => document.hasFocus() && !document.hidden && !dialog.open;

  function cancel() {
    active?.controller.abort();
    active = null;
    clock.clearTimeout(timer);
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
    active = { kind, controller, current: () => controller === active?.controller };
    return active;
  }

  function finish(request, outcome) {
    active = null;
    if (outcome === SKIPPED) return resume();
    if (request.kind !== APPEND || request.throttled) due = clock.performance.now() + intervalMillis;
    timer = clock.setTimeout(resume, Math.max(0, due - clock.performance.now()));
  }

  function pauseForEdit() {
    if (active?.kind !== REFRESH) return false;
    cancel();
    dialog.addEventListener('close', resume);
    return true;
  }

  return { begin, ready, finish, cancel, pauseForEdit };
}
