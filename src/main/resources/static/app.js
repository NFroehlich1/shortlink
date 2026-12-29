import { createSession } from './core/session.js';
import { createNavigation } from './core/navigation.js';
import { createAuthentication } from './features/authentication/authentication.js';
import { createShortener } from './features/shortener/shortener.js';
import { createLinkActions } from './features/links/linkActions.js';
import { createLinkLibrary } from './features/links/links.js';
import { createAdmin } from './features/admin/admin.js';

const theme = document.querySelector('#theme');
function setDark(active) {
  document.body.classList.toggle('dark', active);
  theme.setAttribute('aria-pressed', active);
}

setDark(matchMedia('(prefers-color-scheme: dark)').matches);
theme.onclick = () => setDark(!document.body.classList.contains('dark'));

// Only this entry point connects the views. Callbacks run after initialization.
const onSessionLost = message => authentication.sessionLost(message);
const session = createSession({
  onExpired: onSessionLost,
  onRecheck: () => authentication.restoreSession({ recheck: true })
});

const actions = createLinkActions({
  session, onSessionLost,
  duplicateMessage: document.querySelector('#duplicate-url').textContent
});
const shortener = createShortener({
  session, actions,
  requestAccess: () => authentication.requestAccess(),
  onUnauthorized: () => authentication.creationDenied(),
  onSubmitting: busy => authentication.setSubmitting(busy)
});
const links = createLinkLibrary({
  actions, onSessionLost,
  onNewLink: () => navigation.startNewLink(),
  onDeleted: shortener.removeResult,
  onExpiryChanged: shortener.updateResult
});
const admin = createAdmin({
  onSessionLost,
  onAccessRevoked: () => authentication.revokeAdmin()
});

const navigation = createNavigation({
  session, shortener, links, admin,
  closeActions: actions.close,
  promptSignIn: () => authentication.requestAccess()
});
const authentication = createAuthentication({ session, navigation, shortener, admin });
authentication.restoreSession();
