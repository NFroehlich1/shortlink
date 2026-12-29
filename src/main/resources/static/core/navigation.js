// Views own their DOM and timers. Leaving a view cancels any pending render.
export function createNavigation({ session, shortener, links, admin, closeActions, promptSignIn }) {
  let current = shortener;

  function show(view) {
    if (view === current) return;
    closeActions();
    current.hide();
    current = view;
    current.show();
  }

  function followHash() {
    if (location.hash === '#links' && session.signedIn) return show(links);
    if (location.hash === '#admin') {
      if (session.admin) return show(admin);
      if (session.googleEnabled && !session.signedIn) return promptSignIn();
    }
    show(shortener);
  }

  function openLinks() {
    if (!session.signedIn) return;
    location.hash = 'links';
    show(links);
  }

  function startNewLink() {
    history.replaceState(null, '', '/#new');
    show(shortener);
    shortener.reset();
    shortener.focus();
  }

  function showOwnerHome() {
    if (session.admin && location.hash === '#admin') return show(admin);
    if (location.hash !== '#links' && (location.hash === '#new' || shortener.hasDraft)) {
      history.replaceState(null, '', '/#new');
      show(shortener);
      if (shortener.hasDraft) {
        shortener.notify('Signed in. You can continue editing your link.');
        shortener.focus();
      }
    } else {
      history.replaceState(null, '', '/#links');
      show(links);
    }
  }

  function reset() {
    closeActions();
    show(shortener);
  }

  window.addEventListener('hashchange', followHash);
  return { openLinks, startNewLink, showOwnerHome, reset, followHash };
}
