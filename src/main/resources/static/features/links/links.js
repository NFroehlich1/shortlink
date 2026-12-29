import { readJson } from '../../core/http.js';
import { copyWithFeedback } from '../../shared/clipboard.js';
import { showFeedback } from '../../shared/controls.js';
import { dateLabel } from '../../shared/dateFormat.js';
import { listLinks, shortUrlFor } from './linkApi.js';
import { createExpiryTimer, destinationLabel, displayShortUrl } from './linkDisplay.js';
import { isValidCode, validateLink } from './linkValidation.js';

const pageSize = 20;

export function createLinkLibrary({ actions, onSessionLost, onNewLink, onDeleted, onExpiryChanged }) {
  const library = document.querySelector('#library');
  const list = document.querySelector('#links');
  const more = document.querySelector('#more');
  const notice = document.querySelector('#library-message');
  const expiryTimer = createExpiryTimer(refreshExpiries);
  let pageRequest = 0;

  document.querySelector('#new-link').onclick = onNewLink;

  function show() {
    library.hidden = false;
    loadLinks();
  }

  function hide() {
    pageRequest++;
    expiryTimer.stop();
    list.replaceChildren();
    more.onclick = null;
    showFeedback(notice, '');
    library.hidden = more.hidden = true;
  }

  async function loadLinks(before = '') {
    const current = ++pageRequest;
    more.hidden = true;
    showFeedback(notice, 'Loading links…', 'loading');
    try {
      const response = await listLinks(before);
      if (current !== pageRequest) return;
      if (response.status === 401) return onSessionLost('Please sign in again to see your links.');
      const page = await readJson(response, 200);
      if (current !== pageRequest) return;
      if (!Array.isArray(page.links) || page.links.length > pageSize ||
          (page.next != null && !isValidCode(page.next))) throw new Error();
      const rows = page.links.map(linkRow);
      list.append(...rows);
      refreshExpiries();
      showFeedback(notice, list.children.length ? '' : 'Your first short link will appear here.', 'empty');
      more.hidden = !page.next;
      more.textContent = 'Load more';
      const next = page.next;
      more.onclick = next ? () => loadLinks(next) : null;
    } catch {
      if (current !== pageRequest) return;
      showFeedback(notice, 'Couldn’t load your links.', 'error');
      more.textContent = 'Try again';
      more.hidden = false;
      more.onclick = () => loadLinks(before);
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
        row.replaceWith(linkRow(updated));
        if (action === 'expiry') {
          onExpiryChanged(updated);
          showFeedback(notice, updated.expiresAt ? 'Expiry updated.' : 'This link no longer expires.', 'success');
        } else {
          showFeedback(notice, updated.title ? 'Title saved.' : 'Title removed.', 'success');
        }
        refreshExpiries();
      }
    });
  }

  function refreshExpiries() {
    let next = Infinity;
    const now = Date.now();
    for (const row of list.querySelectorAll('[data-expires]:not(.expired)')) {
      const deadline = Date.parse(row.dataset.expires);
      if (deadline > now) {
        next = Math.min(next, deadline);
        continue;
      }
      row.classList.add('expired');
      row.querySelector('a').removeAttribute('href');
      row.querySelector('.copy').disabled = row.querySelector('.qr').disabled = true;
      row.querySelector('.expiry span').textContent = 'Expired · Renew';
    }
    expiryTimer.schedule(next);
  }

  return { show, hide };
}
