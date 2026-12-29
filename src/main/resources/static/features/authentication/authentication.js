import { setBusy } from '../../shared/controls.js';

const loginErrors = new Map([
  ['denied', 'Sign in with a verified Google account.'],
  ['browser', 'The sign-in cookie was missing or didn’t match. Allow cookies and sign in again in this browser.'],
  ['expired', 'This sign-in attempt has ended. Start a new one from this tab.'],
  ['cancelled', 'Sign-in was cancelled.'],
  ['success', 'No active session. Allow cookies for this site and sign in again.']
]);

export function createAuthentication({ session, shortener, navigation, admin }) {
  const signOut = document.querySelector('#sign-out');
  const account = document.querySelector('#account');
  const adminNav = document.querySelector('#admin-nav');
  const signin = document.querySelector('#signin');
  let sessionCheck = 0;

  function renderSession() {
    signOut.hidden = !session.signedIn;
    if (session.expiresAt) {
      const expiry = new Date(session.expiresAt);
      signOut.title = 'Signed in until ' + expiry.toLocaleTimeString('en', { hour: 'numeric', minute: '2-digit' });
    } else signOut.removeAttribute('title');
    account.hidden = !session.googleEnabled;
    account.textContent = session.signedIn ? 'My links' : 'Sign in';
    adminNav.hidden = !session.admin;
  }

  function forgetSession() {
    sessionCheck++;
    if (session.signedIn) shortener.reset();
    session.clear();
    signin.close();
    navigation.reset();
    renderSession();
  }

  function sessionLost(message = 'Your session has ended.') {
    forgetSession();
    shortener.clearFeedback();
    shortener.notify(message, 'error');
  }

  function creationDenied() {
    forgetSession();
    signin.showModal();
  }

  function restoreDestination(outcome) {
    try {
      if (outcome === 'success' && session.admin && sessionStorage.getItem('shortlink-admin')) {
        history.replaceState(null, '', '/#admin');
      }
      sessionStorage.removeItem('shortlink-admin');
      shortener.restoreDraft(outcome);
    } catch { /* Sign-in still works with storage disabled. */ }
  }

  function applySession(status) {
    session.apply(status);
    renderSession();
  }

  // Keep pagination only for the same login.
  function refreshCurrentSession(status) {
    applySession(status);
    if (!admin.visible) return;
    if (session.admin) admin.refresh();
    else navigation.openLinks();
  }

  function showOwnerHome(outcome) {
    signin.close();
    if (outcome === 'success') session.notifyTabs();
    navigation.showOwnerHome();
  }

  function showSignedOutPage({ outcome, recheck, expired }) {
    const requestedAdmin = location.hash === '#admin' && session.googleEnabled;
    if (requestedAdmin && !outcome && !recheck) signin.showModal();
    if (outcome || location.hash === '#links') history.replaceState(null, '', '/');
    if (outcome) {
      const message = loginErrors.get(outcome) ?? 'Sign-in didn’t finish. Start again from this tab.';
      shortener.notify(message, 'error');
    } else if (expired) {
      shortener.clearFeedback();
      shortener.notify('Your session has ended.', 'error');
    }
  }

  function replaceSession(status, { recheck }) {
    const expired = !!session.expiresAt && !status.seconds;
    forgetSession();
    applySession(status);
    const outcome = new URLSearchParams(location.search).get('login');
    if (!recheck) restoreDestination(outcome);
    if (session.signedIn) showOwnerHome(outcome);
    else showSignedOutPage({ outcome, recheck, expired });
  }

  async function restoreSession({ recheck = false } = {}) {
    if (!window.isSecureContext) return;
    const current = ++sessionCheck;
    const outdated = () => current !== sessionCheck;
    if (!recheck) shortener.setBusy(true);
    try {
      const status = await session.load();
      if (outdated()) return;
      if (recheck && session.matches(status)) refreshCurrentSession(status);
      else replaceSession(status, { recheck });
    } catch {
      if (outdated()) return;
      sessionLost('Couldn’t check your session. Reload the page to try again.');
    } finally {
      if (!recheck) shortener.setBusy(false);
    }
  }

  signOut.onclick = async () => {
    shortener.reset();
    if (session.signedIn) {
      setBusy(signOut, true);
      shortener.setBusy(true);
      try {
        await session.signOut();
      } catch {
        shortener.notify('Couldn’t sign out. Check your connection and try again.', 'error');
        return;
      } finally {
        setBusy(signOut, false);
        shortener.setBusy(false);
      }
    }
    forgetSession();
    if (location.hash) history.replaceState(null, '', '/');
    shortener.focus();
  };

  window.addEventListener('pagehide', forgetSession);
  window.addEventListener('pageshow', event => { if (event.persisted) restoreSession(); });
  account.onclick = () => session.signedIn ? navigation.openLinks() : signin.showModal();
  document.querySelector('#close-signin').onclick = () => signin.close();
  document.querySelector('#google').onclick = () => {
    signin.close();
    try {
      if (location.hash === '#admin') sessionStorage.setItem('shortlink-admin', '1');
      else sessionStorage.removeItem('shortlink-admin');
      shortener.saveDraft();
    } catch { /* Storage can be disabled. */ }
  };

  return {
    restoreSession, sessionLost, creationDenied,
    requestAccess() {
      if (session.googleEnabled) signin.showModal();
      else shortener.notify('Google sign-in is unavailable. Contact the site administrator.', 'error');
    },
    setSubmitting(busy) { signOut.disabled = busy; },
    revokeAdmin() {
      session.revokeAdmin();
      renderSession();
      navigation.openLinks();
    }
  };
}
