const $ = selector => document.querySelector(selector);
const page = document.documentElement;
const submit = $('#shorten [type=submit]');
const expiry = $('#expiry-toggle');
const menu = $('#expiry-menu');
const realFetch = window.fetch;
const alias = $('#custom-code');
const duplicate = $('#duplicate-url');

function enterAlias(value) {
  alias.value = value;
  alias.dispatchEvent(new Event('input'));
}

async function until(test, root = document.body) {
  if (test()) return;
  page.dataset.waiting = test.toString().slice(6);
  await new Promise(resolve => {
    const observer = new MutationObserver(() => {
      if (test()) {
        observer.disconnect();
        resolve();
      }
    });
    observer.observe(root, { attributes: true, childList: true, subtree: true });
  });
  delete page.dataset.waiting;
}
function check(ok, reason) {
  if (!ok) throw new Error(reason);
}
async function restore(path) {
  window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
  history.replaceState(null, '', path);
  window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
  await until(() => !submit.disabled);
}

async function testLinkLibrary() {
  await until(() => !submit.disabled);
  check($('#account').textContent === 'My links', 'callback failed');
  await until(() => !$('#more').hidden || $('#library-message').textContent.includes('Couldn'));
  check($('#links').children.length === 20 && !$('#links').textContent.includes('private=value'), 'first page');
  const legacy = $('#links a[href$="/r/Test0022"]')?.closest('li');
  check(legacy?.querySelector('small').textContent === 'Destination unavailable', 'legacy URL fallback');
  check(legacy.querySelector('.delete').disabled === false, 'legacy link can still be removed');
  check($('#links').textContent.includes('example.org/demo/21'), 'valid neighbors stay visible');
  check(!$('#links').textContent.includes('Hidden sample'), 'duplicate title outside first page');
  $('#more').click();
  await until(() => $('#links').children.length >= 22);
  const codes = Array.from(document.querySelectorAll('#links a'), a => a.textContent);
  check(codes.length === new Set(codes).size && $('#more').hidden, 'no duplicates');
}

async function testOriginRetry() {
  const home = await realFetch('/', { method: 'HEAD', credentials: 'omit', cache: 'no-store' });
  check(home.ok && Number.isFinite(Date.parse(home.headers.get('Date'))), 'server clock available after sleep');
  // A separate module instance starts with an empty origin cache.
  const api = await import('/features/links/linkApi.js?cold');
  const calls = [];
  window.fetch = async path => {
    calls.push(path);
    if (calls.length === 1) return new Response(null, { status: 503 });
    if (calls.length === 2) return new Response(null, { status: 429, headers: { 'Retry-After': '90' } });
    if (path === '/api/config') return Response.json({ publicBaseUrl: 'https://example.org' });
    return Response.json({ links: [], serverTimeMillis: Date.now() });
  };
  try {
    const failure = await api.listLinks().catch(error => error);
    check(failure instanceof api.PageReadError, 'retry missing config');
    const limited = await api.listLinks().catch(error => error);
    check(limited.response?.status === 429 && limited.response.headers.get('Retry-After') === '90', 'origin cooldown');
    let sentAfterConfig = false;
    const response = await api.listLinks(null, 'all', undefined, () => {
      sentAfterConfig = calls.length === 3 && calls.at(-1) === '/api/config';
    });
    check(sentAfterConfig, 'list timing starts after configuration');
    check(response.ok && calls.join() === '/api/config,/api/config,/api/config,/api/links', 'retry config before listing');
  } finally {
    window.fetch = realFetch;
  }
}

async function testStatusFilters() {
  page.dataset.stage = 'link status filters';
  const filters = $('#link-status');
  const select = value => filters.querySelector('[value=' + value + ']');
  const more = $('#more');
  const notice = $('#library-message');
  const rows = $('#links').children;
  const active = select('active');
  active.focus();
  active.click();
  await until(() => !more.hidden);
  check(active.matches(':focus[aria-pressed=true]'), 'selected filter keeps focus');
  check(filters.scrollWidth <= filters.clientWidth && filters.getBoundingClientRect().right <= innerWidth, 'mobile fit');
  const { pageSize } = await import('/features/links/linkApi.js');
  check(rows.length === pageSize && !$('#links .expired'), 'API and browser agree on page size');
  more.focus();
  more.click();
  await until(() => rows.length > 20 && !more.disabled);
  check(rows.length === 22 && !$('#links .expired') && more.hidden && active.matches(':focus'), 'last page');

  const delayed = Promise.withResolvers();
  const started = Promise.withResolvers();
  window.fetch = () => {
    started.resolve();
    return delayed.promise;
  };
  select('expired').click();
  await started.promise;
  window.fetch = realFetch;
  select('expiring-soon').click();
  delayed.resolve(new Response(null, { status: 401 }));
  await until(() => notice.dataset.state === 'empty');
  check(!$('#sign-out').hidden, 'ignore stale 401');
  check(!rows.length && notice.textContent.includes('No links match') && $('#expiry-window').checkVisibility(), 'window');

  check($('#expiry-window').textContent.includes('next 7 days'), 'display the tested 168-hour expiry window');
  window.fetch = async () => new Response(null, { status: 503 });
  select('expired').click();
  await until(() => notice.dataset.state === 'error');
  window.fetch = realFetch;
  more.click();
  await until(() => rows.length);
  check(rows.length === 2 && !$('#links li:not(.expired)') && more.hidden, 'retry expired');
}

async function testFilterClock(createTestClock) {
  const { createLinkLibrary } = await import('/features/links/links.js');
  const scenarios = [
    checkAsymmetricDelay, checkFilteredDeadlines, checkDeletionAndRetry, checkFocusDuringEdits,
    checkRetryAfter, checkSlowPagesAndSleep, checkClockCorrectionAndRenewal, checkAppendAfterStaleRefresh,
    checkTitleEditAtExpiry, checkRefreshDuringEdit, checkPausedWarning, checkTimestamps, checkDuplicatePage,
    checkPagingAfterFailure, checkInvalidDataAndRendering
  ];
  for (const scenario of scenarios) {
    page.dataset.stage = scenario.name;
    const fixture = createClockFixture(createLinkLibrary, createTestClock);
    try {
      await scenario(fixture);
    } finally {
      fixture.close();
    }
  }
}

function createClockFixture(createLinkLibrary, createTestClock) {
  const library = $('#library').cloneNode(true);
  document.body.append(library);
  const find = selector => library.querySelector(selector);
  const more = find('#more');
  const list = find('#links');
  const rows = list.children;
  const notice = find('#library-message');
  const { clock, timers, callbacks, wait, advance } = createTestClock();
  const api = {
    epoch: Date.UTC(2020, 0, 1), data: [], reads: 0,
    outboundMillis: 1_500, inboundMillis: 1_500, interrupt: null, failure: null
  };
  const ui = { library, find, more, list, rows, notice };
  const deadline = ms => new Date(api.epoch + clock.performance.now() + ms);
  const link = (code, lifetime = 120_000) => ({
    code, targetUrl: 'https://example.org/', createdAt: new Date(api.epoch), expiresAt: deadline(lifetime)
  });
  const batch = (count, lifetime) => Array.from({ length: count }, (_, i) => link('code' + i, lifetime));
  const unavailable = new Response(null, { status: 503 });
  async function read(before, status, signal) {
    api.reads++;
    if (api.interrupt) return api.interrupt(signal);
    const serverTimeMillis = api.epoch + clock.performance.now() + api.outboundMillis;
    advance(api.outboundMillis + api.inboundMillis);
    signal.throwIfAborted();
    if (api.failure && before) return api.failure;
    const start = api.data.findIndex(item => item.code === before) + 1;
    const links = api.data.slice(start, start + 20);
    const next = start + 20 < api.data.length ? links.at(-1).code : null;
    return Response.json({ links, next, serverTimeMillis });
  }
  const dialog = document.createElement('dialog');
  ui.dialog = dialog;
  const actions = {
    open(action, item, callbacks) {
      ui.pendingEdit = callbacks;
      if (action === 'delete') callbacks.onRemoved('Deleted');
      else dialog.open = true;
    }
  };
  const view = createLinkLibrary({ actions, onDeleted() {} }, { library, clock, read, dialog });
  async function select(status) {
    find('[value=' + status + ']').click();
    await until(() => !more.disabled, library);
    ui.refresh = callbacks().find(run => [60_000, 300_000].includes(wait(run)));
  }

  async function showTwoPages(count) {
    api.data = batch(count);
    api.data[0].expiresAt = deadline(-1);
    await select('all');
    await more.onclick();
  }

  function close() {
    delete list.replaceChildren;
    view.hide();
    library.remove();
  }

  return {
    api, ui, time: { clock, timers, callbacks, wait, advance },
    select, showTwoPages, deadline, link, batch, unavailable, close
  };
}

async function checkAsymmetricDelay({ api, time, ui, select, link }) {
  const { find } = ui;
  const { advance } = time;
  api.outboundMillis = 6_000;
  api.inboundMillis = 0;
  api.data = [link('delayed', 8_000)];
  await select('all');
  check(find('.copy').disabled, 'first estimate is ahead after a slow outbound request');
  api.outboundMillis = api.inboundMillis = 100;
  await ui.refresh();
  check(!find('.copy').disabled && find('a[href]'), 'accurate sample restores a still-active link');
  advance(1_800);
  check(find('.copy').disabled, 'corrected deadline still expires');
}

async function checkFilteredDeadlines({ api, time, ui, select, link, batch }) {
  const { find, list, rows } = ui;
  const { advance } = time;
  for (const status of ['active', 'expiring-soon']) {
    api.data = status === 'active' ? [link('short', 2_000)] : [];
    await select(status);
    check(!find('li:not([hidden])') && !find('a[href]'), status + ' is empty on arrival');
    api.data = batch(20, 10_000);
    await ui.refresh();
    check(rows.length === 20 && !find('.copy').disabled, 'fast client clock');
    find('.copy').focus();
    const queryRows = list.querySelectorAll.bind(list);
    let scans = 0;
    list.querySelectorAll = selector => {
      scans++;
      return queryRows(selector);
    };
    advance(7_000);
    delete list.querySelectorAll;
    check(scans === 0, 'deadline timer does not rescan the list');
    find('.rename').focus();
    check(!rows[0].checkVisibility() && document.activeElement.value === status, status + ' expiry and focus');
  }
}

async function checkDeletionAndRetry({ api, time, ui, select, link, batch, unavailable }) {
  const { find, rows, more, notice } = ui;
  const { wait, advance } = time;
  api.data = batch(21, 67_000);
  await select('all');
  advance(59_000);
  find('.delete').click();
  await more.onclick();
  check(wait(ui.refresh) === 0 && rows.length === 20, 'overdue after deletion');
  api.data = batch(21);
  api.data[0] = link('new0', 12_000);
  api.failure = unavailable;
  find('.copy').focus();
  await ui.refresh();
  check(wait(ui.refresh) === 60_000 && notice.dataset.state === 'error', 'backoff');
  check(find('.expiry:focus') && find('.copy').disabled && find('.qr').disabled && !find('a[href]'), 'expired');
  api.failure = null;
  const retry = more.onclick();
  check(more.disabled, 'single retry');
  await retry;
  check(rows.length === 21 && rows[0].dataset.code === 'new0', 'retry shifted pages');
}

async function checkFocusDuringEdits({ api, ui, showTwoPages, batch }) {
  const { find, rows, dialog, library } = ui;
  await showTwoPages(21);
  dialog.open = true;
  api.data.push(...batch(81).slice(21));
  await ui.refresh();
  check(rows.length === 21, 'pause editing');
  dialog.open = false;
  dialog.dispatchEvent(new Event('close'));
  await until(() => rows.length === 40, library);
  const row = rows[0];
  find('.rename').focus();
  await ui.refresh();
  check(row === rows[0] && row.matches('.expired') && find('.rename:focus'), 'row focus');
}

async function checkRetryAfter({ api, time, ui, showTwoPages }) {
  const { find, rows, more, library } = ui;
  const { callbacks, wait, advance } = time;
  await showTwoPages(81);
  find('.rename').className = 'button rename';
  find('.rename').focus();
  api.data[0].title = 'Edited';
  advance(52_000);
  const utc = ms => new Date(api.epoch + ms).toUTCString();
  const headers = { Date: utc(0), 'Retry-After': utc(8_000) };
  api.failure = new Response(null, { status: 429, headers });
  api.interrupt = async signal => {
    api.interrupt = null;
    await more.onclick();
    check(signal.aborted, 'append supersedes refresh');
  };
  await ui.refresh();
  api.reads = 0;
  await more.onclick();
  check(!api.reads && rows.length === 40 && wait(ui.refresh) >= 8_000, 'honor Retry-After');
  api.failure = null;
  advance(wait(ui.refresh));
  await until(() => callbacks().includes(ui.refresh), library);
  check(api.reads === 2 && find('.rename:focus'), 'displayed depth');
}

async function checkSlowPagesAndSleep({ api, time, ui, showTwoPages, link, unavailable }) {
  const { find, rows, more, notice } = ui;
  const { clock, callbacks, wait, advance } = time;
  await showTwoPages(81);
  await more.onclick();
  api.failure = unavailable;
  await more.onclick();
  api.failure = null;
  api.reads = 0;
  api.data[59].title = 'Last edited';
  await ui.refresh();
  check(rows[59].textContent.includes('Last edited'), 'three slow pages');
  check(rows.length === 60 && api.reads === 3 && more.textContent === 'Try again', 'failed fourth page');
  api.data[60] = link('last');
  await more.onclick();
  check(rows.length === 80 && notice.textContent.includes('paused'), 'bounded refresh');
  const watcher = callbacks().find(callback => wait(callback) === 60_000);
  api.reads = 0;
  await watcher();
  check(!api.reads, 'no deep polling');
  api.epoch += 120_000;
  clock.sleep(120_000);
  api.interrupt = () => unavailable;
  await watcher();
  check(notice.dataset.state === 'error' && wait(ui.refresh) === 60_000, 'failed clock sync');
  await ui.refresh();
  check(!rows[60].matches('.expired') && notice.textContent.includes('stale'),
    'failed sync cannot distinguish sleep from a local clock change');
  api.interrupt = null;
  api.reads = 0;
  await ui.refresh();
  check(api.reads === 1 && rows.length === 80 && rows[60].matches('.expired'), 'sleep without focus event');
  check(notice.textContent.includes('paused'), 'clear stale clock warning on recovery');

  advance(70_000);
  api.failure = unavailable;
  await more.onclick();
  const message = notice.textContent;
  check(notice.dataset.state === 'error' && wait(ui.refresh) === 60_000, 'backoff after failed fifth page');
  await ui.refresh();
  check(notice.textContent === message && more.textContent === 'Try again', 'clock check preserves append error');
  api.failure = null;
  await more.onclick();
  check(rows.length === 81 && notice.textContent.includes('paused'), 'retry fifth page');
}

async function checkClockCorrectionAndRenewal({ api, time, ui, select, deadline, batch, unavailable }) {
  const { find, more, notice, library } = ui;
  const { clock, timers, callbacks } = time;
  api.data = batch(21, 30_000);
  await select('all');
  async function wake() {
    clock.sleep(31_000);
    window.dispatchEvent(new Event('focus'));
    await until(() => callbacks().includes(ui.refresh), library);
  }
  api.interrupt = () => unavailable;
  await wake();
  check(!find('.copy').disabled && notice.textContent.includes('stale'), 'unconfirmed clock jump');
  api.interrupt = null;
  await ui.refresh();
  check(timers.size === 2 && !find('.copy').disabled, 'clock jump');
  api.epoch += 31_000;
  await wake();
  check(timers.size === 1 && find('.copy').disabled, 'sleep');
  api.epoch -= 2_000;
  await ui.refresh();
  check(find('.copy').disabled, 'late response');
  api.data[0].expiresAt = deadline(7_000);
  await ui.refresh();
  check(!find('.copy').disabled, 'renewal');
  api.failure = unavailable;
  await more.onclick();
  check(!more.hidden && find('.copy').disabled, 'expiry during failed append');

}

async function checkAppendAfterStaleRefresh({ api, ui, select, batch, unavailable }) {
  const { rows, more, notice } = ui;
  api.data = batch(21);
  await select('all');
  api.interrupt = () => unavailable;
  await ui.refresh();
  api.interrupt = null;
  const append = more.onclick();
  check(notice.textContent.includes('stale'), 'keep stale warning during append');
  await append;
  check(rows.length === 21 && notice.textContent.includes('stale'), 'append does not refresh existing rows');
  await ui.refresh();
  check(!notice.textContent.includes('stale'), 'refresh repairs both pages');
}

async function checkTitleEditAtExpiry({ api, time, ui, select, link }) {
  const { find, rows, dialog } = ui;
  const { advance } = time;
  api.data = [link('brief', 5_000)];
  await select('active');
  find('.rename').click();
  advance(2_000);
  ui.pendingEdit.onUpdated(JSON.parse(JSON.stringify({ ...api.data[0], title: 'Saved' })));
  dialog.open = false;
  await Promise.resolve();
  check(rows[0].hidden && document.activeElement.value === 'active', 'focus leaves hidden edited row');
}

async function checkRefreshDuringEdit({ api, ui, select, batch, unavailable }) {
  const { find, more, notice, dialog, library } = ui;
  api.data = batch(1);
  await select('all');
  api.interrupt = () => unavailable;
  await ui.refresh();
  const delayed = Promise.withResolvers();
  api.interrupt = () => delayed.promise;
  const retry = more.onclick();
  check(more.disabled && notice.dataset.state === 'loading', 'retry pending');
  find('.rename').click();
  check(!more.disabled && notice.dataset.state === 'error', 'edit cancels pending retry immediately');
  delayed.resolve(unavailable);
  await retry;
  check(!more.disabled && notice.textContent.includes('stale'), 'late response ignored');
  api.interrupt = null;
  dialog.open = false;
  dialog.dispatchEvent(new Event('close'));
  await until(() => more.hidden, library);
  check(!notice.textContent.includes('stale'), 'refresh resumes after edit');
}

async function checkPausedWarning({ api, ui, select, showTwoPages, unavailable }) {
  const { rows, more, notice } = ui;
  await showTwoPages(81);
  await more.onclick();
  api.interrupt = () => unavailable;
  await ui.refresh();
  api.interrupt = null;
  await more.onclick();
  check(rows.length === 80 && notice.textContent.includes('stale') &&
    notice.textContent.includes('Reselect'), 'stale paused list explains recovery');
  await select('all');
  check(rows.length === 20 && !notice.textContent, 'reselection restores live updates');
}

async function checkTimestamps({ api, time, ui, select, link }) {
  const { find, rows, more } = ui;
  const { advance } = time;
  for (const invalid of [[2026], 2026, '2026', '2026-02-30T00:00:00Z']) {
    for (const field of ['createdAt', 'expiresAt']) {
      api.data = [{ ...link('bad'), [field]: invalid }];
      await select('all');
      check(!rows.length && more.textContent === 'Try again', 'invalid ' + field);
    }
  }
  api.interrupt = () => Response.json({ links: [link('badClock')], serverTimeMillis: 1e30 });
  await more.onclick();
  check(!rows.length && more.textContent === 'Try again', 'invalid server time');
  api.interrupt = null;
  api.data = [{ ...link('good'), createdAt: '2026-01-01T00:00:00.123456Z' }];
  await more.onclick();
  check(rows.length === 1 && more.hidden, 'accept database precision on retry');
  check(find('time').dateTime === '2026-01-01T00:00:00.123Z', 'display uses milliseconds');
  const sample = Date.parse('2026-01-01T00:00:00.999Z');
  const expiring = { ...link('brief'), expiresAt: '2026-01-01T00:00:00.999001Z' };
  api.interrupt = () => Response.json({ links: [expiring], serverTimeMillis: sample });
  await select('active');
  check(!rows[0].hidden, 'do not expire within the sample millisecond');
  advance(1);
  check(rows[0].hidden, 'expire on the next millisecond');
  api.interrupt = () => {
    advance(10_000);
    return Response.json({ links: [expiring], serverTimeMillis: sample });
  };
  await select('active');
  check(!rows.length && more.textContent === 'Try again', 'ignore a late timeout result');
}

async function checkDuplicatePage({ api, ui, select, batch }) {
  const { find, rows, more } = ui;
  api.data = batch(21);
  await select('all');
  const first = rows[0];
  api.interrupt = () => Response.json({ links: [api.data[0]], serverTimeMillis: api.epoch + 300_000 });
  await more.onclick();
  check(rows.length === 20 && rows[0] === first && more.textContent === 'Try again', 'duplicate keeps cursor');
  check(!find('.copy').disabled, 'rejected page cannot advance displayed deadlines');
  api.interrupt = null;
  await more.onclick();
  check(rows.length === 21 && more.hidden, 'retry reads original cursor');
}

async function checkPagingAfterFailure({ api, time, ui, select, batch, unavailable }) {
  const { rows, more, notice, library } = ui;
  const { callbacks, wait, advance } = time;
  api.data = batch(21);
  await select('all');
  api.interrupt = () => unavailable;
  await ui.refresh();
  api.interrupt = null;
  check(notice.dataset.state === 'error' && more.textContent === 'Load more', 'keep cursor after refresh failure');
  advance(59_000);
  api.failure = unavailable;
  await more.onclick();
  check(wait(ui.refresh) === 60_000, 'overdue append waits a full interval on failure');
  for (const remaining of [47_000, 34_000]) {
    advance(10_000);
    await more.onclick();
    check(wait(ui.refresh) === remaining, 'retry does not postpone refresh');
  }
  api.data[0].title = 'From refresh';
  advance(wait(ui.refresh));
  await until(() => callbacks().includes(ui.refresh), library);
  check(rows[0].textContent.includes('From refresh'), 'refresh survives repeated failed appends');
  api.failure = null;
  await more.onclick();
  check(rows.length === 21, 'original cursor still works');
}

async function checkInvalidDataAndRendering(fixture) {
  const original = console.error;
  const diagnostics = [];
  console.error = (...args) => diagnostics.push(args.join(' '));
  try {
    await exerciseDisplayFailures(fixture);
  } finally {
    console.error = original;
  }
  const expected = ['read', 'deadlines', 'deadlines', 'render'].map(stage => 'Link display failed ' + stage + ' Unexpected error');
  check(diagnostics.join() === expected.join(), 'log failure stages without private error messages');
}

async function exerciseDisplayFailures({ api, time, ui, select, link, batch }) {
  const { list, rows, more, notice } = ui;
  const { timers, advance } = time;
  api.data = batch(20);
  api.interrupt = () => { throw new Error('private application state'); };
  await select('all');
  const stopped = () => !rows.length && more.hidden && !timers.size && notice.textContent === 'Cannot display links. Reload the page.';
  check(stopped(), 'unexpected error');
  api.interrupt = () => Response.json({ links: batch(21), serverTimeMillis: api.epoch });
  await select('all');
  check(!rows.length && !more.hidden, 'oversized page');
  api.interrupt = null;
  api.data[0].title = {};
  await select('active');
  check(!rows.length && !more.hidden && notice.dataset.state === 'error', 'invalid response can be retried');
  api.data = [link('valid')];
  list.querySelectorAll = () => { throw new Error('deadline failure'); };
  await more.onclick();
  delete list.querySelectorAll;
  check(stopped() && !more.disabled, 'restore controls and release timers on deadline error');

  await select('active');
  rows[0].querySelector = () => { throw new Error('timer failure'); };
  advance(120_000);
  check(stopped(), 'timer failure removes controls and stops polling');
  api.data = [link('restored')];
  await select('active');
  api.data[0].title = 'Force replacement';
  list.replaceChildren = () => { throw new Error('private error'); };
  await ui.refresh();
  check(stopped(), 'render failure');
}

async function testDashboard() {
  page.dataset.stage = 'monitoring';
  check(!$('#admin-nav').hidden, 'admin navigation');
  check(!document.querySelector('link[href$="/admin.css"]'), 'dashboard CSS loads only on demand');
  $('#admin-nav').click();
  await until(() => $('#active-links') || $('#monitor-status').textContent.includes('unavailable'));
  check(!$('#monitor').hidden && $('#library').hidden && $('#active-links'), 'dashboard loads');
  check(document.querySelector('link[href$="/admin.css"]') && $('#chart svg title')?.textContent.includes('request'),
    'dashboard loads chart labels and its own stylesheet');
  check(Number($('#active-links').textContent) >= 22 && $('#endpoint-rows').textContent.includes('/api/links'),
    'live inventory and request rows');
  check(!$('#readings').textContent.includes('private=value'), 'only aggregate data');
  check($('#monitor-status').textContent.endsWith('every 15s'), 'dashboard states the refresh interval');
  await testMetricBoundaries();
  $('.period [value="15"]').click();
  check($('.period [aria-pressed=true]').value === '15', 'switch traffic period');
  $('#refresh').click();
  await until(() => !$('#refresh').disabled);
  check($('.period [aria-pressed=true]').value === '15', 'preserve period');
}

async function testMetricBoundaries() {
  const { mebibytes } = await import('./features/admin/metrics.js');
  check(mebibytes(1_048_576) === '1' && mebibytes(524_287) === '0' && mebibytes(524_288) === '1', 'heap in rounded MiB');
  const { trafficWindow } = await import('./features/admin/charts.js');
  const timestamp = Date.parse('2026-01-01T12:14:30Z');
  const start = Date.parse('2026-01-01T12:00:00Z');
  const traffic = [start - 1, start, timestamp, timestamp + 1].map(time => ({ time }));
  const period = trafficWindow({ timestamp, traffic }, 15);
  check(period.start === start && period.rows.length === 2 && period.rows[0].time === start
    && period.rows[1].time === timestamp, 'include current minute and exclude out-of-window traffic');
}

async function testLateDashboardResponse() {
  // A delayed response from a view we left must not affect the new view.
  let finishRefresh;
  window.fetch = (url, options) => url === '/api/admin/overview'
    ? new Promise(resolve => { finishRefresh = resolve; }) : realFetch(url, options);
  $('#refresh').click();
  check($('#refresh').getAttribute('aria-busy') === 'true', 'refresh in progress');
  window.fetch = realFetch;
  $('#account').click();
  finishRefresh(new Response(null, { status: 401 }));
  await until(() => $('#links').children.length === 20);
  check($('#monitor').hidden && !$('#readings').children.length && !$('#sign-out').hidden,
    'leaving dashboard discards late refresh');
}

async function testSessionRestore() {
  page.dataset.stage = 'restore';
  let release;
  window.fetch = (url, options) => url === '/api/session'
    ? new Promise(resolve => { release = resolve; }) : realFetch(url, options);
  document.dispatchEvent(new Event('visibilitychange'));
  check(!!release, 'revalidate visible tab');
  window.fetch = realFetch;
  await restore('/');
  release(Response.json({ google: true, remainingSeconds: 0 }));
  await until(() => $('#links').children.length === 20);
  check(!$('#library').hidden && location.hash === '#links', 'owner returning to home');
}

async function testDraftRestore() {
  const draft = 'https://example.org/unsent';
  page.dataset.stage = 'draft';
  sessionStorage.setItem('shortlink-draft', JSON.stringify({ url: draft, customCode: 'saved_draft', validFor: '21h', at: Date.now() }));
  await restore('/?login=success');
  check($('#shorten input').value === draft && !$('#composer').hidden && !sessionStorage.length, 'draft survives login');
  check($('#custom-code').value === 'saved_draft' && !$('#new-alias').hidden, 'alias survives login');
  check(expiry.value === '21h' && expiry.textContent.includes('21 hours'), 'draft expiry survives login');
  check($('#message').textContent.includes('Signed in') && $('#sign-out').textContent === 'Sign out', 'visible signed-in state');
  $('#account').click();
  await until(() => $('#links').children.length === 20);
  $('#new-link').click();
  check($('#library').hidden && !$('#composer').hidden, 'composer');
  await restore('/#new');
  check(!$('#composer').hidden && $('#sign-out').textContent === 'Sign out', 'keep explicit new link view');
}

async function beginDelayedCreation(url) {
  const body = Promise.withResolvers();
  const reading = Promise.withResolvers();
  const response = Response.json({}, { status: 201 });
  response.json = () => {
    reading.resolve();
    return body.promise;
  };
  window.fetch = (path, options) => path === '/api/links' && options.method === 'POST'
    ? Promise.resolve(response) : realFetch(path, options);
  const input = $('#shorten input');
  input.value = url;
  input.dispatchEvent(new Event('input'));
  $('#shorten').requestSubmit();
  await reading.promise;
  window.fetch = realFetch;
  return async code => {
    body.resolve({ code, shortUrl: 'http://localhost:8080/r/' + code });
    // All remaining handlers run as microtasks before the next event loop turn.
    await new Promise(resolve => setTimeout(resolve, 0));
  };
}

async function openNewDraft() {
  $('#account').click();
  await until(() => $('#links').children.length === 20);
  $('#new-link').click();
  check(!submit.disabled && !$('#shorten input').readOnly, 'a new draft can be edited immediately');
}

async function testNewDraftIgnoresLateCreation() {
  page.dataset.stage = 'new draft';
  const finishPrevious = await beginDelayedCreation('https://example.org/previous');
  await openNewDraft();
  await finishPrevious('Old12345');
  check(!submit.disabled && !$('#shorten input').value && $('#result').hidden && !$('#message').textContent,
    'old creation must not change a new draft');
}

async function testOverlappingCreations() {
  page.dataset.stage = 'overlapping drafts';
  const finishFirst = await beginDelayedCreation('https://example.org/first');
  await openNewDraft();
  const finishSecond = await beginDelayedCreation('https://example.org/second');
  await finishFirst('Old12345');
  check(submit.disabled && $('#shorten input').readOnly && $('#result').hidden,
    'old creation must not unlock the second submission');
  await finishSecond('New12345');
  check(!submit.disabled, 'the second response releases the form');
  check(!$('#result').hidden && $('#result a').pathname === '/r/New12345',
    'only the current draft can publish its result');
  await openNewDraft();
}

function testExpirySelection() {
  $('#shorten input').value = 'https://example.org/qr-test';
  page.dataset.stage = 'create';
  check(expiry.value === 'never', 'new links start without expiry');
  expiry.click();
  check(menu.matches(':popover-open') && $('#duration [aria-pressed=true]').value === 'never', 'open current expiry');
  $('#duration [value="7d"]').click();
  check(!menu.matches(':popover-open') && expiry.value === '7d' && expiry.textContent.includes('7 days'), 'quick selection');
  expiry.click();
  $('#duration [value=custom]').click();
  $('#duration input').value = '366';
  $('#duration button[type=submit]').click();
  check(menu.matches(':popover-open') && $('#duration [role=alert]').textContent.includes('365'), 'explain the day limit');
  $('#duration select').value = 'h';
  $('#duration select').dispatchEvent(new Event('input'));
  check($('#duration input').validity.valid && !$('#duration [role=alert]').textContent, 'update the limit for hours');
  $('#expiry-menu [aria-label=Close]').click();
  check(expiry.value === '7d' && !menu.matches(':popover-open'), 'discard incomplete custom duration');
  expiry.click();
  $('#duration [value=custom]').click();
  $('#duration input').value = '2';
  menu.requestSubmit();
  check(expiry.value === '2d' && !menu.matches(':popover-open') && $('#result').hidden, 'apply only updates duration');
  expiry.click();
  check($('#duration input').value === '2' && !$('#duration .custom').hidden, 'reopen custom duration');
  menu.hidePopover();
}

async function testAliasErrors() {
  page.dataset.stage = 'alias';
  $('#add-alias').click();
  check($('#alias-help').textContent.includes('64'), 'alias hint states the limit');
  check(document.activeElement === alias && !alias.value && $('#alias-prefix').textContent.endsWith('/r/'), 'alias focus');
  for (const [value, hint, selected] of [
    ['course recommendation', 'spaces', ' '], ['course/recommendation', 'only the alias', '/'],
    ['-course', 'Start', '-'], ['course_', 'End', '_'], ['course🙂', 'digits', '🙂'],
    ['x'.repeat(66), '64', 'xx']
  ]) {
    enterAlias(value);
    check($('#alias-error').textContent.includes(hint), 'live validation ' + hint);
    $('#shorten').requestSubmit();
    check(!submit.disabled && document.activeElement === alias && alias.getAttribute('aria-invalid') === 'true'
      && alias.value.slice(alias.selectionStart, alias.selectionEnd) === selected, 'select invalid alias part ' + hint);
  }
  enterAlias('Test0001');
  await until(() => $('#alias-error').textContent.includes('already taken'));
  $('#shorten').requestSubmit();
  await until(() => !submit.disabled);
  check($('#result').hidden && document.activeElement === alias && alias.value === 'Test0001'
    && $('#alias-error').textContent.includes('already taken') && expiry.value === '2d'
    && $('#shorten input').value.endsWith('/qr-test'), 'taken alias preserves draft');
  $('#clear-alias').click();
  check(!alias.value && !$('#alias-error').textContent && !$('#add-alias').hidden, 'clear alias');
}

async function createCustomLink() {
  page.dataset.stage = 'custom link';
  $('#add-alias').click();
  enterAlias('course_recommendation');
  await until(() => $('#alias-help').hasAttribute('data-available'));
  $('#shorten').requestSubmit();
  await until(() => !submit.disabled);
  check(!alias.value && $('#new-alias').hidden && $('#result a').pathname === '/r/course_recommendation',
    'use exactly the chosen alias and reset the field');
  check(!$('#result').hidden && !$('#result-qr').hidden, 'custom expiry and QR action');
  const created = $('#result a').pathname;
  const originalExpiry = $('#result a').dataset.expires;
  check($('#duplicate-url').hidden && originalExpiry, 'fresh link');
  return { created, originalExpiry };
}

async function testDuplicateDestination({ created, originalExpiry }) {
  page.dataset.stage = 'duplicate destination';
  expiry.click();
  $('#duration [value="never"]').click();
  $('#add-alias').click();
  enterAlias('another_alias');
  $('#shorten').requestSubmit();
  await until(() => !submit.disabled);
  check(!duplicate.hidden && duplicate.textContent === 'You have already created a shortened link for this URL.'
    && duplicate.getBoundingClientRect().bottom <= $('#result').getBoundingClientRect().top, 'notice above the result');
  check(!$('#result').hidden && $('#result a').pathname === created && $('#result a').dataset.expires === originalExpiry
    && !$('#copy').disabled && !$('#result-qr').hidden, 'reuse the original link and expiry');
  check(alias.value === 'another_alias' && !$('#alias-error').textContent, 'duplicate preserves the draft alias');
  $('#result-qr').click();
  await until(() => !$('#download').hidden || $('#manage-error').textContent);
  check($('#qr-image').naturalWidth === 512 && $('#download').download.endsWith('.png'), 'PNG preview');
  $('#dismiss').click();
}

async function testTitleEditing(created) {
  page.dataset.stage = 'manage';
  $('#shorten input').value = '';
  $('#shorten input').dispatchEvent(new Event('input'));
  check(duplicate.hidden && $('#result').hidden && !$('#result a').hasAttribute('href'), 'editing clears duplicate feedback');
  $('#account').click();
  await until(() => $('#links').children.length === 20);
  check($('#links a').pathname === created && $('#links .expiry').textContent.includes('Expires'), 'creation deadline');
  check($('#links .rename span').textContent === 'Add title', 'alias is not a private title');
  $('#links .rename').click();
  const edit = $('#edit-title');
  check($('#manage-help').textContent.includes('80'), 'title hint states the limit');
  edit.value = 'a'.repeat(81);
  edit.dispatchEvent(new Event('input'));
  check(edit.getAttribute('aria-invalid') === 'true' && $('#edit-title-error').textContent.includes('80'),
    'overlong title reports the limit');
  edit.value = 'a'.repeat(80);
  edit.dispatchEvent(new Event('input'));
  check(!edit.hasAttribute('aria-invalid'), 'exact title limit accepted');
  edit.value = "  O'Brien   <b>Spring</b>   demo ";
  edit.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true }));
  check($('#manage').open && !$('#confirm').disabled, 'composition does not submit');
  edit.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
  await until(() => !$('#manage').open);
  await testRenameConflict(created, edit);
}

async function testRenameConflict(created, edit) {
  const name = $('#links .rename');
  const expectedTitle = "O'Brien <b>Spring</b> demo";
  check(name.querySelector('span').textContent === expectedTitle && !name.querySelector('b'), 'literal title');
  name.click();
  check(document.activeElement === edit && edit.value === expectedTitle, 'edit saved title');
  edit.value = 'hidden sample';
  edit.dispatchEvent(new Event('input'));
  await until(() => $('#edit-title-error').textContent.includes('already'));
  $('#confirm').click();
  await until(() => !$('#confirm').disabled);
  check($('#manage').open && $('#edit-title-error').textContent.includes('already') && name.isConnected, 'rename conflict');
  edit.value = 'Portfolio';
  edit.dispatchEvent(new Event('input'));
  $('#confirm').click();
  await until(() => !$('#manage').open);
  check($('#links a').pathname === created && $('#links .rename span').textContent === 'Portfolio'
    && $('#links .expiry').textContent.includes('Expires'), 'rename keeps code and expiry');
}

async function testExpiryEditAndTitleRemoval(created) {
  page.dataset.stage = 'expiry edit';
  const edit = $('#edit-title');
  $('#link-status [value=expiring-soon]').click();
  await until(() => $('#links').children.length === 1);
  check($('#links a').pathname === created, 'two-day link is expiring soon');
  $('#links .expiry').focus();
  $('#links .expiry').click();
  check($('#confirm').disabled, 'editing requires an explicit choice');
  $('#manage [value=never]').click();
  $('#confirm').click();
  await until(() => !$('#manage').open);
  await until(() => $('#library-message').dataset.state === 'empty');
  check(!$('#links').children.length, 'permanent link leaves expiring soon');
  check(document.activeElement.value === 'expiring-soon', 'restore filter focus after expiry edit');
  $('#link-status [value=all]').click();
  await until(() => $('#links').children.length === 20);
  check($('#links .expiry').textContent.includes('No expiry'), 'expiry edit');
  check($('#links .rename span').textContent === 'Portfolio', 'expiry keeps title');
  $('#links .rename').click();
  edit.value = '';
  $('#confirm').click();
  await until(() => !$('#manage').open);
  check($('#links .rename span').textContent === 'Add title' && $('#links a').pathname === created, 'remove title');
}

async function testDeletion(created) {
  page.dataset.stage = 'delete link';
  $('#links .delete').click();
  check($('#confirm').classList.contains('button--danger') && document.activeElement === $('#dismiss'),
    'destructive dialog distinguishes the action and focuses cancel');
  $('#dismiss').click();
  check($('#links a').pathname === created, 'delete cancelled');
  $('#links .delete').click();
  $('#confirm').click();
  await until(() => !$('#manage').open);
  check($('#links a').pathname !== created && $('#library-message').textContent === 'Link deleted.', 'deletion confirmed');
}

async function testRenewal() {
  page.dataset.stage = 'renew expired alias';
  $('#new-link').click();
  $('#shorten input').value = 'https://example.org/renew';
  $('#add-alias').click();
  enterAlias('renew_me');
  $('#shorten').requestSubmit();
  await until(() => !submit.disabled);
  const expired = $('#result a');
  check(!$('#result').hidden && expired.textContent.endsWith('/r/renew_me') && !expired.hasAttribute('href')
    && $('#message').textContent.includes('expired') && !$('#renew').hidden && $('#result-qr').hidden
    && $('#copy').hidden && !$('#alias-error').textContent, 'offer renewal without redirect or copy');
  $('#renew').click();
  check($('#confirm').classList.contains('button--primary') && !$('#confirm').classList.contains('button--danger'),
    'renewal clears destructive button styling');
  $('#dismiss').click();
  check(alias.value === 'renew_me' && !$('#renew').hidden && !expired.hasAttribute('href'), 'cancel preserves the draft');
  $('#renew').click();
  $('#manage [value="7d"]').click();
  $('#confirm').click();
  await until(() => !$('#manage').open || $('#manage-error').textContent);
  check(expired.pathname === '/r/renew_me' && expired.dataset.expires && $('#renew').hidden && !$('#copy').hidden
    && !$('#copy').disabled && !$('#result-qr').hidden && !alias.value && expiry.value === '7d', 'renew in place');
  $('#shorten input').value = '';
  $('#shorten input').dispatchEvent(new Event('input'));
}

async function testRenewalConflict() {
  page.dataset.stage = 'renewal conflict';
  $('#account').click();
  await until(() => $('#links').children.length === 20);
  const stale = $('#links [aria-label="Change expiry for old_copy"]');
  check(stale.textContent.includes('Expired'), 'other copy still expired');
  const disabledCopy = stale.closest('li').querySelector('.copy');
  check(disabledCopy.disabled && !disabledCopy.hasAttribute('aria-busy') &&
    getComputedStyle(disabledCopy).cursor !== 'wait', 'expired links are unavailable and not busy');
  stale.click();
  $('#manage [value="never"]').click();
  $('#confirm').click();
  await until(() => !$('#manage-existing').hidden || !$('#manage').open || $('#manage-error').textContent);
  check($('#manage').open && $('#manage-existing').pathname === '/r/renew_me'
    && $('#manage-help').textContent === duplicate.textContent && $('#confirm').textContent === 'Copy link'
    && stale.textContent.includes('Expired'), 'show existing link instead of activating a duplicate');
  let copied;
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async url => { copied = url; } } });
  $('#confirm').click();
  await until(() => $('#confirm').textContent === 'Copied');
  check(copied === $('#manage-existing').textContent && copied === 'http://localhost:8080/r/renew_me', 'copy only the active URL');
  delete navigator.clipboard;
  $('#dismiss').click();
}

async function testLegacyLinkRemoval() {
  page.dataset.stage = 'remove legacy link';
  const invalidLink = $('#links a[href$="/r/Test0022"]').closest('li');
  invalidLink.querySelector('.delete').click();
  $('#confirm').click();
  await until(() => !invalidLink.isConnected);
  check($('#links a[href$="/r/Test0021"]') && !$('#links a[href$="/r/Test0022"]'), 'delete only the legacy link');
}

async function testAccountSwitch() {
  page.dataset.stage = 'different login, same role';
  const before = $('#links').firstElementChild;
  const response = await realFetch('/api/session', { credentials: 'same-origin' });
  const status = await response.json();
  window.fetch = async (url, options) => {
    if (url === '/api/session') return Response.json({ ...status, viewId: crypto.randomUUID() });
    if (url === '/api/links') return Response.json({ links: [], next: null });
    return realFetch(url, options);
  };
  try {
    document.dispatchEvent(new Event('visibilitychange'));
    await until(() => !before.isConnected && !$('#library').hidden);
    check(!$('#links').children.length, 'replace private content when the session changes');
  } finally {
    window.fetch = realFetch;
  }
  document.dispatchEvent(new Event('visibilitychange'));
  await until(() => $('#links').children.length === 20);
}

async function testInconsistentSession() {
  page.dataset.stage = 'inconsistent session';
  const status = { google: true, signedIn: true, role: 'ADMIN', remainingSeconds: 0, viewId: crypto.randomUUID() };
  window.fetch = async (url, options) => url === '/api/session' ? Response.json(status) : realFetch(url, options);
  try {
    document.dispatchEvent(new Event('visibilitychange'));
    await until(() => $('#sign-out').hidden);
    check($('#admin-nav').hidden && !$('#links').children.length, 'clear private views on invalid session');
    check(document.body.textContent.includes('Couldn’t check your session'), 'report inconsistent sign-in state');
  } finally {
    window.fetch = realFetch;
  }
  document.dispatchEvent(new Event('visibilitychange'));
  await until(() => $('#links').children.length === 20);
}

async function testSessionChange() {
  // A different tab ends its session. Simulate that one server response, then read the real session again.
  page.dataset.stage = 'switch';
  window.fetch = async (url, options) => url === '/api/session'
    ? Response.json({ google: true, remainingSeconds: 0 }) : realFetch(url, options);
  // Trigger the foreground check synchronously. Chrome's virtual clock can advance
  // past a queued cross-process BroadcastChannel delivery before dumping the DOM.
  document.dispatchEvent(new Event('visibilitychange'));
  await until(() => $('#sign-out').hidden);
  check(!$('#links').children.length && $('#library').hidden, 'remove links on session loss');
  $('#account').click();
  window.fetch = realFetch;
  document.dispatchEvent(new Event('visibilitychange'));
  await until(() => $('#links').children.length === 20);
  check(!$('#signin').open && $('#sign-out').textContent === 'Sign out', 'restore after another tab signs in');
}

async function testSignOut() {
  page.dataset.stage = 'sign out';
  $('#admin-nav').click();
  await until(() => $('#active-links'));
  $('#sign-out').click();
  await until(() => $('#sign-out').hidden);
  check(!$('#links').children.length && $('#library').hidden, 'clear private data');
  check($('#admin-nav').hidden && $('#monitor').hidden && !$('#readings').children.length, 'clear admin access');
  check(!$('#account').hidden && $('#account').textContent === 'Sign in', 'sign-in navigation');
  $('#account').click();
  check($('#signin').open && $('#google').pathname === '/oauth2/authorization/google', 'dialog');
}

try {
  await testLinkLibrary();
  await testOriginRetry();
  await testStatusFilters();
  const { createTestClock } = await import('./linkStateTest.js');
  await testFilterClock(createTestClock);
  await testDashboard();
  await testLateDashboardResponse();
  await testSessionRestore();
  await testDraftRestore();
  await testNewDraftIgnoresLateCreation();
  await testOverlappingCreations();
  await testExpirySelection();
  await testAliasErrors();
  const link = await createCustomLink();
  await testDuplicateDestination(link);
  await testTitleEditing(link.created);
  await testExpiryEditAndTitleRemoval(link.created);
  await testDeletion(link.created);
  await testRenewal();
  await testRenewalConflict();
  await testLegacyLinkRemoval();
  await testAccountSwitch();
  await testInconsistentSession();
  await testSessionChange();
  await testSignOut();
  page.dataset.passed = 'dashboard';
} catch (error) {
  page.dataset.failed = error.message;
} finally {
  window.fetch = realFetch;
}
