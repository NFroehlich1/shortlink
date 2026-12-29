import { showFeedback } from '../../shared/controls.js';
import { APPEND, REFRESH } from './pageRequests.js';

// Loading older rows cannot repair a failed refresh of the rows already on screen.
export function createPageFeedback(notice, more, load, listMessage) {
  let refreshWarning = '';
  let appendError = '';
  let clockWarning = '';

  function reset() {
    refreshWarning = appendError = clockWarning = '';
    more.hidden = true;
    more.onclick = null;
    showFeedback(notice, '');
  }

  function loading() {
    more.disabled = true;
    show('Loading links…', 'loading');
  }

  function show(message = listMessage(), state = 'empty') {
    const warning = [refreshWarning, appendError, clockWarning].filter(Boolean).join(' ');
    if (warning && state === 'loading') showFeedback(notice, warning + ' ' + message, state);
    else if (warning) showFeedback(notice, warning, 'error');
    else showFeedback(notice, message, state);
  }

  function retry(kind, before) {
    more.hidden = false;
    more.textContent = 'Try again';
    more.onclick = () => load(kind, before, { retry: true });
  }

  function failed(kind, before, throttled) {
    const message = throttled ? 'Too many requests. Try later.' : 'Couldn’t load your links.';
    if (kind === REFRESH) {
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
    if (kind !== APPEND) refreshWarning = '';
    if (kind !== REFRESH || !next) appendError = '';
    clockWarning = '';
    if (appendError) retry(APPEND, next);
    else {
      more.hidden = !next;
      more.textContent = 'Load more';
      more.onclick = next && (() => load(APPEND, next));
    }
    show();
  }

  return { reset, loading, failed, clockChanged, loaded, show };
}
