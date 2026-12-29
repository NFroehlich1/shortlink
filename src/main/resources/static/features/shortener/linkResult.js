import { copyLink } from '../../shared/clipboard.js';
import { dateLabel } from '../../shared/dateFormat.js';
import { shortUrlFor } from '../links/linkApi.js';
import { createExpiryTimer, displayShortUrl } from '../links/linkDisplay.js';

export function createLinkResult({ session, actions, notify, getLifetime, onRenewed }) {
  const duplicateUrl = document.querySelector('#duplicate-url');
  const result = document.querySelector('#result');
  const link = result.querySelector('a');
  const renew = document.querySelector('#renew');
  const copy = document.querySelector('#copy');
  const copyLabel = copy.querySelector('span');
  const resultQr = document.querySelector('#result-qr');
  const expiryTimer = createExpiryTimer(refreshExpiry);

  function setCopied(copied) {
    copy.toggleAttribute('data-copied', copied);
    copyLabel.textContent = copied ? 'Copied' : 'Copy link';
  }

  function clear() {
    expiryTimer.stop();
    duplicateUrl.hidden = true;
    result.hidden = true;
    link.removeAttribute('href');
    delete link.dataset.code;
    delete link.dataset.expires;
    copy.hidden = copy.disabled = resultQr.disabled = false;
    renew.hidden = true;
    renew.onclick = null;
    link.textContent = '';
    resultQr.hidden = true;
    resultQr.onclick = null;
    notify('');
    setCopied(false);
  }

  function refreshExpiry() {
    if (result.hidden || !link.dataset.expires) return;
    const deadline = Date.parse(link.dataset.expires);
    if (deadline <= Date.now()) showExpired();
    else expiryTimer.schedule(deadline);
  }

  function show({ code, expiresAt }, state = 'active') {
    clear();
    duplicateUrl.hidden = state !== 'duplicate';
    link.dataset.code = code;
    link.href = shortUrlFor(code);
    displayShortUrl(link, link.href);
    if (expiresAt) link.dataset.expires = expiresAt;
    result.hidden = false;
    resultQr.hidden = !session.signedIn;
    resultQr.onclick = () => actions.open('qr', { code, expiresAt });
    renew.onclick = () => actions.open('expiry', { code, expiresAt }, {
      initialDuration: getLifetime(),
      renewing: true,
      onDuplicate: existing => show(existing, 'duplicate'),
      onRemoved(text) { clear(); notify(text); },
      onUpdated(updated, duration) {
        onRenewed(duration);
        show(updated);
      }
    });
    notify(localNotice());
    if (state === 'expired') showExpired();
    else refreshExpiry();
    if (!result.closest('[hidden]')) (renew.hidden ? copy : renew).focus();
  }

  function showExpired() {
    duplicateUrl.hidden = true;
    copy.hidden = copy.disabled = resultQr.hidden = resultQr.disabled = true;
    link.removeAttribute('href');
    renew.hidden = !session.signedIn;
    notify('This link has expired.');
  }

  function localNotice() {
    const deadline = link.dataset.expires ? 'Expires ' + dateLabel(link.dataset.expires) + '.' : '';
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(link.hostname) ? 'This link only works on this device.' : '';
    return [deadline, local].filter(Boolean).join(' ');
  }

  copy.onclick = () => copyLink(link, () => {
    setCopied(true);
    notify(localNotice());
  }, () => {
    setCopied(false);
    notify('The link is selected. Copy it manually.');
  });

  return {
    get code() { return link.dataset.code; },
    show, clear, refreshExpiry,
    stop: expiryTimer.stop
  };
}
