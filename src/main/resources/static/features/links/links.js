import { readJson, requestTimeoutMillis } from '../../core/http.js';
import { copyWithFeedback } from '../../shared/clipboard.js';
import { showFeedback } from '../../shared/controls.js';
import { dateLabel } from '../../shared/dateFormat.js';
import { listLinks, shortUrlFor } from './linkApi.js';
import { createExpiryTimer, destinationLabel, displayShortUrl } from './linkDisplay.js';
import { isValidCode, validateLink } from './linkValidation.js';
import { APPEND, REFRESH, createPageRequests } from './pageRequests.js';

const pageSize = 20;
// Leave management quota for interactive requests.
const livePages = 3;

export function createLinkLibrary({ actions, onSessionLost, onNewLink, onDeleted, onExpiryChanged }, adapters = {}) {
  const { library = document.querySelector('#library'), read = listLinks, clock = window } = adapters;
  const filters = library.querySelectorAll('#link-status button');
  const list = library.querySelector('#links');
  const more = library.querySelector('#more');
  const notice = library.querySelector('#library-message');
  const manage = adapters.dialog ?? document.querySelector('#manage');
  const expiryTimer = createExpiryTimer(refreshExpiries, clock);
  const requests = createPageRequests(() => load(REFRESH), manage, clock);
  const records = new WeakMap();
  let serverOffset;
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
    status = value;
    for (const button of filters) button.setAttribute('aria-pressed', button.value === status);
    loadLinks();
  }

  function listMessage() {
    if (requestedPages > livePages) return 'Updates paused. Select a filter to refresh.';
    if (list.children.length) return '';
    return status === 'all' ? 'Your first short link will appear here.' : 'No links match this filter.';
  }

  function hide() {
    requests.cancel();
    expiryTimer.stop();
    list.replaceChildren();
    more.onclick = null;
    showFeedback(notice, '');
    library.hidden = more.hidden = true;
  }

  function loadLinks() {
    expiryTimer.stop();
    list.replaceChildren();
    more.hidden = true;
    requestedPages = 1;
    return load('initial');
  }

  async function load(kind, before) {
    const request = requests.begin(kind);
    const restoreFocus = more === document.activeElement;
    if (kind !== REFRESH) {
      more.disabled = true;
      showFeedback(notice, 'Loading links…', 'loading');
    }
    let outcome;
    try {
      if (request.throttled) throw new Error();
      const result = await readPages(request, before);
      if (!result || !request.readable()) return;
      if (kind === APPEND) list.append(...result.links.map(linkRow));
      else render(result.links);
      showNextPage(result.next, result.depth);
      showFeedback(notice, listMessage(), 'empty');
      outcome = 'complete';
    } catch {
      if (!request.current()) return;
      outcome = 'failed';
      const message = request.throttled ? 'Too many requests. Try later.' : 'Couldn’t load your links.';
      showFeedback(notice, message, 'error');
      more.textContent = 'Try again';
      more.hidden = false;
      more.onclick = () => load(kind, before);
    } finally {
      if (request.current()) {
        refreshExpiries();
        if (requestedPages <= livePages) requests.finish(request, outcome);
        else requests.cancel();
        more.disabled = false;
        if (restoreFocus && document.activeElement === document.body) {
          if (more.hidden) focusFilter();
          else more.focus();
        }
      }
    }
  }

  // Retries keep the requested depth until a complete response arrives.
  function showNextPage(next, depth) {
    requestedPages = depth;
    if (!next && document.activeElement === more) focusFilter();
    more.hidden = !next;
    more.textContent = 'Load more';
    more.onclick = next && (() => {
      requestedPages = depth + 1;
      return load(APPEND, next);
    });
  }

  // Commit all pages together so Load more always uses the visible cursor.
  async function readPages(request, before) {
    const links = [];
    let depth = before ? requestedPages : 1;
    while (request.readable()) {
      const page = await readPage(before, request);
      if (!page || !request.readable()) return;
      links.push(...page.links);
      if (!page.next || depth === requestedPages) return { links, next: page.next, depth };
      before = page.next;
      depth++;
    }
  }

  function focusFilter() {
    library.querySelector('#link-status [aria-pressed=true]').focus({ preventScroll: true });
  }

  async function readPage(before, request) {
    const { controller } = request;
    const timeout = clock.setTimeout(() => controller.abort(), requestTimeoutMillis);
    try {
      return await fetchPage(before, request);
    } finally {
      clock.clearTimeout(timeout);
    }
  }

  async function fetchPage(before, request) {
    const response = await read(before, status, request.controller.signal);
    if (!request.current()) return;
    if (response.status === 401) return onSessionLost('Please sign in again to see your links.');
    if (response.status === 429) requests.throttle(request, response);
    const page = await readJson(response, 200);
    if (!request.current()) return;
    if (!Array.isArray(page.links) || page.links.length > pageSize ||
        (page.next != null && (!isValidCode(page.next) || page.links.length !== pageSize))) throw new Error();
    const timestamp = page.serverTimeMillis ?? (status === 'all' ? Date.parse(response.headers.get('Date')) : NaN);
    if (!Number.isFinite(timestamp)) throw new Error();
    serverOffset = timestamp - clock.performance.now();
    return page;
  }

  function render(links) {
    const previous = new Map(Array.from(list.children, row => [row.dataset.code, row]));
    const rows = links.map(link => {
      const row = previous.get(link.code);
      return row && records.get(row) === JSON.stringify(link) ? row : linkRow(link);
    });
    if (rows.length === list.children.length && rows.every((row, i) => row === list.children[i])) return;
    const focused = list.querySelector('li:focus-within');
    const action = focused?.querySelector(':focus')?.classList[0];
    list.replaceChildren(...rows);
    if (focused) {
      const row = rows.find(row => row.dataset.code === focused.dataset.code);
      if (row) row.querySelector(action ? '.' + action : 'a').focus({ preventScroll: true });
      else focusFilter();
    }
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
    row.dataset.code = code;
    records.set(row, JSON.stringify(item));
    row.querySelector('.expiry span').textContent = expiresAt ? 'Expires ' + dateLabel(expiresAt) : 'No expiry';
    const button = row.querySelector('.copy');
    button.setAttribute('aria-label', 'Copy link ' + code);
    button.onclick = () => copyWithFeedback(short, button, notice);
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
    requests.pauseForEdit();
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
    const now = serverOffset + clock.performance.now();
    for (const row of list.querySelectorAll('[data-expires]')) {
      const deadline = Date.parse(row.dataset.expires);
      const expired = status === 'expired' || deadline <= now;
      if (!expired) next = Math.min(next, deadline);
      if (row.classList.contains('expired') !== expired) setExpired(row, expired);
    }
    expiryTimer.schedule(clock.Date.now() + (next - now));
  }

  return { show, hide };
}

function setExpired(row, expired) {
  if (expired && row.querySelector('a:focus, .copy:focus, .qr:focus')) row.querySelector('.expiry').focus();
  row.classList.toggle('expired', expired);
  const link = row.querySelector('a');
  if (expired) link.removeAttribute('href');
  else link.href = shortUrlFor(row.dataset.code);
  row.querySelector('.copy').disabled = row.querySelector('.qr').disabled = expired;
  row.querySelector('.expiry span').textContent = expired ? 'Expired · Renew' : 'Expires ' + dateLabel(row.dataset.expires);
}
