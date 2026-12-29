import { inputIssue } from './controls.js';

export const urlErrors = {
  INVALID_URL: 'paste a complete link, like https://example.com/page',
  INVALID_SCHEME: 'start the link with https:// or http://',
  INVALID_HOST: 'check the domain or IP address',
  HOST_TOO_LONG: 'use a shorter domain',
  DOMAIN_LABEL_TOO_LONG: 'use a shorter domain',
  INVALID_PORT: 'check the port number',
  INVALID_USER_INFO: 'remove the login details',
  URL_TOO_LONG: 'try a shorter version of this link',
  ENCODED_URL_TOO_LONG: 'try a shorter version of this link'
};

const maximumUrlLength = 2048;
const maximumHostLength = 253;
const maximumLabelLength = 63;
const maximumPort = 65535;

export function urlError(value) {
  if (typeof value !== 'string' || !value) return inputIssue('paste a link to shorten');
  if (value.length > maximumUrlLength) return inputIssue(urlErrors.URL_TOO_LONG, maximumUrlLength, value.length);
  const slash = value.indexOf('\\');
  if (slash >= 0) return inputIssue('replace backslashes with forward slashes', slash);

  const prefix = /^https?:\/\//i.exec(value)?.[0];
  if (!prefix) return schemeError(value);

  const authority = value.slice(prefix.length).split(/[/?#]/, 1)[0];
  const { issues, offset, host, ipv6 } = checkAuthority(authority, prefix.length);
  const tail = prefix.length + authority.length;
  const pathProblem = pathError(value.slice(tail), tail);
  if (pathProblem) issues['end of the link'] = pathProblem;
  const parts = Object.keys(issues);
  if (parts.length) return summarize(issues, parts);

  try {
    new URL(value);
  } catch {
    return inputIssue(ipv6 ? 'check the IPv6 address inside the brackets' : urlErrors.INVALID_HOST, offset, offset + host.length);
  }
  return null;
}

function schemeError(value) {
  const scheme = /^[a-z][a-z\d+.-]*:/i.exec(value)?.[0];
  if (scheme && /^https?:$/i.test(scheme)) return inputIssue('use two slashes after the colon', scheme.length, scheme.length);
  return inputIssue(urlErrors.INVALID_SCHEME, 0, scheme ? scheme.length - 1 : 0);
}

function checkAuthority(authority, start) {
  const at = authority.lastIndexOf('@');
  const offset = start + at + 1;
  const server = authority.slice(at + 1);
  const issues = {};
  if (at >= 0) {
    issues.login = inputIssue(at ? urlErrors.INVALID_USER_INFO : 'remove the extra @', offset - 1);
  }

  const { host, port, ipv6, unclosed } = splitServer(server);
  if (unclosed) {
    const end = offset + server.length;
    issues.domain = inputIssue('close the IPv6 address with ]', end, end);
  } else {
    const domainProblem = !ipv6 && hostError(host, offset);
    if (domainProblem) issues.domain = domainProblem;
    const portProblem = portError(port, offset + host.length);
    if (portProblem) issues.port = portProblem;
  }

  return { issues, offset, host, ipv6 };
}

// Only a colon after the closing IPv6 bracket separates the port.
function splitServer(server) {
  const ipv6 = server.startsWith('[');
  const bracket = server.lastIndexOf(']');
  const separator = server.indexOf(':', bracket + 1);
  return {
    host: separator < 0 ? server : server.slice(0, separator),
    port: separator < 0 ? null : server.slice(separator + 1),
    ipv6,
    unclosed: ipv6 && bracket < 0
  };
}

function portError(port, separator) {
  if (port === null) return null;
  if (!port) return inputIssue('remove the colon or add a port number', separator);
  const start = separator + 1;
  const badDigit = port.search(/\D/);
  if (badDigit >= 0) return inputIssue('use only digits in the port number', start + badDigit);
  const number = Number(port);
  if (number < 1 || number > maximumPort) return inputIssue(urlErrors.INVALID_PORT, start, start + port.length);
  return null;
}

function pathError(path, offset) {
  const gap = path.search(/\s/);
  const badEscape = path.search(/%(?![\da-f]{2})/i);
  if (gap < 0 && badEscape < 0) return null;
  if (gap < 0) return inputIssue('use %25 for a literal percent sign', offset + badEscape);
  if (badEscape < 0) return inputIssue('replace spaces after the domain with %20', offset + gap);
  const first = Math.min(gap, badEscape);
  return inputIssue('check the spaces and percent signs after the domain', offset + first);
}

function summarize(issues, parts) {
  const first = issues[parts[0]];
  if (parts.length === 1) return first;
  const list = new Intl.ListFormat('en');
  if (parts.length === 2) return inputIssue(list.format(parts.map(part => issues[part].action)), first.start, first.end);
  const action = issues.login
    ? first.action + ' and check the ' + list.format(parts.slice(1))
    : 'check the ' + list.format(parts);
  return inputIssue(action, first.start, first.end);
}

function hostError(host, offset) {
  if (!host) return inputIssue('add a domain, like example.com', offset, offset);
  const space = host.search(/\s/);
  const compact = space < 0 ? host : host.replace(/\s/g, '');
  const dots = compact.startsWith('.') || compact.includes('..');
  // Check the length after the suggested edits, without changing the submitted link.
  const name = dots ? compact.replace(/\.+/g, '.').replace(/^\./, '') : compact;
  const length = name.endsWith('.') ? name.length - 1 : name.length;
  const longPart = name.split('.').find(label => label.length > maximumLabelLength);
  if (space >= 0 || dots) {
    const tooLong = length > maximumHostLength || Boolean(longPart);
    const extraDot = host.startsWith('.') ? 0 : host.indexOf('..') + 1;
    const firstIssue = space >= 0 ? space : extraDot;
    return inputIssue(domainCleanupHint(space >= 0, dots, tooLong), offset + firstIssue);
  }
  if (length > maximumHostLength) return inputIssue(urlErrors.HOST_TOO_LONG, offset + maximumHostLength, offset + length);
  if (longPart) {
    const labelStart = offset + name.indexOf(longPart);
    return inputIssue(urlErrors.DOMAIN_LABEL_TOO_LONG, labelStart + maximumLabelLength, labelStart + longPart.length);
  }

  return hostCharacterError(host, offset);
}

function domainCleanupHint(hasSpaces, hasExtraDots, tooLong) {
  const both = hasSpaces && hasExtraDots;
  const issue = hasSpaces ? 'spaces' : 'extra dots';
  if (tooLong) return 'use a shorter domain without ' + (both ? 'spaces or extra dots' : issue);
  return 'remove ' + (both ? 'spaces and extra dots' : issue) + ' from the domain';
}

function hostCharacterError(host, offset) {
  const bad = host.search(/[^a-z0-9.-]/i);
  if (bad >= 0) {
    const action = host.charCodeAt(bad) > 127
      ? 'copy the international domain in its xn-- form'
      : 'use only letters, digits, dots and hyphens in the domain';
    return inputIssue(action, offset + bad);
  }
  const hyphen = /(?:^|\.)-|-(?=\.|$)/.exec(host);
  if (hyphen) return inputIssue('remove the highlighted hyphen from the domain',
    offset + hyphen.index + hyphen[0].length - 1);
  return null;
}
