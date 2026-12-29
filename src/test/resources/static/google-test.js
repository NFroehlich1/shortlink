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

async function until(test) {
  if (test()) return;
  page.dataset.waiting = test.toString().slice(6);
  await new Promise(resolve => {
    const observer = new MutationObserver(() => {
      if (test()) {
        observer.disconnect();
        resolve();
      }
    });
    observer.observe(document.body, { attributes: true, childList: true, subtree: true });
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

async function testStatusFilters() {
  page.dataset.stage = 'link status filters';
  const filters = $('#link-status');
  const active = $('#link-status [value=active]');
  active.focus();
  active.click();
  await until(() => !$('#more').hidden);
  check(document.activeElement === active && filters.querySelector('[aria-pressed=true]') === active,
    'selected filter keeps keyboard focus');
  check(filters.scrollWidth <= filters.clientWidth && filters.getBoundingClientRect().right <= innerWidth,
    'filter controls fit the narrow screen');
  check($('#links').children.length === 20 && !$('#links .expired'), 'filter resets the previous cursor');
  $('#more').focus();
  $('#more').click();
  await until(() => $('#links').children.length > 20);
  await until(() => !$('#more').disabled);
  check(document.activeElement === active, 'last page returns focus to the filter');
  check($('#links').children.length === 22 && !$('#links .expired') && $('#more').hidden, 'load more active links');

  const notice = $('#library-message');
  const delayed = Promise.withResolvers();
  const started = Promise.withResolvers();
  window.fetch = () => {
    started.resolve();
    return delayed.promise;
  };
  $('#link-status [value=expired]').click();
  await started.promise;
  window.fetch = realFetch;
  $('#link-status [value=expiring-soon]').click();
  delayed.resolve(new Response(null, { status: 401 }));
  await until(() => notice.dataset.state === 'empty');
  check(!$('#sign-out').hidden, 'a late response from another filter cannot end the session');
  check(!$('#links').children.length && notice.textContent.includes('No links match')
    && $('#expiry-window').checkVisibility(), 'explain the empty seven-day window');

  window.fetch = async () => new Response(null, { status: 503 });
  $('#link-status [value=expired]').click();
  await until(() => notice.dataset.state === 'error');
  window.fetch = realFetch;
  $('#more').click();
  await until(() => $('#links').children.length);
  check($('#links').children.length === 2 && !$('#links li:not(.expired)') && $('#more').hidden,
    'retry retains the expired filter');
}

async function testFilterClock() {
  page.dataset.stage = 'server-timed status filters';
  const realTimer = window.setTimeout;
  const clearTimer = window.clearTimeout;
  const notice = $('#library-message');
  const link = { code: 'timed', targetUrl: 'https://example.org/timed',
    createdAt: '2026-01-01T00:00:00Z', expiresAt: new Date(Date.now() - 60_000).toISOString() };
  let links = [];
  const clock = { handle: 0, tick() {
    const callback = this.pending;
    this.pending = null;
    return callback();
  } };
  try {
    window.setTimeout = (callback, delay, ...args) => {
      if (delay >= 59_000 && delay <= 60_000) {
        clock.pending = callback;
        return --clock.handle;
      }
      return realTimer(callback, delay === 3_000 ? 0 : delay, ...args);
    };
    window.clearTimeout = id => {
      if (id === clock.handle) clock.pending = null;
      else clearTimer(id);
    };
    window.fetch = async (path, options) => {
      if (options.method === 'PUT') return Response.json({ ...link, expiresAt: null });
      return Response.json({ links, next: null });
    };
    $('#link-status [value=expiring-soon]').click();
    await until(() => notice.dataset.state === 'empty');
    links = [link];
    clock.tick();
    await until(() => $('#links a'));
    check($('#links a').pathname === '/r/timed', 'empty window gains a match despite fast client clock');
    await testFilterRefreshRetry(link, clock);
    $('#link-status [value=active]').click();
    await until(() => $('#links .expiry'));
    $('#links .expiry').click();
    links = [];
    clock.tick();
    $('#manage [value=never]').click();
    $('#confirm').click();
    await until(() => !$('#manage').open);
    check($('#links .expiry')?.textContent.includes('No expiry'), 'refresh during editing preserves the saved row');

    const expired = $('#link-status [value=expired]');
    links = [link];
    expired.click();
    await until(() => $('#links .expired'));
    $('#links .expiry').focus();
    $('#links .expiry').click();
    links = [];
    $('#manage [value=never]').click();
    $('#confirm').click();
    await until(() => !$('#manage').open && notice.dataset.state === 'empty');
    check(document.activeElement === expired, 'renewal returns focus to the selected filter');
  } finally {
    window.fetch = realFetch;
    window.setTimeout = realTimer;
    window.clearTimeout = clearTimer;
  }
}

async function testFilterRefreshRetry(link, clock) {
  const previousFetch = window.fetch;
  const first = Array.from({ length: 20 }, (_, index) => ({ ...link, code: 'code' + index }));
  let last = link;
  try {
    window.fetch = async () => new Response(null, { status: 503 });
    clock.tick();
    await until(() => $('#library-message').dataset.state === 'error');
    check($('#links a').pathname === '/r/timed', 'keep previous rows on refresh failure');
    $('#links .expiry').click();
    await clock.tick();
    check($('#library-message').dataset.state === 'error' && !$('#more').hidden, 'skipped check preserves retry');
    $('#manage').close();
    window.fetch = async path => path.includes('before=code19')
      ? Response.json({ links: [last] }) : Response.json({ links: first, next: 'code19' });
    $('#more').click();
    await until(() => $('#links').children.length === 20);
    let time = performance.now() + 61_000;
    performance.now = () => time;
    $('#more').click();
    await until(() => $('#links').children.length === 21);
    last = { ...link, code: 'newmatch' };
    first[0] = { ...link, code: 'recent' };
    await until(() => $('#links li:last-child a').pathname === '/r/newmatch');
    check($('#links').children.length === 21 && $('#links a').pathname === '/r/recent',
      'overdue refresh follows pagination and retains both pages');
    await until(() => $('#more').hidden && !$('#library-message').textContent);
    const boundary = first.pop();
    first.unshift({ ...link, code: 'newer' });
    let fail = true;
    window.fetch = async path => {
      if (!path.includes('before=code18')) return Response.json({ links: first, next: 'code18' });
      time += 61_000;
      return fail ? new Response(null, { status: 503 }) : Response.json({ links: [boundary] });
    };
    const handle = clock.handle;
    clock.tick();
    await until(() => $('#library-message').dataset.state === 'error');
    check(clock.handle === handle - 1 && $('#links').children.length === 20, 'pause after slow failure');
    fail = false;
    $('#more').click();
    await until(() => !$('#library-message').textContent);
    check(clock.handle === handle - 2 && $('#links li:last-child a').pathname === '/r/code19',
      'retry reaches the shifted second page then idles');
    await testFailedPagination(first);
    check(!clock.pending, 'switching to All cancels the filter timer');
  } finally {
    delete performance.now;
    window.fetch = previousFetch;
  }
}

async function testFailedPagination(first) {
  const now = Date.now;
  const expiresAt = new Date(now() + 10_000).toISOString();
  try {
    window.fetch = async () => Response.json({ links: first.map(item => ({ ...item, expiresAt })), next: first.at(-1).code });
    $('#link-status [value=all]').click();
    await until(() => !$('#more').hidden);
    window.fetch = async () => new Response(null, { status: 503 });
    $('#more').click();
    Date.now = () => now() + 11_000;
    await until(() => $('#library-message').dataset.state === 'error');
    check($('#links .copy').disabled && $('#links .qr').disabled && !$('#more').hidden,
      'retained rows expire after failed pagination and retry remains available');
  } finally {
    Date.now = now;
  }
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
  $('#links .expiry').click();
  check($('#confirm').disabled, 'editing requires an explicit choice');
  $('#manage [value=never]').click();
  $('#confirm').click();
  await until(() => !$('#manage').open);
  await until(() => $('#library-message').dataset.state === 'empty');
  check(!$('#links').children.length, 'removing expiry moves the link out of expiring soon');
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
  await testStatusFilters();
  await testFilterClock();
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
