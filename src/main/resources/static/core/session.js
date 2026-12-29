import { request, readJson } from './http.js';

const maxSessionSeconds = 15 * 60;

// Other tabs receive only a signal to recheck their session with the server.
export function createSession({ onExpired, onRecheck }) {
  const changes = 'BroadcastChannel' in window ? new BroadcastChannel('shortlink-session') : null;
  if (changes) changes.onmessage = onRecheck;
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) onRecheck();
  });

  let viewId = null;
  let expiresAt = null;
  let expiryTimer;
  let googleEnabled = false;
  let signedIn = false;
  let admin = false;
  let revision = 0;

  function scheduleExpiry(seconds) {
    clearTimeout(expiryTimer);
    expiresAt = seconds ? Date.now() + seconds * 1000 : null;
    if (seconds) expiryTimer = setTimeout(onExpired, seconds * 1000);
  }

  function clear() {
    revision++;
    viewId = null;
    signedIn = false;
    admin = false;
    scheduleExpiry(0);
  }

  async function load() {
    const response = await request('/api/session', { credentials: 'same-origin' });
    const status = await readJson(response, 200);
    const seconds = status.remainingSeconds;
    if (!Number.isInteger(seconds) || seconds < 0 || seconds > maxSessionSeconds) throw new Error();
    const isSignedIn = status.signedIn === true;
    if (isSignedIn !== (seconds > 0)) throw new Error();
    if (isSignedIn && (typeof status.viewId !== 'string' || !status.viewId)) throw new Error();
    return {
      seconds,
      google: status.google === true,
      signedIn: isSignedIn,
      viewId: status.viewId ?? null,
      admin: isSignedIn && status.role === 'ADMIN'
    };
  }

  function matches(status) {
    return googleEnabled === status.google && signedIn === status.signedIn && viewId === status.viewId;
  }

  function apply(status) {
    googleEnabled = status.google;
    signedIn = status.signedIn;
    viewId = status.viewId;
    admin = status.admin;
    scheduleExpiry(status.seconds);
  }

  function notifyTabs() {
    changes?.postMessage('changed');
  }

  async function signOut() {
    if (!expiresAt) return;
    const response = await request('/api/session', { method: 'DELETE', credentials: 'same-origin' });
    if (response.status !== 204) throw new Error();
    notifyTabs();
  }

  function createLink(body) {
    const headers = { 'Content-Type': 'application/json', Accept: 'application/json, application/problem+json' };
    if (!signedIn) throw new Error('Sign in required');
    headers['X-Session-View'] = viewId;
    return request('/api/links', {
      method: 'POST', credentials: 'same-origin', headers, body: JSON.stringify(body)
    });
  }

  return {
    load, matches, apply, clear, notifyTabs, signOut, createLink,
    revokeAdmin() { admin = false; },
    get signedIn() { return signedIn; },
    get googleEnabled() { return googleEnabled; },
    get admin() { return admin; },
    get expiresAt() { return expiresAt; },
    get revision() { return revision; }
  };
}
