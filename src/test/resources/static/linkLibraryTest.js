import { check, until, waitFor } from './browserAssertions.js';
import { requestTimeoutMillis } from '/core/http.js';
import { createLinkLibrary } from '/features/links/links.js';
import { createTestClock } from './linkStateTest.js';

async function checkTextNodeUpdate() {
  const root = document.createElement('div');
  const label = document.createTextNode('Loading');
  root.append(label);
  const ready = until(() => label.data === 'Ready', root);
  label.data = 'Ready';
  await ready;
}

async function checkOverlappingWaits() {
  const root = document.createElement('div');
  const waitingForRow = () => root.hasChildNodes();
  const waitingForLabel = () => root.textContent === 'Ready';
  const row = until(waitingForRow, root);
  const label = until(waitingForLabel, root);
  root.append('Loading');
  await row;
  const remaining = document.documentElement.dataset.waiting;
  root.textContent = 'Ready';
  await label;
  check(remaining === 'waitingForLabel', 'retain the second wait');
  check(!document.documentElement.dataset.waiting, 'last wait clears the marker');
}

async function checkWaitFailures() {
  const neverStarted = Promise.withResolvers();
  const missing = await waitFor(neverStarted.promise, 'expired filter request', 1).catch(error => error);
  check(missing.message.includes('expired filter request'), 'identify a missing request on timeout');
  const root = document.createElement('div');
  function waitingForLink() {
    return root.hasChildNodes();
  }
  const timeout = await until(waitingForLink, root, 1).catch(error => error);
  check(timeout.message === 'Timed out waiting for waitingForLink', 'name the missing condition');
  check(!document.documentElement.dataset.waiting, 'timeout cleanup');

  const failure = new Error('predicate failure');
  let checks = 0;
  const pending = until(() => {
    checks++;
    if (root.hasChildNodes()) throw failure;
    return false;
  }, root);
  root.append('first');
  check(await pending.catch(error => error) === failure, 'propagate observer errors');
  root.append('second');
  await Promise.resolve();
  check(checks === 2 && !document.documentElement.dataset.waiting, 'disconnect on failure');
}

export async function testFilterClock() {
  await checkWaitFailures();
  await checkTextNodeUpdate();
  await checkOverlappingWaits();
  const scenarios = [
    checkFilterTransitions,
    checkAppendedDeadlines,
    checkInterleavedDeadlines,
    checkExpiryReloadFeedback,
    checkRequestedFilters,
    checkAsymmetricDelay,
    checkWindowAfterClockCorrection,
    checkFilteredDeadlines,
    checkDeletionAndRetry,
    checkFocusDuringEdits,
    checkRetryAfter,
    checkSlowPagesAndSleep,
    checkClockCorrectionAndRenewal,
    checkAppendAfterStaleRefresh,
    checkActionsAfterFailedRefresh,
    checkTitleEditAtExpiry,
    checkRefreshDuringEdit,
    checkPausedWarning,
    checkHideDuringEdit,
    checkQueuedDeletion,
    checkLegacyClock,
    checkTimestamps,
    checkDuplicatePage,
    checkPagingAfterFailure,
    checkInvalidDataAndRendering,
  ];
  for (const scenario of scenarios) {
    document.documentElement.dataset.stage = scenario.name;
    const fixture = createClockFixture();
    try {
      await scenario(fixture);
    } finally {
      fixture.close();
    }
  }
}

function createClockFixture() {
  const library = document.querySelector('#library').cloneNode(true);
  document.body.append(library);
  const find = selector => library.querySelector(selector);
  const more = find('#more');
  const list = find('#links');
  const rows = list.children;
  const notice = find('#library-message');
  const { clock, timers, callbacks, wait, advance } = createTestClock();
  const api = {
    epoch: Date.UTC(2020, 0, 1), data: [], reads: 0, requests: [],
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
    api.requests.push({ status, before });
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
      if (action === 'delete' && !ui.deferDeletion) callbacks.onRemoved('Deleted');
      else dialog.open = true;
    }
  };
  const view = createLinkLibrary({ actions, onDeleted() {}, onExpiryChanged() {} }, { library, clock, read, dialog });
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
    api, ui, view, time: { clock, timers, callbacks, wait, advance },
    select, showTwoPages, deadline, link, batch, unavailable, close
  };
}

// Retain the same row across clock corrections to isolate client-side membership changes.
async function checkFilterTransitions({ api, ui, time, select, link }) {
  api.outboundMillis = api.inboundMillis = 0;
  const cases = [
    { status: 'expired', visibleBefore: false, visibleAt: true },
    { status: 'active', visibleBefore: true, visibleAt: false },
    { status: 'expiring-soon', visibleBefore: true, visibleAt: false },
    { status: 'all', visibleBefore: true, visibleAt: true }
  ];
  for (const { status, visibleBefore, visibleAt } of cases) {
    api.data = [link('same', 0)];
    await select(status);
    const row = ui.rows[0];
    check(row.hidden === !visibleAt && row.matches('.expired'), status + ' at expiry');
    if (visibleAt) row.querySelector('.rename').focus();
    api.epoch -= 1_000;
    await ui.refresh();
    check(row === ui.rows[0] && row.hidden === !visibleBefore && !row.matches('.expired'), status + ' after correction');
    if (status === 'expired') check(document.activeElement.value === status, 'return focus to expired filter');
    time.advance(999);
    check(row.hidden === !visibleBefore, status + ' one millisecond before expiry');
    time.advance(1);
    check(row.hidden === !visibleAt && row.querySelector('.copy').disabled, status + ' at corrected deadline');
    time.advance(1);
    check(row.hidden === !visibleAt && row.matches('.expired'), status + ' after expiry');
  }
}

async function checkRequestedFilters({ api, ui, select, batch }) {
  for (const status of ['expired', 'active', 'expiring-soon', 'all']) {
    api.requests.length = 0;
    api.data = batch(21, status === 'expired' ? -1 : 120_000);
    await select(status);
    await ui.more.onclick();
    await ui.refresh();
    check(api.requests.every(request => request.status === status), status + ' preserved on every page');
    const cursors = api.requests.map(request => request.before ?? 'first');
    check(cursors.join() === 'first,code19,first,code19', status + ' initial, append and two-page refresh');
  }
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

async function checkWindowAfterClockCorrection({ api, ui, time, link, select }) {
  const weekMillis = 168 * 60 * 60 * 1000;
  api.outboundMillis = api.inboundMillis = 0;
  api.data = [link('later', weekMillis + 1)];
  await select('active');
  check(ui.rows[0].dataset.code === 'later' && !ui.rows[0].hidden, 'active includes links beyond seven days');

  api.data = [link('boundary', weekMillis), link('inside', 10_000)];
  await select('expiring-soon');
  const [boundary, inside] = ui.rows;
  check(!boundary.hidden, 'seven days exactly is inside the window');
  boundary.querySelector('.rename').focus();
  // Model a row retained from an earlier page when the server corrects its clock.
  api.epoch -= 2_000;
  await ui.refresh();
  check(boundary.hidden && !inside.hidden, 'hide only deadlines beyond the corrected window');
  check(document.activeElement.value === 'expiring-soon', 'move focus off hidden row');
  const readsAfterCorrection = api.reads;
  time.advance(1_999);
  check(boundary.hidden, 'still outside by one millisecond');
  time.advance(1);
  check(!boundary.hidden && !boundary.querySelector('.copy').disabled, 'reenter at seven days');
  check(api.reads === readsAfterCorrection, 'window reentry does not fetch another page');
  time.advance(10_000);
  check(inside.hidden && !boundary.hidden, 'regular expiry still works');
}

function trackListQueries(list) {
  const queries = [];
  for (const method of ['querySelector', 'querySelectorAll']) {
    const original = list[method].bind(list);
    list[method] = selector => {
      queries.push(method + '(' + selector + ')');
      return original(selector);
    };
  }
  return {
    assertNone(stage) {
      check(!queries.length, stage + ' rescanned the list with ' + queries.join(', '));
    },
    restore() {
      delete list.querySelector;
      delete list.querySelectorAll;
    }
  };
}

async function checkFilteredDeadlines({ api, time, ui, select, link, batch, deadline }) {
  const { find, list, rows, notice } = ui;
  for (const status of ['active', 'expiring-soon']) {
    api.data = status === 'active' ? [link('short', 2_000)] : [];
    await select(status);
    check(!find('li:not([hidden])') && !find('a[href]'), status + ' is empty on arrival');
    api.data = batch(20, 10_000);
    api.data[18].expiresAt = deadline(11_000);
    api.data[19].expiresAt = deadline(12_000);
    await ui.refresh();
    check(rows.length === 20 && !find('.copy').disabled, 'fast client clock');
    find('.copy').focus();
    const queries = trackListQueries(list);
    try {
      time.advance(7_000);
      check(rows[17].hidden && !rows[18].hidden && !notice.textContent, status + ' hidden prefix');
      check(!rows[0].checkVisibility() && document.activeElement.value === status, status + ' expiry and focus');
      time.advance(1_000);
      check(rows[18].hidden && !rows[19].hidden && !notice.textContent, status + ' last visible link');
      time.advance(1_000);
      check(rows[19].hidden && notice.textContent === 'No links match this filter.', status + ' last expiry');
      queries.assertNone(status + ' staggered expiry');
    } finally {
      queries.restore();
    }
  }
}

async function checkAppendedDeadlines({ api, time, ui, select, batch, link }) {
  api.outboundMillis = api.inboundMillis = 0;
  api.data = batch(20, 10_000);
  api.data.push(link('earlier', 5_000));
  await select('active');
  const { list, rows, more } = ui;
  const queries = trackListQueries(list);
  try {
    await more.onclick();
    check(rows.length === 21, 'append renders the new row');
    queries.assertNone('append');
  } finally {
    queries.restore();
  }
  time.advance(5_000);
  check(rows[20].hidden && !rows[0].hidden, 'new earliest deadline takes precedence');
  time.advance(5_000);
  check(rows[0].hidden, 'original deadline still fires');
}

async function checkInterleavedDeadlines({ api, time, ui, select, batch, deadline }) {
  api.outboundMillis = api.inboundMillis = 0;
  api.data = batch(100, 10_000);
  // Different page heads, a tie across pages and a second deadline in each page.
  const firstDeadlines = [400, 200, 500, 100, 200];
  firstDeadlines.forEach((delay, page) => {
    api.data[page * 20].expiresAt = deadline(delay);
    api.data[page * 20 + 1].expiresAt = deadline(delay + 50);
  });
  await select('active');
  for (let page = 1; page < firstDeadlines.length; page++) await ui.more.onclick();
  for (let elapsed = 50; elapsed <= 550; elapsed += 50) {
    time.advance(50);
    firstDeadlines.forEach((delay, page) => {
      const where = ' page ' + (page + 1) + ' at ' + elapsed + ' ms';
      check(ui.rows[page * 20].hidden === (elapsed >= delay), 'first expiry' + where);
      check(ui.rows[page * 20 + 1].hidden === (elapsed >= delay + 50), 'second expiry' + where);
    });
  }
  time.advance(9_450);
  check(!ui.list.querySelector('li:not([hidden])'), 'drain all pages sharing the last deadline');
  check(api.reads === 5, 'deadline updates never fetch another page');
}

async function checkExpiryReloadFeedback({ api, ui, select, link, unavailable }) {
  const { find, rows, notice, more, dialog } = ui;
  api.data = [link('soon')];
  await select('expiring-soon');
  api.interrupt = () => unavailable;
  await ui.refresh();
  find('.expiry').click();
  const permanent = { ...api.data[0], expiresAt: null };
  api.data = [];
  dialog.open = false;
  const reload = ui.pendingEdit.onUpdated(JSON.parse(JSON.stringify(permanent)));
  const confirmed = () => notice.textContent.includes('This link no longer expires.');
  check(confirmed() && notice.textContent.includes('stale'), 'saved edit stays visible during reload');
  await reload;
  check(confirmed() && notice.textContent.includes('stale') && !more.hidden, 'reload failure retains both messages');
  api.interrupt = null;
  await more.onclick();
  check(!rows.length && confirmed() && !notice.textContent.includes('stale'), 'retry clears only the warning');
  await select('all');
  check(!confirmed(), 'filter change clears confirmation');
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
  check(!more.disabled && more.hidden, 'completed retry releases the button on the last page');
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
  find('a[href]').focus();
  api.data[1].title = 'Replace focused row';
  await ui.refresh();
  check(find('a:focus') === rows[1].querySelector('a'), 'preserve anchor focus');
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
  check(rows.length === 60 && api.reads === 3 && more.textContent === 'Retry older links', 'failed fourth page');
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
  check(notice.textContent === message && more.textContent === 'Retry older links', 'clock check preserves append error');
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
  api.data = batch(41);
  await select('all');
  api.interrupt = () => unavailable;
  await ui.refresh();
  await more.onclick();
  check(notice.textContent.includes('stale') && notice.textContent.includes('Couldn’t load older links.'),
    'refresh warning and failed append both visible');
  check(more.textContent === 'Retry older links' && !more.disabled, 'retry targets the missing page');
  api.interrupt = null;
  const append = more.onclick();
  check(notice.textContent.includes('stale'), 'keep stale warning during append');
  await append;
  check(!more.disabled && !more.hidden && more.textContent === 'Load more', 'restore pagination after retry');
  check(rows.length === 40 && notice.textContent.includes('stale'), 'append does not refresh existing rows');
  await ui.refresh();
  check(!notice.textContent.includes('stale'), 'refresh repairs both pages');
}

async function checkActionsAfterFailedRefresh({ api, ui, select, batch, unavailable }) {
  api.data = batch(2);
  await select('all');
  api.interrupt = () => unavailable;
  await ui.refresh();
  api.interrupt = null;
  ui.find('.rename').click();
  api.data[0].title = 'Saved';
  ui.pendingEdit.onUpdated(JSON.parse(JSON.stringify(api.data[0])));
  ui.dialog.open = false;
  await Promise.resolve();
  const { notice } = ui;
  check(notice.textContent.includes('Title saved.') && notice.textContent.includes('stale'),
    'confirm title and retain the stale warning');
  check(document.activeElement === ui.find('.rename'), 'return focus after saving');
  ui.find('.delete').click();
  api.data.shift();
  check(notice.textContent.includes('Deleted') && notice.textContent.includes('stale'),
    'confirm deletion and retain the stale warning');
  await ui.refresh();
  check(!notice.textContent.includes('stale') && !notice.textContent.includes('Deleted'),
    'refresh replaces both messages');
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

  await select('expired');
  find('.rename').click();
  const renewed = { ...link('brief'), title: 'Saved in another tab' };
  api.data = [];
  const reload = ui.pendingEdit.onUpdated(JSON.parse(JSON.stringify(renewed)));
  dialog.open = false;
  await reload;
  check(!rows.length && document.activeElement.value === 'expired', 'concurrent renewal leaves expired list');
  check(ui.notice.textContent.includes('Title saved.'), 'reload confirms the title change');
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

async function checkHideDuringEdit({ api, ui, view, time, select, batch }) {
  api.data = batch(21);
  await select('all');
  ui.find('.rename').click();
  view.hide();
  ui.pendingEdit.onUpdated(api.data[0]);
  check(ui.library.hidden && !ui.rows.length && !time.timers.size, 'late edit cannot restore a hidden library');
  ui.dialog.open = false;
  view.show();
  await until(() => !ui.more.disabled, ui.library);
  await ui.more.onclick();
  check(ui.rows.length === 21, 'reopening starts with a fresh set of page codes');
  const currentRow = ui.rows[0];
  ui.pendingEdit.onUpdated(JSON.parse(JSON.stringify({ ...api.data[0], title: 'From previous view' })));
  check(ui.rows[0] === currentRow && !ui.notice.textContent, 'late title change cannot update a reopened list');

  ui.deferDeletion = true;
  ui.find('.delete').click();
  ui.dialog.open = false;
  await select('active');
  ui.pendingEdit.onRemoved('Deleted in previous filter');
  check(!ui.notice.textContent && ui.rows.length === 20, 'late deletion cannot update a different filter');
  api.data[20] = api.data[0];
  await ui.more.onclick();
  check(ui.rows.length === 20 && ui.notice.dataset.state === 'error', 'late deletion preserves duplicate detection');
}

async function checkQueuedDeletion({ api, ui, time, select, link }) {
  api.outboundMillis = api.inboundMillis = 0;
  api.data = [link('first', 500), link('second', 1_000)];
  await select('active');
  ui.find('.delete').click();
  time.advance(500);
  check(ui.rows.length === 1 && !ui.rows[0].hidden && ui.notice.textContent === 'Deleted',
    'removed deadline cannot hide the surviving link or clear confirmation');
  time.advance(500);
  check(ui.rows[0].hidden && getComputedStyle(ui.rows[0]).display === 'none', 'expired row is visually hidden');
  check(ui.notice.textContent === 'No links match this filter.', 'empty state after last remaining deadline');
}

async function checkLegacyClock({ api, ui, time, select, link }) {
  const headers = { Date: new Date(api.epoch).toUTCString() };
  const links = [link('brief', 1_000)];
  api.interrupt = () => Response.json({ links }, { headers });
  await select('all');
  time.advance(499);
  check(!ui.find('.copy').disabled, 'legacy sample still active before its midpoint estimate expires');
  time.advance(1);
  check(ui.find('.copy').disabled, 'legacy sample accounts for one second of uncertainty');
  await select('active');
  check(!ui.rows.length && ui.notice.dataset.state === 'error', 'filtered pages require database time');
  headers.Date = '2026';
  await select('all');
  check(!ui.rows.length && ui.notice.dataset.state === 'error', 'reject non-HTTP clock values');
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
    advance(requestTimeoutMillis + 1);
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
  check(rows.length === 20 && rows[0] === first && more.textContent === 'Retry older links', 'duplicate keeps cursor');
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
