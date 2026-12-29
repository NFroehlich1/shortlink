import { availabilityCheck } from './linkApi.js';
import { maximumTitleLength, normalizeTitle } from './linkValidation.js';

const invalidTitle = 'Use a single line of up to ' + maximumTitleLength + ' characters.';
const duplicateTitle = 'You already use this title. Choose another one.';

export function createTitleEditor(field, error, session) {
  const check = availabilityCheck('title', session);
  let excludeCode, original;

  function reset() {
    check.cancel();
    error.textContent = '';
    field.removeAttribute('aria-invalid');
  }

  function showError(message, { focus = true } = {}) {
    reset();
    error.textContent = message;
    field.setAttribute('aria-invalid', 'true');
    if (focus) field.focus();
  }

  function read(options) {
    reset();
    const title = normalizeTitle(field.value);
    if (title === null) showError(invalidTitle, options);
    return title;
  }

  field.oninput = event => {
    const title = read({ focus: false });
    if (!session.signedIn || !title || title === original || event.isComposing) return;
    check.schedule({ title, excludeCode }, available => {
      if (!available) showError(duplicateTitle, { focus: false });
    });
  };
  return {
    read,
    showInvalid() { showError(invalidTitle); },
    showDuplicate() { showError(duplicateTitle); },
    set(value = '', code) {
      reset();
      field.value = original = value;
      excludeCode = code;
    }
  };
}
