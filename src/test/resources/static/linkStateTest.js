const root = typeof window === 'undefined' ? '../../../main/resources/static/' : '/';
const { ServerClock } = await import(root + 'features/links/linkDeadlines.js');
const { APPEND, REFRESH, COMPLETE, BLOCKED, FAILED, LinkPages, createPageRequests } = await import(root + 'features/links/pageRequests.js');

function check(ok, reason) {
  if (!ok) throw new Error(reason);
}

function testServerClock() {
  const server = new ServerClock();
  server.observe(7_000, 0, 6_000);
  check(server.estimate(6_000) === 10_000, 'first clock estimate');
  server.observe(7_100, 6_000, 6_200);
  check(server.estimate(6_200) === 7_250, 'narrow offset bounds');
  server.observe(12_000, 6_200, 12_200);
  check(server.estimate(12_200) === 13_250, 'reject wider bounds');
  server.observe(90_100, 12_200, 12_400);
  server.observe(40_000, 12_000, 12_600);
  check(server.estimate(12_600) === 90_400, 'ignore late response');
  server.observe(40_000, 12_600, 12_800);
  check(server.estimate(12_800) === 40_100, 'allow clock correction');
}

testServerClock();
const pages = new LinkPages();
pages.commit(APPEND, { depth: 3 });
pages.failed(APPEND, 'retry');
pages.commit(REFRESH, { depth: 3, next: 'next' });
check(!pages.paused && pages.appendError === 'retry', 'retry remains available');
pages.commit(APPEND, { depth: 4 });
check(pages.paused && !pages.appendError, 'pause after fourth page');

export function createTestClock() {
  let now = 0;
  let wall = 0;
  const timers = new Map();
  const clock = {
    performance: { now: () => now },
    sleep(ms) { wall += ms; },
    Date: { now: () => now + wall },
    setTimeout(run, delay) {
      timers.set(run, now + delay);
      return run;
    },
    clearTimeout(run) { timers.delete(run); }
  };
  const wait = run => timers.get(run) - now;
  function advance(ms) {
    const end = now + ms;
    while (timers.size) {
      const [run, due] = [...timers].sort((a, b) => a[1] - b[1])[0];
      if (due > end) break;
      timers.delete(run);
      now = due;
      run();
    }
    now = end;
  }
  return { clock, timers, wait, advance };
}

function testRequests() {
  const { clock, advance } = createTestClock();
  const events = { addEventListener() {}, removeEventListener() {} };
  const view = { ...events, document: { ...events, hasFocus: () => true } };
  let reads = 0;
  const requests = createPageRequests(() => reads++, events, clock, view);
  const pending = requests.begin(REFRESH).pageSignal();
  const append = requests.begin(APPEND);
  check(pending.aborted, 'append cancels refresh');
  requests.finish(append, FAILED);
  advance(10_000);
  requests.finish(requests.begin(APPEND), COMPLETE);
  advance(49_999);
  check(!reads, 'successful retry keeps recovery delay');
  advance(1);
  check(reads === 1, 'refresh at deadline');
  const refresh = requests.begin(REFRESH);
  requests.throttle(refresh, new Response(null, { headers: { 'Retry-After': '9'.repeat(400) } }));
  requests.finish(refresh, FAILED);
  advance(299_000);
  const blocked = requests.begin(APPEND);
  check(blocked.throttled, 'blocked click');
  requests.finish(blocked, BLOCKED);
  advance(1_000);
  check(reads === 2, 'bounded cooldown');
  requests.cancel();
}

testRequests();
