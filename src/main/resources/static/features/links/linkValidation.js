import { inputIssue } from '../../shared/controls.js';

const maximumAliasLength = 64;
export const maximumTitleLength = 80;
export const aliasFormatHint = 'Use up to ' + maximumAliasLength + ' letters, digits, hyphens or underscores.';

// Validation works without the DOM. A missing alias requests an automatically generated code.
export function aliasIssue(value) {
  if (value.length > maximumAliasLength) {
    return inputIssue('Use at most ' + maximumAliasLength + ' characters.', maximumAliasLength, value.length);
  }
  const bad = /[^A-Za-z0-9_-]/u.exec(value);
  if (bad) {
    let hint = 'Use only A–Z, a–z, digits, hyphens and underscores.';
    if (/\s/.test(bad[0])) hint = 'Replace spaces with a hyphen or underscore.';
    else if (/[/?#:\\]/.test(bad[0])) hint = 'Enter only the alias, like course_recommendation.';
    return inputIssue(hint, bad.index, bad.index + bad[0].length);
  }
  if (/^[-_]/.test(value)) return inputIssue('Start with a letter or digit.', 0);
  if (/[-_]$/.test(value)) return inputIssue('End with a letter or digit.', value.length - 1);
  return null;
}

export function isValidCode(value) {
  return typeof value === 'string' && value.length > 0 && !aliasIssue(value);
}

export function normalizeTitle(value) {
  const title = value.normalize('NFC').replace(/\p{Zs}+/gu, ' ').trim();
  const invalidCharacters = /[\p{Cc}\p{Cs}\p{Zl}\p{Zp}\u202a-\u202e\u2066-\u2069]/u;
  if (Array.from(title).length > maximumTitleLength || invalidCharacters.test(value)) return null;
  return title;
}

// The API serializes Java instants in UTC, sometimes with sub-millisecond precision.
export function normalizeTimestamp(value) {
  if (typeof value !== 'string') return null;
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?Z$/.exec(value);
  if (!match) return null;
  const [, seconds, fraction = ''] = match;
  const milliseconds = fraction.slice(0, 3).padEnd(3, '0');
  const instant = seconds + '.' + milliseconds + 'Z';
  const parsed = new Date(instant);
  // Reject normalized invalid days such as February 30.
  return Number.isFinite(parsed.getTime()) && parsed.toISOString() === instant ? instant : null;
}

export function validateLink({ code, expiresAt }) {
  if (!isValidCode(code)) throw new Error('Invalid short link');
  if (expiresAt == null) return null;
  const deadline = normalizeTimestamp(expiresAt);
  if (!deadline) throw new Error('Invalid expiry');
  // The database floors serverTimeMillis. Keep a later fractional deadline active through that millisecond.
  const subMillis = expiresAt.slice(23, -1);
  return /[1-9]/.test(subMillis) ? new Date(Date.parse(deadline) + 1).toISOString() : deadline;
}
