import { readJson } from '../../core/http.js';
import { copyWithFeedback } from '../../shared/clipboard.js';
import { showFeedback } from '../../shared/controls.js';
import { dateLabel } from '../../shared/dateFormat.js';
import { listLinks, shortUrlFor } from './linkApi.js';
import { createExpiryTimer, destinationLabel, displayShortUrl } from './linkDisplay.js';
import { isValidCode, validateLink } from './linkValidation.js';

const pageSize = 20;
const filterRefreshMillis = 60_000;
// Space out background pages so they do not consume the account's entire management quota.
const backgroundPageDelayMillis = 3_000;

export function createLinkLibrary({ actions, onSessionLost, onNewLink, onDeleted, onExpiryChanged }) {
  const library = document.querySelector('#library');
  const filters = library.querySelectorAll('#link-status button');
  const list = document.querySelector('#links');
  const more = document.querySelector('#more');
  const notice = document.querySelector('#library-message');
  const manage = document.querySelector('#manage');
  const expiryTimer = createExpiryTimer(refreshVisibleLinks);
  let status = 'all';
  let pageRequest = 0;
  let refreshing = false;
  let refreshDue = 0;

  document.querySelector('#new-link').onclick = onNewLink;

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

  function emptyMessage() {
    return status === 'all' ? 'Your first short link will appear here.' : 'No links match this filter.';
  }

  function hide() {
    pageRequest++;
    refreshing = false;
    expiryTimer.stop();
    list.replaceChildren();
    more.onclick = null;
    showFeedback(notice, '');
    library.hidden = more.hidden = true;
  }

  function refreshVisibleLinks() {
    if (status === 'all') return refreshExpiries();
    if (document.hidden || manage.open) {
      refreshDue = performance.now() + filterRefreshMillis;
      return scheduleFilterRefresh();
    }
    loadLinks({ refresh: true });
  }

  function scheduleFilterRefresh() {
    const remaining = Math.max(0, refreshDue - performance.now());
    expiryTimer.schedule(Date.now() + remaining);
  }

  function focusFilter() {
    library.querySelector('#link-status [aria-pressed=true]').focus({ preventScroll: true });
  }

  async function readPage(before, current) {
    const response = await listLinks({ status, before });
    if (current !== pageRequest) return;
    if (response.status === 401) {
      onSessionLost('Please sign in again to see your links.');
      return;
    }
    const page = await readJson(response, 200);
    if (current !== pageRequest) return;
    if (!Array.isArray(page.links) || page.links.length > pageSize ||
        (page.next != null && (!isValidCode(page.next) || page.links.length !== pageSize))) throw new Error();
    return { rows: page.links.map(linkRow), next: page.next };
  }

  // Publish each refreshed page immediately. Only keep a later page behind a known cursor.
  function replacePage(offset, rows, next) {
    const replaced = [];
    for (let row = list.children[offset]; row; row = row.nextElementSibling) {
      replaced.push(row);
      if (row.dataset.code === next) break;
    }
    const tail = list.children[offset + replaced.length];
    if (rows.length !== replaced.length || rows.some((row, i) => !row.isEqualNode(replaced[i]))) {
      if (replaced.some(row => row.contains(document.activeElement))) focusFilter();
      for (const row of replaced) row.remove();
      if (tail) tail.before(...rows);
      else list.append(...rows);
    }
    return Boolean(tail);
  }

  function showNextPage(next) {
    if (!next && more === document.activeElement) focusFilter();
    more.hidden = !next;
    more.textContent = 'Load more';
    more.onclick = next ? () => loadLinks({ before: next }) : null;
  }

  async function loadLinks({ before = '', refresh = false } = {}) {
    const current = ++pageRequest;
    refreshing = refresh;
    // All links must still expire while a later page is loading.
    if (status !== 'all' || !before) expiryTimer.stop();
    // Appending a page must not postpone an existing deadline.
    if (!before) refreshDue = performance.now() + filterRefreshMillis;
    if (!refresh) {
      if (!before) list.replaceChildren();
      more.hidden = true;
      showFeedback(notice, 'Loading links…', 'loading');
    }
    try {
      const loaded = list.children.length;
      let offset = 0;
      let cursor = before;
      do {
        const page = await readPage(cursor, current);
        if (!page || current !== pageRequest) return;
        if (refresh && (document.hidden || manage.open)) return;
        if (refresh) {
          const keptLaterPages = replacePage(offset, page.rows, page.next);
          if (!keptLaterPages) showNextPage(page.next);
        } else {
          list.append(...page.rows);
          showNextPage(page.next);
        }
        offset += page.rows.length;
        cursor = page.next;
        if (!refresh || !cursor || offset >= loaded) break;
        await new Promise(resolve => setTimeout(resolve, backgroundPageDelayMillis));
      } while (current === pageRequest && !document.hidden && !manage.open);
      if (current === pageRequest) showFeedback(notice, list.children.length ? '' : emptyMessage(), 'empty');
    } catch {
      if (current !== pageRequest) return;
      showFeedback(notice, 'Couldn’t load your links.', 'error');
      more.textContent = 'Try again';
      more.hidden = false;
      more.onclick = () => loadLinks({ before, refresh });
    } finally {
      if (current === pageRequest) {
        refreshing = false;
        refreshExpiries();
      }
    }
  }

  function linkRow(item) {
    const { code, targetUrl, createdAt, expiresAt, title } = item;
    validateLink(item);
    if (typeof targetUrl !== 'string' || (title != null && typeof title !== 'string')) throw new Error();
    const row = document.querySelector('#link-row').content.firstElementChild.cloneNode(true);
    row.dataset.code = code;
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
    // Invalidate an in-flight refresh before it can overwrite a saved edit.
    if (refreshing) {
      refreshing = false;
      pageRequest++;
      scheduleFilterRefresh();
    }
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
    // Only the server decides which links belong in a filtered list, even when it is empty.
    if (status !== 'all') return scheduleFilterRefresh();
    let next = Infinity;
    const now = Date.now();
    for (const row of list.querySelectorAll('[data-expires]:not(.expired)')) {
      const deadline = Date.parse(row.dataset.expires);
      if (deadline > now) next = Math.min(next, deadline);
      else markExpired(row);
    }
    expiryTimer.schedule(next);
  }

  function markExpired(row) {
    row.classList.add('expired');
    row.querySelector('a').removeAttribute('href');
    row.querySelector('.copy').disabled = row.querySelector('.qr').disabled = true;
    row.querySelector('.expiry span').textContent = 'Expired · Renew';
  }

  return { show, hide };
}
