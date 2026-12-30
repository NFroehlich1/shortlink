// A legacy destination can be valid for Java URI but unreadable by the browser.
// Never display the raw URL as a fallback. It may contain private query parameters.
export function destinationLabel(targetUrl) {
  try {
    const target = new URL(targetUrl);
    return target.host + target.pathname;
  } catch {
    return 'Destination unavailable';
  }
}

// Allow a line break before a long alias without changing the text copied from the page.
export function displayShortUrl(element, url) {
  const start = url.lastIndexOf('/') + 1;
  element.replaceChildren(url.slice(0, start), element.ownerDocument.createElement('wbr'), url.slice(start));
}

// Each view needs one timer, even when it displays many links. The server enforces expiry.
export function createExpiryTimer(refresh, { Date, setTimeout, clearTimeout } = window) {
  // Browsers store a timeout delay as a signed 32-bit count of milliseconds.
  const maximumDelayMillis = 2_147_483_647;
  let timer;
  function stop() {
    clearTimeout(timer);
  }
  function schedule(deadlineMillis) {
    stop();
    if (!Number.isFinite(deadlineMillis)) return;
    const remainingMillis = deadlineMillis - Date.now();
    timer = setTimeout(refresh, Math.min(remainingMillis, maximumDelayMillis));
  }
  return { schedule, stop };
}
