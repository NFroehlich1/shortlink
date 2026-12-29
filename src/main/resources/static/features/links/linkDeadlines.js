import { dateLabel } from '../../shared/dateFormat.js';
import { createExpiryTimer } from './linkDisplay.js';
import { linkSettings, shortUrlFor } from './linkApi.js';

// The database sampled its clock between sending the request and receiving the headers.
// Intersect those bounds so a slower sample cannot displace a more precise one.
export class ServerClock {
  #lower = -Infinity;
  #upper = Infinity;
  #confirmed = -Infinity;
  #lastRequest = -Infinity;

  observe(timestamp, sent, received) {
    if (!Number.isFinite(timestamp)) throw new Error('Missing server time');
    // A later request can legitimately report an earlier database clock.
    if (sent < this.#lastRequest) return;
    this.#lastRequest = sent;
    this.#confirmed = timestamp;
    const lower = timestamp - received;
    // Unix milliseconds are truncated. The actual sample is in [timestamp, timestamp + 1).
    const upper = timestamp + 1 - sent;
    if (lower >= this.#upper || upper <= this.#lower) {
      // Sleep or a clock correction invalidated the previous interval.
      this.#lower = lower;
      this.#upper = upper;
    } else {
      this.#lower = Math.max(this.#lower, lower);
      this.#upper = Math.min(this.#upper, upper);
    }
  }

  estimate(now) {
    // A wall-clock jump can trigger a resync, but only the server can confirm time asleep.
    const midpoint = (this.#lower + this.#upper) / 2;
    return Math.max(this.#confirmed, Math.floor(now + midpoint));
  }
}

export function createLinkDeadlines(clock, list, focusFilter, onVisibilityChange, onFailure) {
  const server = new ServerClock();
  const timer = createExpiryTimer(() => {
    try {
      advance();
    } catch (error) {
      onFailure(error);
    }
  }, clock);
  const pending = [];
  let filter;

  function reset(selection) {
    timer.stop();
    pending.length = 0;
    filter = selection;
  }

  function update(row, expired, outsideWindow = false) {
    if (row.classList.contains('expired') !== expired) setExpired(row, expired);
    const hidden = outsideWindow || (filter.expired ? !expired : filter.hideExpired && expired);
    if (row.hidden === hidden) return false;
    if (hidden && row.matches(':focus-within')) focusFilter();
    row.hidden = hidden;
    return true;
  }

  function schedule(now) {
    const next = pending.at(-1);
    if (next) timer.schedule(clock.Date.now() + (next.deadline - now));
    else timer.stop();
  }

  // Rebuild after edits or a new time sample, which can reverse a previous expiry.
  function refresh() {
    const now = server.estimate(clock.performance.now());
    pending.length = 0;
    const windowMillis = filter.soon ? linkSettings().windowMillis : Infinity;
    let changed = false;
    for (const row of list.querySelectorAll('[data-expires]')) {
      const deadline = Date.parse(row.dataset.expires);
      const expired = deadline <= now;
      // A backward correction can put a retained row before the start of its window.
      const entersAt = deadline - windowMillis;
      if (entersAt > now) pending.push({ row, deadline: entersAt, expired: false });
      if (!expired) pending.push({ row, deadline, expired: true });
      if (update(row, expired, entersAt > now)) changed = true;
    }
    pending.sort((a, b) => b.deadline - a.deadline);
    if (changed) onVisibilityChange();
    schedule(now);
  }

  // Timer ticks touch only rows that are due, even on a long list.
  function advance() {
    const now = server.estimate(clock.performance.now());
    let changed = false;
    while (pending.length && pending.at(-1).deadline <= now) {
      const { row, expired } = pending.pop();
      if (update(row, expired)) changed = true;
    }
    if (changed) onVisibilityChange();
    schedule(now);
  }

  return { server, refresh, advance, reset };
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
