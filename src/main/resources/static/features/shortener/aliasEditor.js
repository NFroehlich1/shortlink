import { aliasIssue, aliasFormatHint } from '../links/linkValidation.js';
import { availabilityCheck, loadPublicOrigin } from '../links/linkApi.js';

export function createAliasEditor({ session, onChange, focusTarget }) {
  const addAlias = document.querySelector('#add-alias');
  const newAlias = document.querySelector('#new-alias');
  const clearAlias = document.querySelector('#clear-alias');
  const aliasField = document.querySelector('#custom-code');
  const aliasError = document.querySelector('#alias-error');
  const aliasHelp = document.querySelector('#alias-help');
  const aliasHint = aliasFormatHint + ' ' + aliasHelp.textContent;
  const aliasCheck = availabilityCheck('code', session);

  function resetAliasFeedback() {
    aliasCheck.cancel();
    aliasHelp.hidden = false;
    aliasHelp.removeAttribute('data-available');
    aliasHelp.textContent = aliasHint;
    aliasError.textContent = '';
    aliasField.removeAttribute('aria-invalid');
  }

  function rejectAlias({ action, start, end }, { focus = true } = {}) {
    aliasHelp.hidden = true;
    aliasError.textContent = action;
    aliasField.setAttribute('aria-invalid', 'true');
    if (!focus) return;
    aliasField.focus();
    if (start === undefined) aliasField.select();
    else aliasField.setSelectionRange(start, end ?? start + 1);
  }

  aliasField.oninput = event => {
    onChange();
    resetAliasFeedback();
    const customCode = aliasField.value;
    if (event.isComposing || !customCode) return;
    const error = aliasIssue(customCode);
    if (error) return rejectAlias(error, { focus: false });
    if (session.signedIn) aliasCheck.schedule({ customCode }, available => {
      if (!available) return rejectAlias({ action: 'This alias is already taken. Submit the original URL to find your link.' }, { focus: false });
      aliasHelp.setAttribute('data-available', '');
      aliasHelp.textContent = 'This alias is available.';
    });
  };

  async function showAlias(visible) {
    newAlias.hidden = !visible;
    addAlias.hidden = visible;
    resetAliasFeedback();
    if (!visible) {
      aliasField.value = '';
      return;
    }
    try {
      const publicOrigin = await loadPublicOrigin();
      document.querySelector('#alias-prefix span').textContent = new URL(publicOrigin).host;
    } catch { /* Keep the /r/ prefix and retry when the user submits. */ }
  }

  addAlias.onclick = () => {
    onChange();
    showAlias(true);
    aliasField.focus();
  };
  clearAlias.onclick = () => {
    showAlias(false);
    onChange();
    focusTarget();
  };

  return {
    get value() { return aliasField.value; },
    set(value) {
      showAlias(!!value);
      aliasField.value = value || '';
    },
    setBusy(busy) {
      addAlias.disabled = clearAlias.disabled = aliasField.readOnly = busy;
    },
    reject: rejectAlias,
    rejectInvalidCode(position) {
      const inRange = Number.isInteger(position) && position >= 1 && position <= aliasField.value.length;
      rejectAlias({ action: aliasFormatHint, start: inRange ? position - 1 : undefined });
    },
    resetFeedback: resetAliasFeedback
  };
}
