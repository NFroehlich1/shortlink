import { check, waitFor } from './browserAssertions.js';

const root = typeof window === 'undefined' ? '../../../main/resources/static/' : '/';
const { requestTimeoutMillis } = await import(root + 'core/http.js');
const { PageReadError } = await import(root + 'features/links/linkApi.js');
const { createPageFeedback } = await import(root + 'features/links/pageFeedback.js');
const { ServerClock } = await import(root + 'features/links/linkDeadlines.js');
const { INITIAL, APPEND, REFRESH, COMPLETE, BLOCKED, FAILED, LinkPages, createCooldown, createPageRequests } = await import(root + 'features/links/pageRequests.js');

function databaseSample(timestamp, start, received) {
  return { timestamp, start, received, precisionMillis: 1 };
}

function testServerClock() {
  const server = new ServerClock();
  server.observe(databaseSample(7_000, 0, 6_000));
  check(server.estimate(6_000) === 10_000, 'first clock estimate');
  server.observe(databaseSample(7_100, 6_000, 6_200));
  check(server.estimate(6_200) === 7_250, 'narrow offset bounds');
  server.observe(databaseSample(12_000, 6_200, 12_200));
  check(server.estimate(12_200) === 13_250, 'reject wider bounds');
  server.observe(databaseSample(90_100, 12_200, 12_400));
  server.observe(databaseSample(40_000, 12_000, 12_600));
  check(server.estimate(12_600) === 90_400, 'ignore late response');
  server.observe(databaseSample(40_000, 12_600, 12_800));
  check(server.estimate(12_800) === 40_100, 'allow clock correction');

  const legacy = new ServerClock();
  legacy.observe({ timestamp: 1_000, start: 0, received: 0, precisionMillis: 1_000 });
  check(legacy.estimate(0) === 1_500, 'HTTP Date spans a full second');
  legacy.observe(databaseSample(1_200, 1, 1));
  check(legacy.estimate(1) === 1_200, 'database precision narrows the legacy interval');

  const fractional = new ServerClock();
  fractional.observe(databaseSample(1_000, 0, 0.25));
  fractional.observe(databaseSample(1_001, 0.5, 0.75));
  check(fractional.estimate(1.5) === 1_002, 'intersect the full millisecond intervals');
  fractional.observe(databaseSample(999, 1.5, 1.5));
  check(fractional.estimate(1.5) === 999, 'a disjoint interval corrects the clock');
}

async function testUniqueRows() {
  const pages = new LinkPages();
  const request = { kind: REFRESH, readable: () => true };
  const first = { code: 'first' };
  const second = { code: 'second' };
  pages.commit(REFRESH, { depth: 3, links: [first] });

  async function expectDuplicate(before, read) {
    try {
      await pages.read(request, before, read);
    } catch (error) {
      if (error instanceof PageReadError) return;
      throw error;
    }
    throw new Error('accepted duplicate row');
  }

  await expectDuplicate(null, () => ({ links: [first, first] }));
  await expectDuplicate(null, cursor => ({ links: [first], next: cursor ? null : first.code }));
  request.kind = APPEND;
  await expectDuplicate(first.code, () => ({ links: [first] }));
  check(!pages.paused, 'invalid page did not change depth');
  const result = await pages.read(request, first.code, () => ({ links: [second] }));
  pages.commit(APPEND, result);
  check(pages.paused, 'pause after fourth page');
}

function testRefreshWarnings() {
  const notice = { dataset: {} };
  const more = {};
  const feedback = createPageFeedback(notice, more, () => {}, () => '');
  feedback.failed(INITIAL, null, false);
  const original = notice.textContent;
  feedback.clockChanged();
  check(original && notice.textContent === original && !more.hidden, 'initial failure survives a clock update');
  feedback.loaded(REFRESH, null);
  check(!notice.textContent, 'successful first page clears initial failure');
  feedback.failed(REFRESH, null, false);
  feedback.loaded(APPEND, 'next');
  check(notice.textContent.includes('stale'), 'append preserves warning');
  feedback.failed(APPEND, 'next', false);
  check(notice.textContent === 'Couldn’t load your links. Results may be stale. Couldn’t load older links.',
    'distinguish failed refresh and append');
  check(more.textContent === 'Retry older links', 'identify the retry target');
  feedback.loaded(REFRESH, 'moved');
  check(notice.textContent === 'Couldn’t load older links.' && more.textContent === 'Retry older links',
    'only refresh recovered');
  feedback.loaded(APPEND, null);
  check(!notice.textContent && more.hidden, 'append recovered');
}

testServerClock();
await testUniqueRows();
testRefreshWarnings();

// All current scenarios need only a handful of callbacks per simulated time step.
const maxCallbacksPerAdvance = 1_000;

export function createTestClock() {
  let now = 0;
  let wall = 0;
  const timers = new Map();
  let nextId = 0;
  const clock = {
    performance: { now: () => now },
    sleep(ms) { wall += ms; },
    Date: { now: () => now + wall },
    setTimeout(run, delay) {
      const id = ++nextId;
      timers.set(id, { run, due: now + delay });
      return id;
    },
    clearTimeout(id) { timers.delete(id); }
  };
  const callbacks = () => Array.from(timers.values(), timer => timer.run);
  const wait = run => {
    const matches = [...timers.values()].filter(timer => timer.run === run);
    check(matches.length === 1, 'expected one pending timer for this callback');
    return matches[0].due - now;
  };
  function* dueCallbacks(ms) {
    const end = now + ms;
    let executed = 0;
    while (timers.size) {
      const [id, { run, due }] = [...timers].sort((a, b) => a[1].due - b[1].due)[0];
      if (due > end) break;
      if (executed >= maxCallbacksPerAdvance) {
        throw new Error('Timer limit after ' + executed + ' callbacks at ' + now +
          ' ms, pending: ' + timers.size + ', next: ' + (run.name || id) + ' at ' + due + ' ms');
      }
      executed++;
      timers.delete(id);
      now = Math.max(now, due);
      yield run;
    }
    now = Math.max(now, end);
  }

  // Synchronous work such as simulated network transit must finish before returning.
  function advance(ms) {
    const pending = [];
    for (const run of dueCallbacks(ms)) {
      const result = run();
      if (result instanceof Promise) pending.push(result);
    }
    return pending;
  }

  // Yield a real task so even chained promise reactions finish before the next timer.
  async function advanceAsync(ms) {
    const pending = [];
    for (const run of dueCallbacks(ms)) {
      // Attach immediately, but let later timers run before awaiting their dependents.
      const result = run();
      if (result instanceof Promise) pending.push(Promise.allSettled([result]));
      await new Promise(resolve => setTimeout(resolve, 0));
    }
    for (const completion of pending) {
      const [result] = await waitFor(completion, 'timer callback at ' + now + ' ms');
      if (result.status === 'rejected') throw result.reason;
    }
  }
  return { clock, timers, callbacks, wait, advance, advanceAsync };
}

async function testTimerTasks() {
  const { clock, advanceAsync } = createTestClock();
  let fired = false;
  clock.setTimeout(async () => {
    await Promise.resolve();
    await Promise.resolve();
    clock.clearTimeout(second);
  }, 1);
  const second = clock.setTimeout(() => { fired = true; }, 1);
  await advanceAsync(2);
  check(!fired && clock.performance.now() === 2, 'microtasks can cancel the next due timer');

  const failure = new Error('timer failure');
  clock.setTimeout(async () => { throw failure; }, 0);
  check(await advanceAsync(0).catch(error => error) === failure, 'propagate asynchronous timer failures');
}

function testRunawayTimer() {
  const { clock, advance } = createTestClock();
  function repeat() { clock.setTimeout(repeat, 0); }
  clock.setTimeout(repeat, 12);
  try {
    advance(20);
  } catch (error) {
    check(error.message.includes('at 12 ms, pending: 1, next: repeat'), 'report runaway timer and simulated time');
    return;
  }
  throw new Error('zero-delay loop did not fail');
}

function testIndependentTimers() {
  const { clock, advance, timers } = createTestClock();
  let calls = 0;
  const run = () => calls++;
  const first = clock.setTimeout(run, 10);
  clock.setTimeout(run, 20);
  check(timers.size === 2, 'same callback has two timers');
  clock.clearTimeout(first);
  advance(20);
  check(calls === 1, 'cancel only the first timer');
  clock.setTimeout(() => advance(50), 10);
  advance(20);
  check(clock.performance.now() === 80, 'nested work cannot rewind time');
}

testIndependentTimers();
testRunawayTimer();
await testTimerTasks();

async function testCooldownConfirmation() {
  const { clock, advance } = createTestClock();
  const epoch = Date.UTC(2026, 0, 1);
  const headers = { Date: new Date(epoch).toUTCString(), 'Retry-After': '300' };
  let attempts = 0;
  const readTime = async () => ++attempts === 1 ? NaN : epoch + 301_000;
  const offset = () => clock.Date.now() - clock.performance.now();
  const cooldown = createCooldown(clock.performance.now, offset, readTime);
  cooldown.throttle({}, new Response(null, { status: 429, headers }));
  clock.sleep(301_000);
  let confirmations = 0;
  const confirmed = () => confirmations++;
  await cooldown.confirm(confirmed);
  await cooldown.confirm(confirmed);
  check(attempts === 1 && cooldown.remaining() > 0, 'failed confirmation limits repeat checks');
  advance(requestTimeoutMillis);
  await cooldown.confirm(confirmed);
  check(confirmations === 1 && cooldown.remaining() <= 0, 'retry confirmation without a second clock jump');
}

await testCooldownConfirmation();

class TestEvents {
  #listeners = new Map();

  addEventListener(name, callback) {
    if (!this.#listeners.has(name)) this.#listeners.set(name, new Set());
    this.#listeners.get(name).add(callback);
  }

  removeEventListener(name, callback) {
    this.#listeners.get(name)?.delete(callback);
  }

  async dispatch(name) {
    const listeners = this.#listeners.get(name) ?? [];
    await Promise.all([...listeners].map(callback => callback()));
  }
}

function focusedView() {
  const view = new TestEvents();
  view.document = Object.assign(new TestEvents(), { hasFocus: () => true });
  return view;
}

async function testLongRetryAfter(seconds, retryAfter) {
  const label = 'Retry-After ' + (retryAfter || '(empty)') + ', expected ' + seconds + ' s: ';
  const { clock, advanceAsync, timers } = createTestClock();
  let reads = 0;
  const requests = createPageRequests(() => reads++, new TestEvents(), clock, focusedView());
  const request = requests.begin(REFRESH);
  const headers = { Date: 'Thu, 01 Jan 2026 00:00:00 GMT', 'Retry-After': retryAfter };
  requests.throttle(request, new Response(null, { status: 429, headers }));
  requests.finish(request, FAILED);
  check([...timers.values()].every(timer => timer.due <= 2_147_483_647), label + 'timer fits a browser delay');
  await advanceAsync(299_999);
  const manual = requests.begin(APPEND);
  check(manual.throttled, label + 'manual reads obey the same cooldown');
  requests.finish(manual, BLOCKED);
  await advanceAsync(seconds * 1000 - 300_000);
  check(!reads, label + 'no read before the full Retry-After delay');
  await advanceAsync(1);
  check(reads === 1, label + 'exactly one read at the server deadline');
  requests.cancel();
}

await testLongRetryAfter(300, '');
await testLongRetryAfter(300, '1.5');
await testLongRetryAfter(600, '600');
await testLongRetryAfter(600, 'Thu, 01 Jan 2026 00:10:00 GMT');
await testLongRetryAfter(2_147_484, '2147484');

async function testWakeDuringEdit() {
  const { clock, advance, timers } = createTestClock();
  const dialog = new TestEvents();
  const view = focusedView();
  const epoch = Date.UTC(2026, 0, 1);
  let confirmations = 0;
  let reads = 0;
  const readTime = async () => {
    confirmations++;
    return epoch + clock.Date.now();
  };
  const requests = createPageRequests(() => reads++, dialog, clock, view, readTime);
  function startCooldown() {
    const request = requests.begin(REFRESH);
    const headers = { Date: new Date(epoch + clock.Date.now()).toUTCString(), 'Retry-After': '300' };
    requests.throttle(request, new Response(null, { status: 429, headers }));
    requests.finish(request, FAILED);
    dialog.open = true;
  }

  startCooldown();
  clock.sleep(240_000);
  await view.dispatch('focus');
  await view.document.dispatch('visibilitychange');
  check(!confirmations && !reads, 'no time probe while editing');
  dialog.open = false;
  await dialog.dispatch('close');
  check(confirmations === 1, 'dialog close alone confirms sleep');
  await view.dispatch('focus');
  check(confirmations === 1, 'focus after close does not repeat confirmation');
  advance(60_999);
  check(!reads, 'dialog close respects the remaining server cooldown');
  advance(1);
  check(reads === 1, 'refresh at the confirmed deadline');

  startCooldown();
  clock.sleep(301_000);
  requests.cancel();
  dialog.open = false;
  await dialog.dispatch('close');
  check(confirmations === 1 && !timers.size, 'closing a cancelled dialog cannot restart work');
}

async function testWakeAfterFailure(paused) {
  const { clock, advance } = createTestClock();
  const view = focusedView();
  let reads = 0;
  const requests = createPageRequests(() => reads++, new TestEvents(), clock, view);
  requests.finish(requests.begin(REFRESH), FAILED, paused);
  clock.sleep(30_000);
  await view.dispatch('focus');
  advance(29_999);
  check(!reads, 'failure recovery respects the remaining backoff');
  advance(1);
  check(reads === 1, 'sleep counts toward recovery after a failed refresh');

  requests.finish(requests.begin(REFRESH), FAILED, paused);
  clock.sleep(120_000);
  await view.document.dispatch('visibilitychange');
  await view.dispatch('focus');
  advance(0);
  check(reads === 2, 'resume an overdue retry only once');
  requests.cancel();
}

await testWakeDuringEdit();
await testWakeAfterFailure(false);
await testWakeAfterFailure(true);

function testRequestOwnership() {
  const { clock, advance } = createTestClock();
  const requests = createPageRequests(() => {}, new TestEvents(), clock, focusedView());
  const expired = requests.begin(APPEND);
  expired.pageSignal();
  advance(requestTimeoutMillis);
  check(expired.current() && !expired.readable(), 'timeout keeps ownership but rejects late data');
  const superseded = requests.begin(REFRESH);
  const pending = superseded.pageSignal();
  const append = requests.begin(APPEND);
  check(pending.aborted, 'append cancels refresh');
  requests.finish(superseded, FAILED);
  check(append.readable(), 'late completion keeps the newer request');
  requests.cancel();
}

function testAppendRecovery() {
  const { clock, advance } = createTestClock();
  let reads = 0;
  const requests = createPageRequests(() => reads++, new TestEvents(), clock, focusedView());
  requests.finish(requests.begin(APPEND), FAILED);
  advance(10_000);
  requests.finish(requests.begin(APPEND), COMPLETE);
  advance(49_999);
  check(!reads, 'successful retry keeps recovery delay');
  advance(1);
  check(reads === 1, 'refresh at deadline');
  requests.cancel();
}

function testThrottledRecovery(kind) {
  const { clock, advance } = createTestClock();
  let reads = 0;
  const requests = createPageRequests(() => reads++, new TestEvents(), clock, focusedView());
  requests.finish(requests.begin(INITIAL), COMPLETE);
  const request = requests.begin(kind);
  requests.throttle(request, new Response(null, { status: 429 }));
  requests.finish(request, FAILED);
  advance(1_999);
  check(!reads, kind + ' respects the full cooldown');
  advance(1);
  check(reads === 1, kind + ' recovers at two seconds without the polling delay');
  requests.cancel();
}

function testMissingHeader() {
  const { clock, advance } = createTestClock();
  const cooldown = createCooldown(clock.performance.now, () => 0, async () => NaN);
  const response = new Response(null, { status: 429 });
  cooldown.throttle({}, response);
  check(cooldown.remaining() === 2_000, 'absent Retry-After starts at two seconds');
  advance(2_000);
  cooldown.throttle({}, response);
  check(cooldown.remaining() === 4_000, 'repeated throttling doubles the penalty');
}

function testMissingServerDate() {
  const { clock, advance } = createTestClock();
  const requests = createPageRequests(() => {}, new TestEvents(), clock, focusedView());
  const headers = { 'Retry-After': 'Thu, 01 Jan 2026 00:01:00 GMT' };
  requests.throttle(requests.begin(REFRESH), new Response(null, { status: 429, headers }));
  advance(299_999);
  check(requests.begin(APPEND).throttled, 'absolute delay without Date requires five minutes');
  advance(1);
  check(!requests.begin(REFRESH).throttled, 'fallback ends after five minutes');
  requests.cancel();
}

function throttledView(readTime) {
  const { clock, advance } = createTestClock();
  const view = focusedView();
  let reads = 0;
  const requests = createPageRequests(() => reads++, new TestEvents(), clock, view, readTime);
  const headers = { Date: 'Thu, 01 Jan 2026 00:00:00 GMT', 'Retry-After': '300' };
  const request = requests.begin(REFRESH);
  requests.throttle(request, new Response(null, { status: 429, headers }));
  requests.finish(request, FAILED);
  return { clock, advance, view, requests, reads: () => reads };
}

async function testClockAdjustment() {
  let serverTime = Date.UTC(2026, 0, 1);
  const { clock, advance, view, requests, reads } = throttledView(async () => serverTime);
  clock.sleep(360_000);
  await view.dispatch('focus');
  const premature = requests.begin(APPEND);
  check(premature.throttled, 'a forward clock adjustment cannot release the cooldown');
  requests.finish(premature, BLOCKED);
  clock.sleep(240_000);
  serverTime += 240_000;
  await view.dispatch('focus');
  advance(60_999);
  check(!reads(), 'allow for the full uncertainty of a whole-second HTTP Date');
  advance(1);
  check(reads() === 1, 'sleep counts toward cooldown');
  requests.cancel();
}

async function testSleepPastDeadline() {
  const { clock, advance, view, requests, reads } = throttledView(async () => Date.UTC(2026, 0, 1) + 301_000);
  clock.sleep(301_000);
  await view.document.dispatch('visibilitychange');
  await view.dispatch('focus');
  advance(0);
  check(reads() === 1, 'one refresh after sleeping through the whole cooldown');
  requests.cancel();
}

async function testOfflineRecovery() {
  let attempts = 0;
  const { clock, advance, view, requests, reads } = throttledView(async () => {
    attempts++;
    throw new Error('offline');
  });
  clock.sleep(301_000);
  await view.dispatch('focus');
  for (const kind of [APPEND, INITIAL, REFRESH]) {
    const click = requests.begin(kind);
    check(click.throttled, 'blocked while confirmation retry is pending');
    requests.finish(click, BLOCKED);
  }
  advance(requestTimeoutMillis - 1);
  check(attempts === 1, 'blocked actions cannot advance the retry');
  const pending = advance(1);
  check(pending.length === 1, 'one confirmation scheduled without focus');
  const confirmed = await waitFor(pending[0], 'offline cooldown confirmation');
  check(!confirmed && attempts === 2, 'failed retry leaves the cooldown in place');
  advance(300_000 - requestTimeoutMillis - 1);
  check(!reads() && attempts === 2, 'failed confirmation keeps the monotonic deadline');
  advance(1);
  check(reads() === 1, 'fallback deadline still fires');
  requests.cancel();
}

async function testCancelledProbe() {
  const deferred = Promise.withResolvers();
  let started = false;
  const { clock, advance, view, requests, reads } = throttledView(() => {
    started = true;
    return deferred.promise;
  });
  clock.sleep(301_000);
  const pending = view.dispatch('focus');
  check(started, 'confirmation started before the library closed');
  requests.cancel();
  deferred.resolve(Date.UTC(2026, 0, 1) + 301_000);
  await pending;
  await view.dispatch('focus');
  await view.document.dispatch('visibilitychange');
  advance(300_000);
  check(!reads(), 'late confirmation cannot restart a closed library');
}

testRequestOwnership();
testAppendRecovery();
testMissingHeader();
for (const kind of [INITIAL, REFRESH, APPEND]) testThrottledRecovery(kind);
testMissingServerDate();
await testLongRetryAfter(300, '9'.repeat(400));
await testClockAdjustment();
await testSleepPastDeadline();
await testOfflineRecovery();
await testCancelledProbe();
