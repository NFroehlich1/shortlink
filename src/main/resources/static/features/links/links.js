import { readJson } from '../../core/http.js';
import { copyWithFeedback } from '../../shared/clipboard.js';
import { showFeedback } from '../../shared/controls.js';
import { dateLabel } from '../../shared/dateFormat.js';
import { listLinks, shortUrlFor } from './linkApi.js';
import { createLinkDeadlines } from './linkDeadlines.js';
import { destinationLabel, displayShortUrl } from './linkDisplay.js';
import { isValidCode, validateLink } from './linkValidation.js';
import { APPEND, REFRESH, LinkPages, createPageRequests } from './pageRequests.js';

const pageSize = 20;

class PageReadError extends Error {}

function validateListItem(item) {
  try {
    validateLink(item);
  } catch {
    throw new PageReadError();
  }
  const { targetUrl, title, createdAt } = item;
  if (typeof targetUrl !== 'string' || (title != null && typeof title !== 'string')) throw new PageReadError();
  if (!Number.isFinite(Date.parse(createdAt))) throw new PageReadError();
}

export function createLinkLibrary({ actions, onSessionLost, onNewLink, onDeleted, onExpiryChanged }, adapters = {}) {
  const { library = document.querySelector('#library'), read = listLinks, clock = window } = adapters;
  const find = selector => library.querySelector(selector);
  const filters = find('#link-status').children;
  const list = find('#links');
  const more = find('#more');
  const notice = find('#library-message');
  const deadlines = createLinkDeadlines(clock, list, focusFilter, updateVisibility);
  const dialog = adapters.dialog ?? document.querySelector('#manage');
  const requests = createPageRequests(() => load(REFRESH), dialog, clock);
  const records = new WeakMap();
  let status = 'all';
  let pages;

  find('#new-link').onclick = onNewLink;

  for (const button of filters) button.onclick = () => selectStatus(button.value);

  function show() {
    library.hidden = false;
    selectStatus('all');
  }

  function listMessage() {
    if (pages.paused) return 'Updates paused. Reselect a filter to refresh.';
    if (hasVisibleLinks()) return '';
    if (!more.hidden) return 'Load more to see earlier links.';
    return status === 'all' ? 'Your first short link will appear here.' : 'No links match this filter.';
  }

  function hide() {
    requests.cancel();
    deadlines.reset();
    list.replaceChildren();
    more.onclick = null;
    showFeedback(notice, '');
    library.hidden = more.hidden = true;
  }

  function selectStatus(value) {
    status = value;
    find('#expiry-window').hidden = status !== 'expiring-soon';
    for (const button of filters) button.setAttribute('aria-pressed', button.value === status);
    deadlines.reset(status);
    list.replaceChildren();
    more.hidden = true;
    pages = new LinkPages();
    return load('initial');
  }

  async function load(kind, before) {
    const request = requests.begin(kind);
    const restoreFocus = more.matches(':focus');
    const clockOnly = kind === REFRESH && pages.paused;
    if (kind !== REFRESH) {
      more.disabled = true;
      showFeedback(notice, 'Loading links…', 'loading');
    }
    let outcome;
    try {
      if (request.throttled) throw new PageReadError();
      if (clockOnly) await syncClock(request);
      else {
        const result = await pages.read(request, before, readPage);
        if (!result || !request.readable()) return;
        display(result, kind);
      }
      outcome = 'complete';
    } catch (error) {
      if (!request.current()) return;
      if (!(error instanceof PageReadError)) return reportDisplayFailure(error);
      outcome = 'failed';
      if (clockOnly) showClockStatus('Expiry times may be stale. Retrying…');
      else reportReadFailure(kind, before, request.throttled);
    } finally {
      if (request.current()) finishLoad(request, outcome, restoreFocus);
    }
  }

  async function syncClock(request) {
    await readPage('', request);
    if (request.current()) showClockStatus();
  }

  function finishLoad(request, outcome, restoreFocus) {
    deadlines.refresh();
    requests.finish(request, outcome, pages.paused);
    more.disabled = false;
    if (restoreFocus && document.activeElement === document.body) {
      if (more.hidden) focusFilter();
      else more.focus();
    }
  }

  function reportReadFailure(kind, before, throttled) {
    const message = throttled ? 'Too many requests. Try later.' : 'Couldn’t load your links.';
    if (kind === REFRESH && !more.hidden) {
      // Keep Load more or an outstanding append retry available during automatic recovery.
      return showFeedback(notice, pages.appendError || message, 'error');
    }
    pages.failed(kind, message);
    offerRetry(kind, before, message);
  }

  function reportDisplayFailure(error) {
    console.error('Link display failed', error instanceof TypeError ? 'TypeError' : 'Unexpected error');
    requests.cancel();
    more.disabled = false;
    more.hidden = true;
    showFeedback(notice, 'Cannot display links. Reload the page.', 'error');
  }

  function showClockStatus(warning) {
    const message = [pages.appendError, warning].filter(Boolean).join(' ');
    showFeedback(notice, message || listMessage(), message ? 'error' : 'info');
  }

  function offerRetry(kind, before, message) {
    showFeedback(notice, message, 'error');
    more.textContent = 'Try again';
    more.hidden = false;
    more.onclick = () => load(kind, before);
  }

  function display(result, kind) {
    const { links, next } = result;
    if (kind === APPEND) list.append(...links.map(linkRow));
    else render(list, links, records, linkRow, focusFilter);
    pages.commit(kind, result);
    if (pages.appendError) return offerRetry(APPEND, next, pages.appendError);
    if (!next && more.matches(':focus')) focusFilter();
    more.hidden = !next;
    showFeedback(notice, listMessage(), 'empty');
    more.textContent = 'Load more';
    more.onclick = next && (() => load(APPEND, next));
  }

  function focusFilter() {
    find('#link-status [aria-pressed=true]').focus();
  }

  async function readPage(before, request) {
    const start = clock.performance.now();
    const signal = request.pageSignal();
    let response;
    try {
      response = await read(before, status, signal);
    } catch (error) {
      if (signal.aborted || error instanceof TypeError) throw new PageReadError();
      throw error;
    }
    const received = clock.performance.now();
    const wall = clock.Date.now();
    if (!request.current()) return;
    if (response.status === 401) return onSessionLost('Please sign in again to see your links.');
    if (response.status === 429) requests.throttle(request, response);
    const page = await readJson(response, 200).catch(() => { throw new PageReadError(); });
    if (!request.current()) return;
    if (!Array.isArray(page?.links) || page.links.length > pageSize ||
        (page.next != null && (!isValidCode(page.next) || page.links.length !== pageSize))) throw new PageReadError();
    page.links.forEach(validateListItem);
    const timestamp = page.serverTimeMillis ?? (status === 'all' ? Date.parse(response.headers.get('Date')) : NaN);
    if (!Number.isFinite(timestamp)) throw new PageReadError();
    deadlines.server.observe(timestamp, start, received, wall);
    return page;
  }

  function linkRow(item) {
    const { code, targetUrl, createdAt, expiresAt } = item;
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
        if (!hasVisibleLinks() && !more.hidden) more.click();
        deadlines.refresh();
      },
      onUpdated(updated) {
        validateListItem(updated);
        if (action === 'expiry') {
          onExpiryChanged(updated);
          if (!row.isConnected || row.hidden || needsRefilter()) {
            queueMicrotask(focusFilter);
            return selectStatus(status);
          }
          showFeedback(notice, updated.expiresAt ? 'Expiry updated.' : 'This link no longer expires.', 'success');
        } else {
          showFeedback(notice, updated.title ? 'Title saved.' : 'Title removed.', 'success');
        }
        const replacement = linkRow(updated);
        row.replaceWith(replacement);
        queueMicrotask(() => replacement.querySelector(action === 'title' ? '.rename' : '.expiry').focus());
        deadlines.refresh();
      }
    });
  }

  function needsRefilter() {
    return status === 'expired' || status === 'expiring-soon';
  }

  function hasVisibleLinks() {
    return list.querySelector('li:not([hidden])') !== null;
  }

  function updateVisibility() {
    if (notice.dataset.state !== 'error') showFeedback(notice, listMessage(), 'empty');
  }

  return { show, hide };
}

function render(list, links, records, linkRow, focusFilter) {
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
    if (row) row.querySelector(action ? '.' + action : 'a').focus();
    else focusFilter();
  }
}
