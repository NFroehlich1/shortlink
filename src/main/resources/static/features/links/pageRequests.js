import { requestTimeoutMillis } from '../../core/http.js';

const intervalMillis = 60_000;
export const APPEND = 'append';
export const REFRESH = 'refresh';

const livePageLimit = 3;

// Keep the previous cursor and page count until a complete replacement is ready.
export class LinkPages {
  #shown = 0;
  #retryAppend = false;

  get paused() {
    return this.#shown > livePageLimit;
  }

  failed(kind) {
    if (kind === APPEND) this.#retryAppend = true;
  }

  commit(kind, { depth, next }) {
    this.#shown = depth;
    this.#retryAppend = this.#retryAppend && kind === REFRESH && Boolean(next);
    return this.#retryAppend;
  }

  async read(request, before, fetchPage) {
    const links = [];
    let depth = before ? this.#shown + 1 : 1;
    while (request.readable()) {
      const page = await fetchPage(before, request);
      if (!page || !request.readable()) return;
      links.push(...page.links);
      if (!page.next || depth >= this.#shown) return { links, next: page.next, depth };
      before = page.next;
      depth++;
    }
  }
}

// Only the latest request owns the list.
export function createPageRequests(refresh, dialog, clock) {
  let active;
  let timer;
  let due;
  let clockOffset;
  let blockedUntil = 0;
  let penalty = 0;
  const now = () => clock.performance.now();
  const drift = () => clock.Date.now() - now();
  const slept = start => Math.abs(drift() - start) > 1_000;
  const ready = () => document.hasFocus() && !document.hidden && !dialog.open;

  function throttle(request, response) {
    request.throttled = true;
    penalty = Math.min(60, penalty * 2 || 2);
    const retry = response.headers.get('Retry-After');
    const start = Date.parse(response.headers.get('Date')) || clock.Date.now();
    const delay = /^\d+$/.test(retry) ? Number(retry) * 1000 : Date.parse(retry) - start;
    blockedUntil = now() + Math.max(penalty * 1000, Number.isFinite(delay) ? delay : 0);
  }

  function checkClock() {
    if (slept(clockOffset)) resume();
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
    const delay = Math.max(0, deadline - now());
    timer = clock.setTimeout(resume, Math.min(delay, 2_147_483_647));
  }

  function resume() {
    if (now() < blockedUntil) return schedule(blockedUntil);
    if (ready()) return refresh();
    window.addEventListener('focus', resume);
    document.addEventListener('visibilitychange', resume);
    dialog.addEventListener('close', resume);
  }

  function begin(kind) {
    cancel();
    const controller = new AbortController();
    function pageSignal() {
      clock.clearTimeout(timer);
      timer = clock.setTimeout(() => controller.abort(), requestTimeoutMillis);
      return controller.signal;
    }
    const current = () => controller === active?.controller;
    const readable = () => current() && (kind !== REFRESH || ready());
    active = { kind, controller, pageSignal, current, readable, started: drift(), throttled: now() < blockedUntil };
    return active;
  }

  function watchClock() {
    if (slept(clockOffset)) return resume();
    timer = clock.setTimeout(watchClock, intervalMillis);
  }

  // Appends keep the original refresh deadline. Deep lists only resync time after sleep.
  // Failed reads retry on the next cycle, respecting server backoff even on focus.
  function finish(request, outcome, paused) {
    clock.clearTimeout(timer);
    active = null;
    if (!outcome || slept(request.started)) return resume();
    if (outcome === 'complete') penalty = 0;
    if (request.kind !== APPEND) due = now() + intervalMillis;
    clockOffset = drift();
    window.addEventListener('focus', checkClock);
    if (paused && outcome === 'complete') watchClock();
    else schedule(Math.max(due, blockedUntil));
  }

  function pauseForEdit() {
    if (active?.kind !== REFRESH) return;
    cancel();
    dialog.addEventListener('close', resume);
  }

  return { begin, finish, cancel, pauseForEdit, throttle };
}
