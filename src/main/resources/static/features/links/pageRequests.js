import { request, requestTimeoutMillis } from '../../core/http.js';
import { PageReadError } from './linkApi.js';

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
  #displayedPageCount = 0;
  #codes = new Set();

  get paused() {
    return this.#displayedPageCount > livePageLimit;
  }

  commit(kind, { depth, links }) {
    this.#displayedPageCount = depth;
    if (kind !== APPEND) this.#codes.clear();
    for (const link of links) this.#codes.add(link.code);
  }

  remove(code) {
    this.#codes.delete(code);
  }

  async read(request, before, fetchPage) {
    const links = [];
    const samples = [];
    const seen = new Set();
    // Paused lists still read one page to resync time after sleep.
    const targetDepth = this.paused ? 1 : this.#displayedPageCount;
    let depth = before ? this.#displayedPageCount + 1 : 1;
    while (request.readable()) {
      const page = await fetchPage(before, request);
      if (!page || !request.readable()) return;
      for (const link of page.links) {
        const alreadyShown = request.kind === APPEND && this.#codes.has(link.code);
        if (alreadyShown || seen.has(link.code)) throw new PageReadError();
        seen.add(link.code);
        links.push(link);
      }
      samples.push(page.sample);
      if (!page.next || depth >= targetDepth) return { links, next: page.next, depth, samples };
      before = page.next;
      depth++;
    }
  }
}

// A static HEAD request avoids spending the owner's API quota to check time after sleep.
async function readServerTime() {
  const response = await request('/', { method: 'HEAD' });
  return response.ok ? Date.parse(response.headers.get('Date')) : NaN;
}

// Only monotonic elapsed time or a fresh server sample may shorten a rate limit.
export function createCooldown(now, drift, readTime) {
  let until = 0;
  let serverDeadline;
  let offset;
  let confirmation;
  let nextAttempt = 0;
  let penaltySeconds = 0;
  const remaining = () => until - now();

  function throttle(request, response) {
    request.throttled = true;
    penaltySeconds = Math.min(60, penaltySeconds * 2 || 2);
    const retry = response.headers.get('Retry-After');
    const serverDate = Date.parse(response.headers.get('Date'));
    let delay = Number(retry) * 1000;
    if (retry && !/^\d+$/.test(retry)) {
      const deadline = Date.parse(retry);
      // An absolute Retry-After is unsafe to compare with an untrusted client clock.
      delay = Number.isFinite(serverDate) ? deadline - serverDate : maxRetryMillis;
    }
    const duration = Math.min(maxRetryMillis, Math.max(penaltySeconds * 1000, delay || 0));
    until = now() + duration;
    serverDeadline = serverDate + duration;
    offset = drift();
    nextAttempt = 0;
  }

  async function confirm(onConfirmed, onFailure) {
    if (remaining() <= 0 || confirmation || now() < nextAttempt) return false;
    if (!Number.isFinite(serverDeadline) || Math.abs(drift() - offset) <= 1_000) return false;
    nextAttempt = now() + requestTimeoutMillis;
    const reading = readTime();
    confirmation = reading;
    const timestamp = await reading.catch(() => NaN);
    if (confirmation !== reading) return false;
    confirmation = null;
    if (!Number.isFinite(timestamp)) {
      onFailure?.();
      return false;
    }
    offset = drift();
    nextAttempt = 0;
    until = Math.min(until, now() + (serverDeadline - timestamp));
    onConfirmed();
    return true;
  }

  function cancelConfirmation() {
    confirmation = null;
  }

  function reset() {
    penaltySeconds = 0;
    until = 0;
    cancelConfirmation();
  }

  return { remaining, throttle, confirm, cancelConfirmation, reset };
}

// Page timeouts replace polling until the request finishes.
export function createPageRequests(refresh, dialog, clock, view = window, serverTime = readServerTime) {
  const { document } = view;
  let active;
  let timer;
  let confirmationRetry;
  let refreshRemaining = () => 0;
  let recovering = false;
  let clockOffset;
  const now = () => clock.performance.now();
  const drift = () => clock.Date.now() - now();
  const slept = start => Math.abs(drift() - start) > 1_000;
  const ready = () => document.hasFocus() && !document.hidden && !dialog.open;

  // Ordinary polling can catch up after sleep. Rate limits use a separate monotonic deadline.
  function countdown(delay) {
    const started = now();
    const wall = clock.Date.now();
    return () => delay - Math.max(now() - started, clock.Date.now() - wall);
  }

  const cooldown = createCooldown(now, drift, serverTime);

  function checkRecovery() {
    if (!ready()) return;
    // Recompute ordinary backoff after sleep. Only the server can shorten a rate limit.
    if (cooldown.remaining() <= 0) return schedule();
    return cooldown.confirm(schedule, () => {
      if (cooldown.remaining() <= requestTimeoutMillis) return;
      clock.clearTimeout(confirmationRetry);
      // Retry once without requiring a second focus event. The original deadline stays armed.
      confirmationRetry = clock.setTimeout(() => {
        if (ready()) cooldown.confirm(schedule);
      }, requestTimeoutMillis);
    });
  }

  function listenForReturn(listener) {
    view.addEventListener('focus', listener);
    document.addEventListener('visibilitychange', listener);
    dialog.addEventListener('close', listener);
  }

  function checkClock() {
    if (slept(clockOffset)) resume();
  }

  function cancel() {
    stopPageWork();
    cooldown.cancelConfirmation();
    clock.clearTimeout(confirmationRetry);
  }

  function stopPageWork() {
    active?.controller.abort();
    active = null;
    clock.clearTimeout(timer);
    for (const listener of [checkClock, checkRecovery, resume]) {
      view.removeEventListener('focus', listener);
      document.removeEventListener('visibilitychange', listener);
      dialog.removeEventListener('close', listener);
    }
  }

  function schedule() {
    const remaining = cooldown.remaining();
    clock.clearTimeout(timer);
    const delay = Math.max(0, refreshRemaining(), remaining);
    timer = clock.setTimeout(resume, delay);
  }

  function resume() {
    if (cooldown.remaining() > 0) return schedule();
    if (ready()) return refresh();
    listenForReturn(resume);
  }

  function begin(kind) {
    // A blocked attempt may replace the page, but the same cooldown and its probe still apply.
    const throttled = cooldown.remaining() > 0;
    if (throttled) stopPageWork();
    else cancel();
    const controller = new AbortController();
    function pageSignal() {
      clock.clearTimeout(timer);
      timer = clock.setTimeout(() => controller.abort(), requestTimeoutMillis);
      return controller.signal;
    }
    const current = () => controller === active?.controller;
    const readable = () => current() && !controller.signal.aborted && (kind !== REFRESH || ready());
    active = { kind, controller, pageSignal, current, readable, started: drift(), throttled };
    return active;
  }

  function watchClock() {
    if (slept(clockOffset)) return resume();
    timer = clock.setTimeout(watchClock, intervalMillis);
  }

  function finish(request, outcome, paused) {
    if (request !== active) return;
    clock.clearTimeout(timer);
    active = null;
    if (!outcome || (outcome === COMPLETE && slept(request.started))) return resume();
    if (outcome !== COMPLETE) listenForReturn(checkRecovery);
    if (outcome === BLOCKED) return schedule();
    // Keep the first recovery deadline across manual retries, including success.
    if (request.kind !== APPEND || (!recovering && outcome === FAILED)) {
      refreshRemaining = countdown(intervalMillis);
      recovering = request.kind === APPEND;
    }
    if (outcome === COMPLETE) {
      cooldown.reset();
      clockOffset = drift();
      listenForReturn(checkClock);
      if (paused) {
        recovering = false;
        return watchClock();
      }
    }
    schedule();
  }

  function pauseForEdit() {
    if (active?.kind !== REFRESH) return false;
    cancel();
    dialog.addEventListener('close', resume);
    return true;
  }

  return { begin, finish, cancel, pauseForEdit, throttle: cooldown.throttle };
}
