import { setBusy, showFeedback } from '../../shared/controls.js';
import { durationPicker, isValidDuration, maximumDays } from '../../shared/durationPicker.js';
import { urlError, urlErrors } from '../../shared/webUrl.js';
import { loadPublicOrigin, readCreationBody, validateResult } from '../links/linkApi.js';
import { aliasIssue, isValidCode } from '../links/linkValidation.js';
import { createAliasEditor } from './aliasEditor.js';
import { createLinkResult } from './linkResult.js';
import { apiUrlError, showUrlError } from './urlValidation.js';

const draftStorageKey = 'shortlink-draft';
const draftLifetimeMillis = 5 * 60 * 1000;

export function createShortener({ session, actions, requestAccess, onUnauthorized, onSubmitting }) {
  const composer = document.querySelector('#composer');
  const form = document.querySelector('#shorten');
  const input = form.querySelector('input');
  const submit = form.querySelector('[type=submit]');
  let pendingDraft;
  const aliasTaken = 'This alias is already taken. Choose another one.';
  const message = document.querySelector('#message');
  const expiryToggle = document.querySelector('#expiry-toggle');
  const expiryMenu = document.querySelector('#expiry-menu');
  const duration = document.querySelector('#duration');
  const validity = durationPicker(duration, value => {
    if (value !== 'custom') applyLifetime(value);
  });
  const alias = createAliasEditor({ session, onChange: clearFeedback, focusTarget: () => input.focus() });
  const result = createLinkResult({
    session, actions, notify,
    getLifetime: () => expiryToggle.value,
    onRenewed(duration) {
      alias.set('');
      setLifetime(duration);
    }
  });

  function notify(text, state = 'info') {
    showFeedback(message, text, state);
  }

  // Keep edits in the popover separate from the duration submitted with the URL.
  expiryMenu.onbeforetoggle = event => {
    if (event.newState === 'open') validity.set(expiryToggle.value);
  };
  expiryMenu.onsubmit = event => {
    event.preventDefault();
    const value = validity.read();
    if (value) applyLifetime(value);
  };

  function applyLifetime(value) {
    if (value !== expiryToggle.value) clearFeedback();
    setLifetime(value);
    expiryMenu.hidePopover();
  }

  function lifetimeLabel(value) {
    if (value === 'never') return 'No expiry';
    const count = Number(value.slice(0, -1));
    const unit = value.at(-1);
    if (unit === 'm') return count + ' min';
    if (unit === 'h') return count + (count === 1 ? ' hour' : ' hours');
    return count + (count === 1 ? ' day' : ' days');
  }

  function setLifetime(value) {
    const label = lifetimeLabel(value);
    expiryToggle.value = value;
    expiryToggle.querySelector('span').textContent = label;
    expiryToggle.setAttribute('aria-label', 'Link expiry, ' + label);
  }

  function clearFeedback() {
    input.removeAttribute('aria-invalid');
    result.clear();
  }

  input.oninput = clearFeedback;

  function setSubmitting(busy) {
    setBusy(submit, busy);
    input.readOnly = expiryToggle.disabled = busy;
    alias.setBusy(busy);
    submit.querySelector('span').textContent = busy ? 'Shortening…' : 'Shorten link';
    onSubmitting(busy);
  }

  form.onsubmit = async event => {
    event.preventDefault();
    if (submit.disabled) return;
    expiryMenu.hidePopover?.();
    clearFeedback();
    const targetUrl = input.value.trim();
    input.value = targetUrl;
    const error = urlError(targetUrl);
    if (error) return showUrlError(input, message, error);
    alias.resetFeedback();
    const customCode = alias.value || undefined;
    const aliasProblem = customCode && aliasIssue(customCode);
    if (aliasProblem) return alias.reject(aliasProblem);
    const validFor = expiryToggle.value;
    if (!window.isSecureContext) {
      notify('Use HTTPS or localhost to create links.', 'error');
      return;
    }
    if (!session.signedIn) return requestAccess();

    await submitDraft({ targetUrl, validFor, customCode });
  };

  async function submitDraft(draft) {
    const sessionRevision = session.revision;
    // "New link" can replace a draft without ending the session.
    const isCurrent = () => pendingDraft === draft && session.revision === sessionRevision;
    pendingDraft = draft;
    setSubmitting(true);
    try {
      await loadPublicOrigin();
      if (!isCurrent()) return;
      const response = await session.createLink(draft);
      const body = await readCreationBody(response);
      if (isCurrent()) showCreationResult(response.status, body, draft);
    } catch {
      if (isCurrent()) notify('We couldn’t shorten this link. Please try again.', 'error');
    } finally {
      if (pendingDraft === draft) finishSubmission();
    }
  }

  function finishSubmission() {
    pendingDraft = null;
    setSubmitting(false);
  }

  function showCreationResult(status, body, { targetUrl, customCode }) {
    switch (status) {
      case 201:
        return showCreatedLink(body, customCode);
      case 400:
        return showInvalidRequest(body, targetUrl);
      case 401:
        return onUnauthorized();
      case 409:
        return showConflict(body, customCode);
      case 413:
        return showUrlError(input, message, { action: urlErrors.URL_TOO_LONG });
      case 429:
        return notify('Too many requests. Wait a few seconds and try again.', 'error');
      case 500:
        return showServerError(body);
      case 503:
        return notify('The service is temporarily unavailable. Please try again later.', 'error');
      default:
        throw new Error('Unexpected creation status');
    }
  }

  function showCreatedLink(created, customCode) {
    validateResult(created);
    const expectedCode = customCode ? created.code === customCode : /^[A-Za-z0-9]{8}$/.test(created.code);
    if (!expectedCode) throw new Error('Unexpected short code');
    alias.set('');
    result.show(created);
  }

  function showInvalidRequest(problem, targetUrl) {
    if (problem?.errorCode === 'INVALID_CODE') return alias.rejectInvalidCode(problem.position);
    if (problem?.errorCode === 'INVALID_EXPIRY') {
      return notify('Choose a duration from 1 minute to ' + maximumDays + ' days.', 'error');
    }
    showUrlError(input, message, apiUrlError(problem, targetUrl.length));
  }

  function showConflict(conflict, customCode) {
    if (conflict.errorCode === 'DUPLICATE_URL') {
      validateResult(conflict);
      return result.show(conflict, 'duplicate');
    }
    if (conflict.errorCode !== 'DUPLICATE_CODE') throw new Error('Unexpected conflict');
    const expiredAt = conflict.expiredAt;
    const canRenew = session.signedIn && customCode && typeof expiredAt === 'string' && Number.isFinite(Date.parse(expiredAt));
    if (canRenew) return result.show({ code: customCode, expiresAt: expiredAt }, 'expired');
    alias.reject({ action: aliasTaken });
  }

  function showServerError(problem) {
    if (problem?.errorCode !== 'CODE_GENERATION_FAILED') throw new Error('Link creation failed');
    notify('We couldn’t assign a short code. Please try again.', 'error');
  }

  function saveDraft() {
    sessionStorage.removeItem(draftStorageKey);
    const url = input.value.trim();
    if (!url || urlError(url)) return;
    const customCode = isValidCode(alias.value) ? alias.value : undefined;
    const draft = { url, customCode, validFor: expiryToggle.value, at: Date.now() };
    sessionStorage.setItem(draftStorageKey, JSON.stringify(draft));
  }

  function restoreDraft(outcome) {
    const stored = sessionStorage.getItem(draftStorageKey);
    sessionStorage.removeItem(draftStorageKey);
    const draft = JSON.parse(stored);
    if (!outcome || !Number.isFinite(draft?.at)) return;
    const expired = Date.now() - draft.at >= draftLifetimeMillis;
    if (expired || urlError(draft.url)) return;
    input.value = draft.url;
    if (isValidCode(draft.customCode)) alias.set(draft.customCode);
    setLifetime(isValidDuration(draft.validFor) ? draft.validFor : 'never');
  }

  return {
    show() {
      composer.hidden = false;
      result.refreshExpiry();
    },
    hide() {
      expiryMenu.hidePopover?.();
      result.stop();
      composer.hidden = true;
    },
    reset() {
      if (pendingDraft) finishSubmission();
      clearFeedback();
      alias.set('');
      setLifetime('never');
      input.value = '';
    },
    removeResult(code) {
      if (result.code !== code) return;
      clearFeedback();
      input.value = '';
    },
    updateResult(updated) {
      if (result.code === updated.code) result.show(updated);
    },
    get hasDraft() { return !!input.value; },
    setBusy(busy) { setBusy(submit, busy); },
    focus() { input.focus(); },
    saveDraft, restoreDraft, notify, clearFeedback
  };
}
