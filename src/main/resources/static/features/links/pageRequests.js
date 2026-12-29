import { requestTimeoutMillis } from '../../core/http.js';

const intervalMillis = 60_000;
const maxRetryMillis = 5 * intervalMillis;
export const INITIAL = 'initial';
export const APPEND = 'append';
export const REFRESH = 'refresh';
export const COMPLETE = 'complete';
export const BLOCKED = 'blocked';
export const FAILED = 'failed';

const livePageLimit = 3;

export class LinkPages {
  #shown = 0;
  #appendError = '';

  get paused() {
    return this.#shown > livePageLimit;
  }

  get appendError() {
    return this.#appendError;
  }

  failed(kind, message) {
    if (kind === APPEND) this.#appendError = message;
  }

  commit(kind, { depth, next }) {
    this.#shown = depth;
    if (kind !== REFRESH || !next) this.#appendError = '';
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

// One timer per list. Page timeouts replace polling until the request finishes.
export function createPageRequests(refresh, dialog, clock, view = window) {
  const { document } = view;
  let active;
  let timer;
  let refreshDue = 0;
  let recovering = false;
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
    const retryMillis = Math.min(delay || 0, maxRetryMillis);
    blockedUntil = now() + Math.max(penalty * 1000, retryMillis);
  }

  function checkClock() {
    if (slept(clockOffset)) resume();
  }

  function cancel() {
    active?.controller.abort();
    active = null;
    clock.clearTimeout(timer);
    view.removeEventListener('focus', checkClock);
    view.removeEventListener('focus', resume);
    document.removeEventListener('visibilitychange', resume);
    dialog.removeEventListener('close', resume);
  }

  function schedule() {
    const deadline = Math.max(refreshDue, blockedUntil);
    clock.clearTimeout(timer);
    const delay = Math.max(0, deadline - now());
    timer = clock.setTimeout(resume, delay);
  }

  function resume() {
    if (now() < blockedUntil) return schedule();
    if (ready()) return refresh();
    view.addEventListener('focus', resume);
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

  function finish(request, outcome, paused) {
    clock.clearTimeout(timer);
    active = null;
    if (!outcome || (outcome === COMPLETE && slept(request.started))) return resume();
    if (outcome === BLOCKED) return schedule();
    // Keep the first recovery deadline across manual retries, including success.
    if (request.kind !== APPEND || (!recovering && outcome === FAILED)) {
      refreshDue = now() + intervalMillis;
      recovering = request.kind === APPEND;
    }
    if (outcome === COMPLETE) {
      penalty = 0;
      clockOffset = drift();
      view.addEventListener('focus', checkClock);
      if (paused) {
        recovering = false;
        return watchClock();
      }
    }
    schedule();
  }

  function pauseForEdit() {
    if (active?.kind !== REFRESH) return;
    cancel();
    dialog.addEventListener('close', resume);
  }

  return { begin, finish, cancel, pauseForEdit, throttle };
}
