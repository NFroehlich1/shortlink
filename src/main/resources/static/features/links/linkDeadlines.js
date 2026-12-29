import { dateLabel } from '../../shared/dateFormat.js';
import { createExpiryTimer } from './linkDisplay.js';
import { shortUrlFor } from './linkApi.js';

// The database sampled its clock between sending the request and receiving the headers.
// Intersect those bounds so a slower sample cannot displace a more precise one.
export class ServerClock {
  #lower = -Infinity;
  #upper = Infinity;
  #confirmed = -Infinity;
  #lastRequest = -Infinity;
  #wallOffset = 0;

  observe(timestamp, sent, received, wall = received) {
    if (!Number.isFinite(timestamp)) throw new Error('Missing server time');
    // A later request can legitimately report an earlier database clock.
    if (sent < this.#lastRequest) return;
    this.#lastRequest = sent;
    this.#wallOffset = wall - received;
    this.#confirmed = timestamp;
    const lower = timestamp - received;
    const upper = timestamp - sent;
    if (lower > this.#upper || upper < this.#lower) {
      // Sleep or a clock correction invalidated the previous interval.
      this.#lower = lower;
      this.#upper = upper;
    } else {
      this.#lower = Math.max(this.#lower, lower);
      this.#upper = Math.min(this.#upper, upper);
    }
  }

  estimate(now, wall = now) {
    // Some devices stop the monotonic clock during sleep. Only a fresh sample clears this gap.
    const gap = wall - now - this.#wallOffset;
    const elapsed = gap > 1_000 ? now + gap : now;
    return Math.max(this.#confirmed, elapsed + (this.#lower + this.#upper) / 2);
  }
}

export function createLinkDeadlines(clock, list, focusFilter, onVisibilityChange) {
  const server = new ServerClock();
  const timer = createExpiryTimer(refresh, clock);
  let status;

  function reset(filter) {
    timer.stop();
    status = filter;
  }

  function refresh() {
    const activeOnly = status === 'active' || status === 'expiring-soon';
    const now = server.estimate(clock.performance.now(), clock.Date.now());
    let next = Infinity;
    let visibilityChanged = false;
    for (const row of list.querySelectorAll('[data-expires]')) {
      const deadline = Date.parse(row.dataset.expires);
      const expired = status === 'expired' || deadline <= now;
      if (!expired) next = Math.min(next, deadline);
      // Keep the row available for a more accurate time sample, including during pagination.
      if (activeOnly && row.hidden !== expired) {
        if (expired && row.matches(':focus-within')) focusFilter();
        row.hidden = expired;
        visibilityChanged = true;
      }
      if (row.classList.contains('expired') !== expired) setExpired(row, expired);
    }
    if (visibilityChanged) onVisibilityChange();
    timer.schedule(clock.Date.now() + (next - now));
  }

  return { server, refresh, reset };
}

function setExpired(row, expired) {
  if (expired && row.querySelector('a:focus, .copy:focus, .qr:focus')) row.querySelector('.expiry').focus();
  row.classList.toggle('expired', expired);
  const anchor = row.querySelector('a');
  if (expired) anchor.removeAttribute('href');
  else anchor.href = shortUrlFor(row.dataset.code);
  row.querySelector('.copy').disabled = row.querySelector('.qr').disabled = expired;
  row.querySelector('.expiry span').textContent = expired ? 'Expired · Renew' : 'Expires ' + dateLabel(row.dataset.expires);
}
