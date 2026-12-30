import { showFeedback } from '../../shared/controls.js';
import { INITIAL, APPEND, REFRESH } from './pageRequests.js';

// Loading older rows cannot repair a failed refresh of the rows already on screen.
export function createPageFeedback(notice, more, load, listMessage, isPaused = () => false) {
  let initialError = '';
  let refreshWarning = '';
  let appendError = '';
  let clockWarning = '';
  let pendingConfirmation = '';

  function reset(confirmation = '') {
    // Reloading after a save is still the same filter. Retain its warning until the read succeeds.
    pendingConfirmation = confirmation;
    if (!confirmation) refreshWarning = '';
    initialError = appendError = clockWarning = '';
    more.hidden = true;
    more.disabled = false;
    more.onclick = null;
    showFeedback(notice, '');
  }

  function loading() {
    more.disabled = true;
    show('Loading links…', 'loading');
  }

  function cancelLoading() {
    more.disabled = false;
    if (notice.dataset.state === 'loading') show();
  }

  function show(message = listMessage(), state = 'empty') {
    const messages = [initialError || refreshWarning, appendError, clockWarning].filter(Boolean);
    if (initialError && refreshWarning) messages.push('Results may be stale.');
    const actionConfirmed = state === 'success' || state === 'info';
    if (messages.length && state !== 'loading') {
      if (actionConfirmed) messages.unshift(message);
      state = 'error';
    } else {
      messages.push(message);
    }
    if (pendingConfirmation) {
      messages.unshift(pendingConfirmation);
      if (state === 'empty') state = 'success';
    }
    if (isPaused()) messages.push('Updates paused. Reselect a filter to refresh.');
    showFeedback(notice, messages.filter(Boolean).join(' '), state);
  }

  function retry(kind, before) {
    more.hidden = false;
    more.textContent = 'Try again';
    more.onclick = () => load(kind, before, { retry: true });
  }

  function failed(kind, before, throttled) {
    const message = throttled ? 'Too many requests. Try later.' : 'Couldn’t load your links.';
    if (kind === INITIAL || initialError) {
      initialError = message;
      retry(INITIAL, before);
    } else if (kind === REFRESH) {
      refreshWarning = message + ' Results may be stale.';
      if (more.hidden) retry(kind, before);
    } else {
      if (kind === APPEND) appendError = message;
      retry(kind, before);
    }
    show(message, 'error');
  }

  function clockChanged(warning = '') {
    clockWarning = warning;
    show();
  }

  function loaded(kind, next) {
    if (kind !== APPEND) initialError = refreshWarning = '';
    if (kind !== REFRESH || !next) appendError = '';
    clockWarning = '';
    if (appendError) retry(APPEND, next);
    else {
      more.hidden = !next;
      more.textContent = 'Load more';
      more.onclick = next && (() => load(APPEND, next));
    }
    show();
    pendingConfirmation = '';
  }

  return { reset, loading, cancelLoading, failed, clockChanged, loaded, show };
}
