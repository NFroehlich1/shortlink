import { readJson, requestTimeoutMillis } from '../../core/http.js';
import { copyWithFeedback } from '../../shared/clipboard.js';
import { showFeedback } from '../../shared/controls.js';
import { dateLabel } from '../../shared/dateFormat.js';
import { listLinks, shortUrlFor } from './linkApi.js';
import { createExpiryTimer, destinationLabel, displayShortUrl } from './linkDisplay.js';
import { isValidCode, validateLink } from './linkValidation.js';
import { APPEND, REFRESH, SKIPPED, createPageRequests } from './pageRequests.js';

const pageSize = 20;
// Space out background pages so they do not consume the account's entire management quota.
const waitForQuota = () => new Promise(resolve => setTimeout(resolve, 3_000));

export function createLinkLibrary({ actions, onSessionLost, onNewLink, onDeleted, onExpiryChanged }, adapters = {}) {
  const { library = document.querySelector('#library'), read = listLinks, clock = window, pause = waitForQuota } = adapters;
  const filters = library.querySelectorAll('#link-status button');
  const list = library.querySelector('#links');
  const more = library.querySelector('#more');
  const notice = library.querySelector('#library-message');
  const manage = adapters.dialog ?? document.querySelector('#manage');
  const expiryTimer = createExpiryTimer(refreshExpiries);
  const requests = createPageRequests(refreshPages, manage, clock);
  let serverTime;
  let status = 'all';
  let requestedPages = 1;

  library.querySelector('#new-link').onclick = onNewLink;

  for (const button of filters) {
    button.onclick = () => selectStatus(button.value);
  }

  function show() {
    library.hidden = false;
    selectStatus('all');
  }

  function selectStatus(value) {
    window.addEventListener('focus', refreshExpiries);
    status = value;
    for (const button of filters) button.setAttribute('aria-pressed', button.value === status);
    loadLinks();
  }

  function emptyMessage() {
    return status === 'all' ? 'Your first short link will appear here.' : 'No links match this filter.';
  }

  function hide() {
    window.removeEventListener('focus', refreshExpiries);
    requests.cancel();
    expiryTimer.stop();
    list.replaceChildren();
    more.onclick = null;
    showFeedback(notice, '');
    library.hidden = more.hidden = true;
  }

  async function run(kind, load, retry) {
    const request = requests.begin(kind);
    const restoreFocus = more === document.activeElement;
    more.disabled = kind !== REFRESH || more.onclick === refreshPages;
    let outcome;
    try {
      outcome = await load(request);
      if (request.current() && outcome === 'complete') {
        showFeedback(notice, list.children.length ? '' : emptyMessage(), 'empty');
      }
    } catch {
      if (!request.current()) return;
      const message = kind === REFRESH ? 'Refresh incomplete. Try again.' : 'Couldn’t load your links.';
      showFeedback(notice, request.throttled ? 'Too many requests. Try again later.' : message, 'error');
      more.textContent = 'Try again';
      more.hidden = false;
      more.onclick = retry;
    } finally {
      if (request.current()) {
        if (status !== 'all') requests.finish(request, outcome);
        refreshExpiries();
        more.disabled = false;
        if (restoreFocus && document.activeElement === document.body) {
          if (more.hidden) focusFilter();
          else more.focus();
        }
      }
    }
  }

  function focusFilter() {
    library.querySelector('#link-status [aria-pressed=true]').focus({ preventScroll: true });
  }

  async function readPage(before, request) {
    const timeout = setTimeout(() => request.controller.abort(), requestTimeoutMillis);
    try {
      return await fetchPage(before, request);
    } finally {
      clearTimeout(timeout);
    }
  }

  async function fetchPage(before, request) {
    const response = await read(before, status, request.controller.signal);
    if (!request.current()) return;
    if (response.status === 401) {
      onSessionLost('Please sign in again to see your links.');
      return;
    }
    request.throttled = response.status === 429;
    const page = await readJson(response, 200);
    if (!request.current()) return;
    if (!Array.isArray(page.links) || page.links.length > pageSize ||
        (page.next != null && (!isValidCode(page.next) || page.links.length !== pageSize))) throw new Error();
    const timestamp = Date.parse(response.headers.get('Date'));
    if (!Number.isFinite(timestamp)) throw new Error('Missing server time');
    const wall = clock.Date.now();
    const tick = clock.performance.now();
    // Some monotonic clocks pause during sleep. Use elapsed time, never the browser's absolute date.
    serverTime = () => timestamp + Math.max(clock.Date.now() - wall, clock.performance.now() - tick);
    return { rows: page.links.map(linkRow), next: page.next };
  }

  function showNextPage(next) {
    more.hidden = !next;
    more.textContent = 'Load more';
    more.onclick = next ? () => loadLinks(next) : null;
  }

  function loadLinks(before = '') {
    if (!before) {
      expiryTimer.stop();
      list.replaceChildren();
      more.hidden = true;
      requestedPages = 1;
    }
    showFeedback(notice, 'Loading links…', 'loading');
    return run(before ? APPEND : 'initial', async request => {
      const page = await readPage(before, request);
      if (!page || !request.current()) return;
      list.append(...page.rows);
      requestedPages = Math.max(requestedPages, Math.ceil(list.children.length / pageSize));
      showNextPage(page.next);
      return 'complete';
    }, () => loadLinks(before));
  }

  // A changed page invalidates every cursor after it. Keep the requested depth across failed retries.
  function refreshPages() {
    return run(REFRESH, async request => {
      let cursor = '';
      for (let index = 0; index < requestedPages; index++) {
        if (index) await pause();
        if (!request.current() || !requests.ready()) return SKIPPED;
        const page = await readPage(cursor, request);
        if (!page || !request.current() || !requests.ready()) return SKIPPED;
        cursor = page.next;
        const last = !cursor || index + 1 === requestedPages;
        replacePage(index * pageSize, page, last);
        refreshExpiries();
        if (last) {
          requestedPages = index + 1;
          return 'complete';
        }
      }
    }, refreshPages);
  }

  function replacePage(offset, { rows, next }, last) {
    const end = offset + rows.length;
    const same = rows.every((row, i) => row.isEqualNode(list.children[offset + i] ?? null));
    if (same && (!last || list.children.length === end)) {
      if (last) showNextPage(next);
      return;
    }
    while (list.children.length > offset) {
      if (list.lastElementChild.contains(document.activeElement)) focusFilter();
      list.lastElementChild.remove();
    }
    list.append(...rows);
    showNextPage(next);
  }

  function linkRow(item) {
    const { code, targetUrl, createdAt, expiresAt, title } = item;
    validateLink(item);
    if (typeof targetUrl !== 'string' || (title != null && typeof title !== 'string')) throw new Error();
    const row = document.querySelector('#link-row').content.firstElementChild.cloneNode(true);
    bindRowActions(row, item);
    const short = row.querySelector('a');
    short.href = shortUrlFor(code);
    displayShortUrl(short, short.href);
    row.querySelector('small').textContent = destinationLabel(targetUrl);
    const time = row.querySelector('time');
    time.dateTime = createdAt;
    time.textContent = new Date(createdAt).toLocaleDateString('en', { dateStyle: 'medium' });
    time.title = 'Created ' + dateLabel(createdAt);
    if (expiresAt) row.dataset.expires = expiresAt;
    row.querySelector('.expiry span').textContent = expiresAt ? 'Expires ' + dateLabel(expiresAt) : 'No expiry';
    const button = row.querySelector('.copy');
    button.setAttribute('aria-label', 'Copy link ' + code);
    button.onclick = () => copyWithFeedback(short, button, notice);
    if (status === 'expired') markExpired(row);
    return row;
  }

  function bindRowActions(row, item) {
    const { code, title } = item;
    const rename = row.querySelector('.rename');
    rename.classList.toggle('untitled', !title);
    rename.querySelector('span').textContent = title || 'Add title';
    rename.title = title ? 'Edit title' : 'Add title';
    rename.setAttribute('aria-label', rename.title + ' for ' + (title || code));
    rename.onclick = () => openAction('title', item, row);
    for (const [action, label] of [['qr', 'Show QR code'], ['delete', 'Delete link'], ['expiry', 'Change expiry']]) {
      const control = row.querySelector('.' + action);
      control.setAttribute('aria-label', label + ' for ' + code);
      control.onclick = () => openAction(action, item, row);
    }
  }

  function openAction(action, item, row) {
    if (requests.pauseForEdit()) more.disabled = false;
    actions.open(action, item, {
      renewing: row.classList.contains('expired'),
      onRemoved(message) {
        row.remove();
        onDeleted(item.code);
        showFeedback(notice, message);
        if (!list.children.length && !more.hidden) more.click();
        refreshExpiries();
      },
      onUpdated(updated) {
        if (action === 'expiry') {
          onExpiryChanged(updated);
          // Let the database decide whether the new deadline still matches.
          if (status === 'expired' || status === 'expiring-soon') {
            queueMicrotask(focusFilter);
            return loadLinks();
          }
          showFeedback(notice, updated.expiresAt ? 'Expiry updated.' : 'This link no longer expires.', 'success');
        } else {
          showFeedback(notice, updated.title ? 'Title saved.' : 'Title removed.', 'success');
        }
        const replacement = linkRow(updated);
        row.replaceWith(replacement);
        queueMicrotask(() => replacement.querySelector(action === 'title' ? '.rename' : '.expiry').focus());
        refreshExpiries();
      }
    });
  }

  function refreshExpiries() {
    // Deadlines disable actions locally. Only the server changes filter membership.
    let next = Infinity;
    if (!serverTime) return expiryTimer.stop();
    const now = serverTime();
    for (const row of list.querySelectorAll('[data-expires]:not(.expired)')) {
      const deadline = Date.parse(row.dataset.expires);
      if (deadline > now) next = Math.min(next, deadline);
      else markExpired(row);
    }
    expiryTimer.schedule(Date.now() + (next - now));
  }

  function markExpired(row) {
    row.classList.add('expired');
    row.querySelector('a').removeAttribute('href');
    row.querySelector('.copy').disabled = row.querySelector('.qr').disabled = true;
    row.querySelector('.expiry span').textContent = 'Expired · Renew';
  }

  return { show, hide };
}
