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

  observe({ timestamp, start, received, precisionMillis }) {
    if (!Number.isFinite(precisionMillis) || precisionMillis <= 0) throw new Error('Missing clock precision');
    if (!Number.isFinite(timestamp)) throw new Error('Missing server time');
    // A later request can legitimately report an earlier database clock.
    if (start < this.#lastRequest) return;
    this.#lastRequest = start;
    this.#confirmed = timestamp;
    const lower = timestamp - received;
    // The database truncates to milliseconds. Legacy HTTP dates truncate to whole seconds.
    const upper = timestamp + precisionMillis - start;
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
  const queues = new PageDeadlines();
  let hiddenCount = 0;
  let lastUpdate = -Infinity;
  let filter;

  function reset(selection) {
    timer.stop();
    queues.clear();
    hiddenCount = 0;
    filter = selection;
  }

  function update(row, expired, outsideWindow = false) {
    if (row.classList.contains('expired') !== expired) setExpired(row, expired);
    const hidden = outsideWindow || (filter.expired ? !expired : filter.hideExpired && expired);
    if (row.hidden === hidden) return false;
    if (hidden && row.matches(':focus-within')) focusFilter();
    row.hidden = hidden;
    hiddenCount += hidden ? 1 : -1;
    return true;
  }

  // An append only needs to sort its own deadlines. A backward clock correction
  // can resurrect expired rows and requires rebuilding all queues.
  function refresh(appendedRows) {
    const now = server.estimate(clock.performance.now());
    const incremental = appendedRows && now >= lastUpdate;
    if (!incremental) {
      queues.clear();
      hiddenCount = 0;
    }
    const rows = incremental ? appendedRows : list.querySelectorAll('[data-expires]');
    const pending = [];
    const windowMillis = filter.soon ? linkSettings().windowMillis : Infinity;
    let changed = false;
    for (const row of rows) {
      // Reused rows may already be hidden. Only dated rows can be hidden by a filter.
      if (row.hidden) hiddenCount++;
      if (!row.dataset.expires) continue;
      const deadline = Date.parse(row.dataset.expires);
      const expired = deadline <= now;
      // A backward correction can put a retained row before the start of its window.
      const entersAt = deadline - windowMillis;
      if (entersAt > now) pending.push({ row, deadline: entersAt, expired: false });
      if (!expired) pending.push({ row, deadline, expired: true });
      if (update(row, expired, entersAt > now)) changed = true;
    }
    if (pending.length) queues.add(pending);
    advance(now, changed);
  }

  // One timer serves all pages. Only due entries touch their DOM nodes.
  function advance(now = server.estimate(clock.performance.now()), changed = false) {
    lastUpdate = now;
    while (queues.next <= now) {
      const { row, expired } = queues.takeNext();
      if (update(row, expired)) changed = true;
    }
    if (changed) onVisibilityChange();
    timer.schedule(clock.Date.now() + (queues.next - now));
  }

  function hasVisibleLinks() {
    return list.childElementCount > hiddenCount;
  }

  return { server, refresh, advance, reset, hasVisibleLinks };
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

// Each page keeps its earliest event at the end for constant-time removal.
// A min-heap of pages lets a timer inspect just the next deadline.
class PageDeadlines {
  #pages = [];

  clear() {
    this.#pages.length = 0;
  }

  get next() {
    return this.#deadline(0);
  }

  #deadline(index) {
    return this.#pages[index]?.at(-1).deadline ?? Infinity;
  }

  add(events) {
    events.sort((a, b) => b.deadline - a.deadline);
    const first = events.at(-1).deadline;
    let index = this.#pages.length;
    while (index > 0) {
      const parent = Math.floor((index - 1) / 2);
      if (this.#deadline(parent) <= first) break;
      this.#pages[index] = this.#pages[parent];
      index = parent;
    }
    this.#pages[index] = events;
  }

  takeNext() {
    const page = this.#pages[0];
    const event = page.pop();
    if (!page.length) {
      const last = this.#pages.pop();
      if (!this.#pages.length) return event;
      this.#pages[0] = last;
    }
    this.#restoreRoot();
    return event;
  }

  #restoreRoot() {
    const page = this.#pages[0];
    const first = page.at(-1).deadline;
    let index = 0;
    while (index * 2 + 1 < this.#pages.length) {
      const left = index * 2 + 1;
      const right = left + 1;
      const earlier = this.#deadline(right) < this.#deadline(left) ? right : left;
      if (first <= this.#deadline(earlier)) break;
      this.#pages[index] = this.#pages[earlier];
      index = earlier;
    }
    this.#pages[index] = page;
  }
}
