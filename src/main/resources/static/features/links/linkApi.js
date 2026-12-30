import { httpDateMillis, httpDatePrecisionMillis, request, readJson } from '../../core/http.js';
import { urlError } from '../../shared/webUrl.js';
import { normalizeTimestamp, validateLink } from './linkValidation.js';

const availabilityCheckDelayMillis = 450;
const millisPerDay = 24 * 60 * 60 * 1000;
let settings;

export function linkSettings() {
  if (!settings) throw new Error('Link settings not loaded');
  return settings;
}

export async function loadPublicOrigin(signal) {
  if (settings) return settings.publicOrigin;
  const response = await request('/api/config', signal ? { signal } : {});
  if (!response.ok) throw new PageReadError(response);
  const { publicBaseUrl, linkPageSize, expiringSoonDays } = await readJson(response, 200);
  const windowMillis = expiringSoonDays * millisPerDay;
  if (!Number.isSafeInteger(linkPageSize) || linkPageSize < 1 ||
      !Number.isSafeInteger(expiringSoonDays) || expiringSoonDays < 1 || !Number.isSafeInteger(windowMillis)) {
    throw new PageReadError();
  }
  if (urlError(publicBaseUrl) || !/^https?:\/\/[^/?#]+\/?$/i.test(publicBaseUrl)) throw new Error();
  // Compare responses against the exact spelling of the configured origin (including a default port).
  const publicOrigin = publicBaseUrl.replace(/\/$/, '');
  settings = Object.freeze({ publicOrigin, linkPageSize, expiringSoonDays, windowMillis });
  return publicOrigin;
}

// Only creation and conflict responses can supply a link to display.
export async function readCreationBody(response) {
  if (response.status === 201) return readJson(response, 201);
  if (response.status === 409) return readJson(response, 409, 'application/problem+json');
  if (response.status === 400 || response.status === 500) return response.json().catch(() => null);
  return null;
}

export function shortUrlFor(code) {
  return linkSettings().publicOrigin + '/r/' + code;
}

export function validateResult(link) {
  validateLink(link);
  if (link.shortUrl !== shortUrlFor(link.code)) throw new Error('Unexpected short URL');
}

export class PageReadError extends Error {
  constructor(response, cause) {
    super('Cannot read link page', { cause });
    this.response = response;
  }
}

function pageUnavailable(error) {
  if (error instanceof PageReadError) throw error;
  throw new PageReadError(undefined, error);
}

export async function listLinks(before, status = 'all', signal, onSend) {
  await loadPublicOrigin(signal).catch(pageUnavailable);
  const query = new URLSearchParams();
  if (status !== 'all') query.set('status', status);
  if (before) query.set('before', before);
  const params = query.toString();
  const path = params ? '/api/links?' + params : '/api/links';
  onSend?.();
  return request(path, { credentials: 'same-origin', signal }).catch(pageUnavailable);
}

export function validateListItem(item) {
  let expiresAt;
  try {
    expiresAt = validateLink(item);
  } catch (error) {
    throw new PageReadError(undefined, error);
  }
  const { targetUrl, title, createdAt } = item;
  if (typeof targetUrl !== 'string' || (title != null && typeof title !== 'string')) throw new PageReadError();
  const created = normalizeTimestamp(createdAt);
  if (!created) throw new PageReadError();
  return { ...item, createdAt: created, expiresAt };
}

export async function readLinkPage(response, before, status) {
  if (!response.ok) throw new PageReadError(response);
  const page = await readJson(response, 200).catch(pageUnavailable);
  if (!Array.isArray(page?.links) || page.links.length > linkSettings().linkPageSize) throw new PageReadError();
  if (page.next != null && (page.next === before || page.next !== page.links.at(-1)?.code)) throw new PageReadError();
  const links = page.links.map(validateListItem);
  const legacyPage = status === 'all' && page.serverTimeMillis === undefined;
  const timestamp = legacyPage ? httpDateMillis(response.headers.get('Date')) : page.serverTimeMillis;
  const precisionMillis = legacyPage ? httpDatePrecisionMillis : 1;
  if (!Number.isSafeInteger(timestamp) || !Number.isFinite(new Date(timestamp).getTime())) throw new PageReadError();
  return { links, next: page.next, sample: { timestamp, precisionMillis } };
}

export function updateLink(code, action, value) {
  const path = '/api/links/' + code;
  if (action === 'delete') return request(path, { method: 'DELETE', credentials: 'same-origin' });
  const body = action === 'title' ? { title: value } : { validFor: value };
  return request(path + '/' + action, {
    method: 'PUT', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
}

// Availability is a hint. Only the database can reserve the code or title on save.
export function availabilityCheck(field, session) {
  let timer;
  let revision = 0;
  function cancel() {
    revision++;
    clearTimeout(timer);
  }
  function schedule(body, report) {
    const current = revision;
    timer = setTimeout(async () => {
      try {
        const response = await request('/api/links/' + field + '-check', {
          method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body)
        });
        if (session.signedIn && current === revision && [204, 409].includes(response.status)) report(response.status === 204);
      } catch { /* Saving still checks availability. */ }
    }, availabilityCheckDelayMillis);
  }
  return { cancel, schedule };
}
