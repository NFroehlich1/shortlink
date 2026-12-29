const root = typeof window === 'undefined' ? '../../../main/resources/static/' : '/';
const { ServerClock } = await import(root + 'features/links/linkDeadlines.js');
const { APPEND, REFRESH, LinkPages } = await import(root + 'features/links/pageRequests.js');

function check(ok, reason) {
  if (!ok) throw new Error(reason);
}

function testServerClock() {
  const server = new ServerClock();
  server.observe(7_000, 0, 6_000);
  check(server.estimate(6_000) === 10_000, 'first clock estimate');
  server.observe(7_100, 6_000, 6_200);
  // Offset bounds [1000, 7000] and [900, 1100] overlap at [1000, 1100].
  check(server.estimate(6_200) === 7_250, 'narrow the estimate after asymmetric latency');
  server.observe(12_000, 6_200, 12_200);
  check(server.estimate(12_200) === 13_250, 'retain tighter bounds during slow requests');
  server.observe(90_100, 12_200, 12_400);
  server.observe(40_000, 12_000, 12_600);
  check(server.estimate(12_600) === 90_400, 'discard a late response from an earlier request');
  server.observe(40_000, 12_600, 12_800);
  check(server.estimate(12_800) === 40_100, 'accept a backward correction on a new request');
}

testServerClock();
const pages = new LinkPages();
pages.commit(APPEND, { depth: 3 });
pages.failed(APPEND, 'retry');
pages.commit(REFRESH, { depth: 3, next: 'next' });
check(!pages.paused && pages.appendError === 'retry', 'retry remains available');
pages.commit(APPEND, { depth: 4 });
check(pages.paused && !pages.appendError, 'pause after fourth page');
