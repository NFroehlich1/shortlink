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
  #shown = 0;
  #codes = new Set();

  get paused() {
    return this.#shown > livePageLimit;
  }

  commit(kind, { depth, links }) {
    this.#shown = depth;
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
    const targetDepth = this.paused ? 1 : this.#shown;
    let depth = before ? this.#shown + 1 : 1;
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

// One timer per list. Page timeouts replace polling until the request finishes.
export function createPageRequests(refresh, dialog, clock, view = window, serverTime = readServerTime) {
  const { document } = view;
  let active;
  let timer;
  let refreshRemaining = () => 0;
  let recovering = false;
  let clockOffset;
  let cooldownUntil = 0;
  let serverDeadline;
  let cooldownOffset;
  let confirmation;
  let penalty = 0;
  const now = () => clock.performance.now();
  const cooldownRemaining = () => cooldownUntil - now();
  const drift = () => clock.Date.now() - now();
  const slept = start => Math.abs(drift() - start) > 1_000;
  const ready = () => document.hasFocus() && !document.hidden && !dialog.open;

  // Ordinary polling can catch up after sleep. Rate limits use a separate monotonic deadline.
  function countdown(delay) {
    const started = now();
    const wall = clock.Date.now();
    return () => delay - Math.max(now() - started, clock.Date.now() - wall);
  }

  function throttle(request, response) {
    request.throttled = true;
    penalty = Math.min(60, penalty * 2 || 2);
    const retry = response.headers.get('Retry-After');
    const serverDate = Date.parse(response.headers.get('Date'));
    const start = Number.isFinite(serverDate) ? serverDate : clock.Date.now();
    const delay = /^\d+$/.test(retry) ? Number(retry) * 1000 : Date.parse(retry) - start;
    const retryMillis = Math.min(delay || 0, maxRetryMillis);
    const duration = Math.max(penalty * 1000, retryMillis);
    cooldownUntil = now() + duration;
    serverDeadline = serverDate + duration;
    cooldownOffset = drift();
  }

  // Device time alone cannot distinguish a suspended clock from a manual adjustment.
  async function checkCooldown() {
    if (!ready() || !slept(cooldownOffset) || !Number.isFinite(serverDeadline)) return;
    if (confirmation || cooldownRemaining() <= 0) return;
    cooldownOffset = drift();
    const reading = serverTime();
    confirmation = reading;
    const timestamp = await reading.catch(() => NaN);
    if (confirmation !== reading) return;
    confirmation = null;
    if (Number.isFinite(timestamp)) {
      cooldownUntil = Math.min(cooldownUntil, now() + serverDeadline - timestamp);
      schedule();
    }
  }

  function checkClock() {
    if (slept(clockOffset)) resume();
  }

  function cancel() {
    confirmation = null;
    active?.controller.abort();
    active = null;
    clock.clearTimeout(timer);
    view.removeEventListener('focus', checkClock);
    document.removeEventListener('visibilitychange', checkClock);
    view.removeEventListener('focus', checkCooldown);
    document.removeEventListener('visibilitychange', checkCooldown);
    view.removeEventListener('focus', resume);
    document.removeEventListener('visibilitychange', resume);
    dialog.removeEventListener('close', resume);
  }

  function schedule() {
    const cooldown = cooldownRemaining();
    if (cooldown > 0) {
      view.addEventListener('focus', checkCooldown);
      document.addEventListener('visibilitychange', checkCooldown);
    }
    clock.clearTimeout(timer);
    const delay = Math.max(0, refreshRemaining(), cooldown);
    timer = clock.setTimeout(resume, delay);
  }

  function resume() {
    if (cooldownRemaining() > 0) return schedule();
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
    active = { kind, controller, pageSignal, current, readable, started: drift(), throttled: cooldownRemaining() > 0 };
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
      refreshRemaining = countdown(intervalMillis);
      recovering = request.kind === APPEND;
    }
    if (outcome === COMPLETE) {
      penalty = 0;
      clockOffset = drift();
      view.addEventListener('focus', checkClock);
      document.addEventListener('visibilitychange', checkClock);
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

  return { begin, finish, cancel, pauseForEdit, throttle };
}
