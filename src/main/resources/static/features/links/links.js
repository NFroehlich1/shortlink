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
    expiryTimer.stop();
    list.replaceChildren();
    more.onclick = null;
    showFeedback(notice, '');
    library.hidden = more.hidden = true;
  }

  function refreshVisibleLinks() {
    if (status === 'all') return refreshExpiries();
    if (document.hidden || manage.open) return scheduleFilterRefresh();
    loadLinks({ refresh: true });
  }

  function scheduleFilterRefresh() {
    expiryTimer.schedule(Date.now() + filterRefreshMillis);
  }

  function focusFilter() {
    library.querySelector('#link-status [aria-pressed=true]').focus({ preventScroll: true });
  }

  async function readPages(current, before, refresh) {
    const rows = [];
    let next = before;
    do {
      if (refresh && next) {
        await new Promise(resolve => setTimeout(resolve, backgroundPageDelayMillis));
        if (current !== pageRequest) return;
        if (document.hidden || manage.open) return scheduleFilterRefresh();
      }
      const response = await listLinks({ status, before: next });
      if (current !== pageRequest) return;
      if (response.status === 401) {
        onSessionLost('Please sign in again to see your links.');
        return;
      }
      const page = await readJson(response, 200);
      if (current !== pageRequest) return;
      if (!Array.isArray(page.links) || page.links.length > pageSize ||
          (page.next != null && (!isValidCode(page.next) || page.links.length !== pageSize))) throw new Error();
      rows.push(...page.links.map(linkRow));
      next = page.next;
    } while (refresh && next && rows.length < list.children.length);
    return { rows, next };
  }

  async function loadLinks({ before = '', refresh = false } = {}) {
    const current = ++pageRequest;
    expiryTimer.stop();
    if (!refresh) {
      if (!before) list.replaceChildren();
      more.hidden = true;
      showFeedback(notice, 'Loading links…', 'loading');
    }
    try {
      const result = await readPages(current, before, refresh);
      if (!result || current !== pageRequest) return;
      const { rows, next } = result;
      if (refresh) {
        if (document.hidden || manage.open) return scheduleFilterRefresh();
        const changed = rows.length !== list.children.length ||
          rows.some((row, index) => !row.isEqualNode(list.children[index]));
        const focused = document.activeElement;
        if ((changed && list.contains(focused)) || (!next && more === focused)) focusFilter();
        if (changed) list.replaceChildren(...rows);
      } else {
        list.append(...rows);
      }
      refreshExpiries();
      showFeedback(notice, list.children.length ? '' : emptyMessage(), 'empty');
      more.hidden = !next;
      more.textContent = 'Load more';
      more.onclick = next ? () => loadLinks({ before: next }) : null;
    } catch {
      if (current !== pageRequest) return;
      showFeedback(notice, 'Couldn’t load your links.', 'error');
      more.textContent = 'Try again';
      more.hidden = false;
      more.onclick = () => loadLinks({ before, refresh });
      if (status !== 'all') scheduleFilterRefresh();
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
    if (status !== 'all' && notice.dataset.state !== 'loading') {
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
