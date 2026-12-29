import { readJson } from '../../core/http.js';
import { copyWithFeedback } from '../../shared/clipboard.js';
import { setBusy } from '../../shared/controls.js';
import { dateLabel } from '../../shared/dateFormat.js';
import { durationPicker } from '../../shared/durationPicker.js';
import { shortUrlFor, updateLink, validateResult } from './linkApi.js';
import { displayShortUrl } from './linkDisplay.js';
import { createTitleEditor } from './titleEditor.js';
import { maximumTitleLength, validateLink } from './linkValidation.js';

// The caller decides how a saved link appears in the list or in the shortening result.
export function createLinkActions({ session, onSessionLost, duplicateMessage }) {
  const manage = document.querySelector('#manage');
  const confirmAction = document.querySelector('#confirm');
  const editTitle = document.querySelector('#edit-title');
  const savedTitle = createTitleEditor(editTitle, document.querySelector('#edit-title-error'), session);
  const duration = document.querySelector('#duration');
  const editDuration = duration.cloneNode(true);
  editDuration.removeAttribute('id');
  editDuration.querySelector('[type=submit]').remove();
  document.querySelector('#manage-help').after(editDuration);
  const editValidity = durationPicker(editDuration, () => { confirmAction.disabled = false; });
  const dismiss = document.querySelector('#dismiss');
  const manageError = document.querySelector('#manage-error');
  const manageExisting = document.querySelector('#manage-existing');
  const qrImage = document.querySelector('#qr-image');
  const download = document.querySelector('#download');
  const help = document.querySelector('#manage-help');
  let dialogRevision = 0;

  dismiss.onclick = () => manage.close();
  editTitle.onkeydown = event => {
    if (event.key === 'Enter' && !event.isComposing) confirmAction.click();
  };
  manage.oncancel = event => { if (dismiss.disabled) event.preventDefault(); };
  manage.onclose = () => {
    if (manage.open) return;
    dialogRevision++;
    setSaving(false);
    savedTitle.set();
    confirmAction.onclick = null;
    qrImage.onload = qrImage.onerror = null;
    qrImage.removeAttribute('src');
    download.removeAttribute('href');
    document.querySelector('#manage-url').textContent = '';
    manageExisting.hidden = true;
    manageExisting.removeAttribute('href');
    manageExisting.textContent = '';
  };

  function setSaving(saving) {
    setBusy(confirmAction, saving);
    dismiss.disabled = editDuration.inert = editTitle.readOnly = saving;
  }

  function showActiveLink(existing) {
    document.querySelector('#manage-title').textContent = 'Active link found';
    document.querySelector('#manage-url').textContent = '';
    help.textContent = duplicateMessage;
    editDuration.hidden = true;
    manageError.textContent = '';
    manageExisting.href = existing.shortUrl;
    displayShortUrl(manageExisting, manageExisting.href);
    manageExisting.hidden = false;
    dismiss.textContent = 'Close';
    confirmAction.textContent = 'Copy link';
    confirmAction.onclick = () => copyWithFeedback(manageExisting, confirmAction, manageError);
    manageExisting.focus();
  }

  function showQrCode(code) {
    help.textContent = ['localhost', '127.0.0.1', '[::1]'].includes(new URL(shortUrlFor(code)).hostname)
      ? 'This QR code points to localhost. It only works on the device running Shortlink.'
      : 'Scan to open your short link. The same expiry applies to this QR code.';
    qrImage.onload = () => {
      download.href = qrImage.src;
      download.download = 'shortlink-' + code + '.png';
      download.hidden = qrImage.hidden = false;
    };
    qrImage.onerror = () => {
      manageError.textContent = 'QR code unavailable. Check that the link is active and you’re signed in.';
    };
    qrImage.src = '/api/links/' + code + '/qr.png';
  }

  function resetDialogControls(action, initialDuration) {
    dismiss.textContent = action === 'qr' ? 'Close' : 'Cancel';
    confirmAction.textContent = 'Save changes';
    confirmAction.hidden = action === 'qr';
    confirmAction.disabled = action === 'expiry' && !initialDuration;
    confirmAction.classList.toggle('button--danger', action === 'delete');
    confirmAction.classList.toggle('button--primary', action !== 'delete');
    editDuration.hidden = action !== 'expiry';
    editTitle.hidden = action !== 'title';
    download.hidden = qrImage.hidden = true;
  }

  function prepareDialog(action, item, { renewing = false, initialDuration = null }) {
    const title = document.querySelector('#manage-title');
    const { code, expiresAt } = item;
    resetDialogControls(action, initialDuration);
    switch (action) {
      case 'qr':
        title.textContent = 'QR code';
        showQrCode(code);
        break;
      case 'title':
        title.textContent = item.title ? 'Edit title' : 'Add title';
        help.textContent = item.title ? 'Leave the field blank to remove the title. The short link stays the same.'
          : 'Give this link a private title of up to ' + maximumTitleLength + ' characters.';
        savedTitle.set(item.title || '', code);
        break;
      case 'delete':
        title.textContent = 'Delete link?';
        confirmAction.textContent = 'Delete link';
        help.textContent = 'This permanently removes the destination. The short link and any printed QR codes will stop working.';
        break;
      case 'expiry':
        title.textContent = renewing ? 'Renew link' : 'Link expiry';
        if (renewing) confirmAction.textContent = 'Renew link';
        const prefix = renewing ? 'Expired ' : 'Expires ';
        const deadline = expiresAt ? prefix + dateLabel(expiresAt) + '.' : 'This link has no expiry.';
        help.textContent = deadline + ' The new duration starts when you save.';
        editValidity.set(initialDuration);
        break;
    }
  }

  function open(action, item, callbacks = {}) {
    if (!session.signedIn || manage.open) return;
    const revision = ++dialogRevision;
    setSaving(false);
    manage.dataset.action = action;
    manageExisting.hidden = true;
    manageError.textContent = '';
    displayShortUrl(document.querySelector('#manage-url'), shortUrlFor(item.code));
    prepareDialog(action, item, callbacks);
    confirmAction.onclick = action === 'qr' ? null : () => save(action, item.code, callbacks, revision);
    manage.showModal();
    if (action === 'title') {
      editTitle.focus();
      editTitle.select();
    }
  }

  function readChange(action) {
    if (action === 'title') return savedTitle.read();
    if (action === 'expiry') return editValidity.read();
    return '';
  }

  async function showRenewalConflict(response, callbacks, stillOpen) {
    const existing = await readJson(response, 409, 'application/problem+json');
    if (!stillOpen()) return;
    if (existing.errorCode !== 'DUPLICATE_URL') throw new Error();
    validateResult(existing);
    if (!callbacks.onDuplicate) return showActiveLink(existing);
    manage.close();
    callbacks.onDuplicate(existing);
  }

  async function handleSaveResponse(response, { action, code, value }, callbacks, stillOpen) {
    const deleting = action === 'delete';
    const renaming = action === 'title';
    if (response.status === 401) return onSessionLost('Please sign in again to manage your links.');
    if (renaming && response.status === 409) return savedTitle.showDuplicate();
    if (renaming && response.status === 400) return savedTitle.showInvalid();
    if (action === 'expiry' && response.status === 409) return showRenewalConflict(response, callbacks, stillOpen);
    if (response.status === 404 || (deleting && response.status === 204)) {
      manage.close();
      return callbacks.onRemoved(response.status === 404 ? 'This link no longer exists.' : 'Link deleted.');
    }
    if (!deleting && response.status === 200) {
      const updated = await readJson(response, 200);
      if (!stillOpen()) return;
      validateLink(updated);
      if (updated.code !== code) throw new Error('Unexpected link');
      callbacks.onUpdated(updated, value);
      manage.close();
      return;
    }
    manageError.textContent = response.status === 429
      ? 'Please wait a moment and try again.' : 'Couldn’t save your changes. Please try again.';
  }

  async function save(action, code, callbacks, revision) {
    const stillOpen = () => manage.open && revision === dialogRevision;
    const value = readChange(action);
    if (value === null) return;
    setSaving(true);
    try {
      const response = await updateLink(code, action, value);
      if (!stillOpen()) return;
      await handleSaveResponse(response, { action, code, value }, callbacks, stillOpen);
    } catch {
      if (stillOpen()) manageError.textContent = 'Couldn’t confirm the change. Reload your links to check.';
    } finally {
      if (revision === dialogRevision) setSaving(false);
    }
  }

  return { open, close() { manage.close(); } };
}
