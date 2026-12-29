import { urlErrors } from '../../shared/webUrl.js';
import { inputIssue, showFeedback } from '../../shared/controls.js';

export function apiUrlError(problem, length) {
  const code = problem?.errorCode;
  if (typeof code !== 'string' || !Object.hasOwn(urlErrors, code)) {
    return inputIssue(problem?.code === 'target_url_too_long' ? urlErrors.ENCODED_URL_TOO_LONG : urlErrors.INVALID_URL);
  }
  const position = problem.position;
  if (!Number.isInteger(position) || position < 1 || position > length) return inputIssue(urlErrors[code]);
  const action = code === 'INVALID_URL' ? 'check the highlighted character in the link' : urlErrors[code];
  return inputIssue(action, position - 1);
}

export function showUrlError(input, message, { action, start, end }) {
  showFeedback(message, action[0].toUpperCase() + action.slice(1) + '.', 'error');
  input.setAttribute('aria-invalid', 'true');
  input.focus();
  if (start === undefined) return;
  input.setSelectionRange(start, end ?? start + 1);
  // Selecting text does not reliably scroll a long URL into view.
  if (input.scrollWidth > input.clientWidth) {
    const context = document.createElement('canvas').getContext('2d');
    if (!context) return;
    context.font = getComputedStyle(input).font;
    input.scrollLeft = context.measureText(input.value.slice(0, start)).width - input.clientWidth / 2;
  }
}
