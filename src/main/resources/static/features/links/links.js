import { copyWithFeedback } from '../../shared/clipboard.js';
import { showFeedback } from '../../shared/controls.js';
import { dateLabel } from '../../shared/dateFormat.js';
import { linkSettings, listLinks, PageReadError, readLinkPage, shortUrlFor, validateListItem } from './linkApi.js';
import { createPageFeedback } from './pageFeedback.js';
import { createLinkDeadlines } from './linkDeadlines.js';
import { destinationLabel, displayShortUrl } from './linkDisplay.js';
import { INITIAL, APPEND, REFRESH, COMPLETE, BLOCKED, FAILED, LinkPages, createPageRequests } from './pageRequests.js';

function describeFilter(value) {
  const soon = value === 'expiring-soon';
  const expired = value === 'expired';
  return { value, soon, expired, hideExpired: value === 'active' || soon, reloadAfterExpiryEdit: expired || soon };
}

export function createLinkLibrary({ actions, onSessionLost, onNewLink, onDeleted, onExpiryChanged }, adapters = {}) {
  const { library = document.querySelector('#library'), read = listLinks, clock = window } = adapters;
  const ownerDocument = library.ownerDocument;
  const find = selector => library.querySelector(selector);
  const filters = find('#link-status').children;
  const list = find('#links');
  const more = find('#more');
  const notice = find('#library-message');
  const feedback = createPageFeedback(notice, more, load, listMessage, () => pages.paused);
  const deadlines = createLinkDeadlines(clock, list, focusFilter, updateVisibility,
    error => reportDisplayFailure('deadlines', error));
  const dialog = adapters.dialog ?? ownerDocument.querySelector('#manage');
  const requests = createPageRequests(() => load(REFRESH), dialog, clock, ownerDocument.defaultView);
  const records = new WeakMap();
  let filter;
  let pages;

  find('#new-link').onclick = onNewLink;

  for (const button of filters) button.onclick = () => selectStatus(button.value);

  function show() {
    library.hidden = false;
    selectStatus('all');
  }

  function listMessage() {
    if (pages.paused) return '';
    if (hasVisibleLinks()) return '';
    if (!more.hidden) return 'Load more to see earlier links.';
    return filter.value === 'all' ? 'Your first short link will appear here.' : 'No links match this filter.';
  }

  function hide() {
    requests.cancel();
    pages = null;
    deadlines.reset();
    list.replaceChildren();
    feedback.reset();
    library.hidden = true;
  }

  function selectStatus(value) {
    filter = describeFilter(value);
    find('#expiry-window').hidden = true;
    for (const button of filters) button.setAttribute('aria-pressed', button.value === value);
    feedback.reset();
    return reloadFilter();
  }

  function reloadFilter() {
    deadlines.reset(filter);
    list.replaceChildren();
    pages = new LinkPages();
    return load(INITIAL);
  }

  async function load(kind, before, { retry } = {}) {
    const request = requests.begin(kind);
    const restoreFocus = more.matches(':focus');
    const clockOnly = kind === REFRESH && pages.paused;
    if (kind !== REFRESH || retry) feedback.loading();
    let stage = 'read';
    let outcome;
    let appendedRows;
    try {
      if (request.throttled) {
        outcome = BLOCKED;
        return feedback.failed(kind, before, true);
      }
      const result = await pages.read(request, before, readPage);
      if (!request.current()) return;
      if (request.controller.signal.aborted) throw new PageReadError();
      if (!result || !request.readable()) return feedback.cancelLoading();

      stage = 'render';
      appendedRows = applyPageResult(result, kind, clockOnly);
      outcome = COMPLETE;
    } catch (error) {
      if (!request.current()) return;
      if (!(error instanceof PageReadError)) return reportDisplayFailure(stage, error);
      outcome = FAILED;
      handleReadFailure(error, request, before, clockOnly);
    } finally {
      if (request.current()) finishLoad(request, outcome, restoreFocus, appendedRows);
    }
  }

  function applyPageResult(result, kind, clockOnly) {
    // Only a fully validated set of pages can change expiry times on the current list.
    for (const { timestamp, start, received, precisionMillis } of result.samples) {
      deadlines.server.observe(timestamp, start, received, precisionMillis);
    }
    if (clockOnly) feedback.clockChanged();
    else return display(result, kind);
  }

  function handleReadFailure(error, request, before, clockOnly) {
    if (error.response?.status === 429) requests.throttle(request, error.response);
    if (clockOnly) feedback.clockChanged('Expiry times may be stale. Retrying…');
    else feedback.failed(request.kind, before, request.throttled);
  }

  function finishLoad(request, outcome, restoreFocus, appendedRows) {
    try {
      if (outcome === COMPLETE) deadlines.refresh(appendedRows);
      else deadlines.advance();
    } catch (error) {
      return reportDisplayFailure('deadlines', error);
    } finally {
      more.disabled = false;
      if (request.current()) requests.finish(request, outcome, pages.paused);
    }
    if (restoreFocus && ownerDocument.activeElement === ownerDocument.body) {
      if (more.hidden) focusFilter();
      else more.focus();
    }
  }

  function reportDisplayFailure(stage, error) {
    console.error('Link display failed', stage, error instanceof TypeError ? 'TypeError' : 'Unexpected error');
    requests.cancel();
    deadlines.reset();
    list.textContent = '';
    more.disabled = false;
    more.hidden = true;
    showFeedback(notice, 'Cannot display links. Reload the page.', 'error');
  }

  function display(result, kind) {
    if (filter.soon) {
      const hint = find('#expiry-window');
      const days = linkSettings().expiringSoonDays;
      hint.textContent = days === 1 ? 'Active links that expire within the next day.'
        : 'Active links that expire within the next ' + days + ' days.';
      hint.hidden = false;
    }
    const { links, next } = result;
    const appendedRows = kind === APPEND ? links.map(linkRow) : null;
    if (appendedRows) list.append(...appendedRows);
    else render(list, links, records, linkRow, focusFilter);
    pages.commit(kind, result);
    if (!next && more.matches(':focus')) focusFilter();
    feedback.loaded(kind, next);
    return appendedRows;
  }

  function focusFilter() {
    find('#link-status [aria-pressed=true]').focus();
  }

  async function readPage(before, request) {
    const signal = request.pageSignal();
    let start = clock.performance.now();
    const response = await read(before, filter.value, signal, () => {
      start = clock.performance.now();
    });
    const received = clock.performance.now();
    if (!request.current() || signal.aborted) return;
    if (response.status === 401) return onSessionLost('Please sign in again to see your links.');
    const { links, next, timestamp, precisionMillis } = await readLinkPage(response, before, filter.value);
    return { links, next, sample: { timestamp, start, received, precisionMillis } };
  }

  function linkRow(item) {
    const { code, targetUrl, createdAt, expiresAt } = item;
    const row = ownerDocument.querySelector('#link-row').content.firstElementChild.cloneNode(true);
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
    records.set(row, item);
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
    if (requests.pauseForEdit()) feedback.cancelLoading();
    actions.open(action, item, {
      renewing: row.classList.contains('expired'),
      onRemoved(message) {
        if (!pages) return;
        row.remove();
        pages.remove(item.code);
        onDeleted(item.code);
        feedback.show(message, 'info');
        if (!hasVisibleLinks() && !more.hidden) more.click();
        deadlines.refresh();
      },
      onUpdated(response) {
        if (!pages) return;
        const updated = validateListItem(response);
        const expiryEdit = action === 'expiry';
        const message = expiryEdit ? expiryConfirmation(updated) : titleConfirmation(updated);
        if (expiryEdit) onExpiryChanged(updated);
        // Another tab may have renewed a link while its title was being edited.
        const changedMembership = !expiryEdit && filter.value !== 'all' && updated.expiresAt !== item.expiresAt;
        const reloadExpiry = expiryEdit && (row.hidden || !row.isConnected || filter.reloadAfterExpiryEdit);
        if (changedMembership || reloadExpiry) {
          queueMicrotask(focusFilter);
          feedback.prepareReload(message);
          return reloadFilter();
        }
        feedback.show(message, 'success');
        const replacement = linkRow(updated);
        row.replaceWith(replacement);
        deadlines.refresh();
        queueMicrotask(() => {
          if (!replacement.isConnected || replacement.hidden) focusFilter();
          else replacement.querySelector(action === 'title' ? '.rename' : '.expiry').focus();
        });
      }
    });
  }

  function hasVisibleLinks() {
    return list.querySelector('li:not([hidden])') !== null;
  }

  function updateVisibility() {
    if (!['error', 'loading'].includes(notice.dataset.state)) feedback.show();
  }

  return { show, hide };
}

function expiryConfirmation(link) {
  return link.expiresAt ? 'Expiry updated.' : 'This link no longer expires.';
}

function titleConfirmation(link) {
  return link.title ? 'Title saved.' : 'Title removed.';
}

// The code already matched. Compare only the fields used by the row and its actions.
function sameRow(previous, current) {
  return previous.targetUrl === current.targetUrl && previous.title === current.title
    && previous.createdAt === current.createdAt && previous.expiresAt === current.expiresAt;
}

function render(list, links, records, linkRow, focusFilter) {
  const previous = new Map(Array.from(list.children, row => [row.dataset.code, row]));
  const rows = links.map(link => {
    const row = previous.get(link.code);
    return row && sameRow(records.get(row), link) ? row : linkRow(link);
  });
  if (rows.length === list.children.length && rows.every((row, i) => row === list.children[i])) return;
  const focused = list.querySelector('li:focus-within');
  const action = focused?.querySelector(':focus')?.dataset.action;
  list.replaceChildren(...rows);
  if (focused) {
    const row = rows.find(row => row.dataset.code === focused.dataset.code);
    const control = row?.querySelector('[data-action="' + action + '"]');
    if (control && !row.hidden) control.focus();
    else focusFilter();
  }
}
