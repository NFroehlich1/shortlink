import { isValidDuration } from './shared/durationPicker.js';
import { urlError } from './shared/webUrl.js';

const $ = selector => document.querySelector(selector);
const page = document.documentElement;
const input = $('#shorten input');
const submit = $('#shorten [type=submit]');
const dialog = $('#signin');
const link = $('#result a');
const server = $('script[data-max-days]').dataset;
const target = 'https://example.org/article?q=one#intro';
const realFetch = window.fetch;
const calls = [];

function check(ok, label) {
  if (!ok) throw new Error(label);
}

function shorten(url) {
  input.value = url;
  input.dispatchEvent(new Event('input'));
  $('#shorten').requestSubmit();
}

async function finished() {
  if (!submit.disabled) return;
  await new Promise(resolve => {
    const observer = new MutationObserver(() => {
      if (!submit.disabled) {
        observer.disconnect();
        resolve();
      }
    });
    observer.observe(submit, { attributes: true, attributeFilter: ['disabled'] });
  });
}

function testTheme() {
  const theme = $('#theme');
  const initialTextColor = getComputedStyle(document.body).color;
  const actionColor = getComputedStyle(submit).backgroundColor;
  check(getComputedStyle(submit).display === 'flex' && actionColor !== 'rgba(0, 0, 0, 0)', 'button styles loaded');
  theme.click();
  check(getComputedStyle(document.body).color !== initialTextColor, 'theme changes the text color');
  check(getComputedStyle(submit).backgroundColor === actionColor, 'filled action keeps its contrast');
  theme.click();
}

function testServerLimits() {
  const longestUrl = 'https://example.org/'.padEnd(Number(server.maxUrlLength), 'x');
  check(!urlError(longestUrl) && urlError(longestUrl + 'x'), 'URL length matches the server');

  const days = Number(server.maxDays);
  const hours = days * 24;
  const minutes = hours * 60;
  for (const [amount, unit] of [[days, 'd'], [hours, 'h'], [minutes, 'm']]) {
    check(isValidDuration(amount + unit), 'accept maximum duration in ' + unit);
    check(!isValidDuration((amount + 1) + unit), 'reject duration above maximum in ' + unit);
  }
}

const longestDomainLabel = 'x'.repeat(63);
const longestHost = (longestDomainLabel + '.').repeat(3) + 'a'.repeat(61);
const invalidUrls = [
  ['', 'Paste a link'], ['example.org', 'Start the link with https://', ''], ['http:/example.org', 'two slashes'],
  ['javascript:alert(1)', 'Start the link with https://', 'javascript'],
  ['https://name:pass@example.org/', 'login details', '@'], ['https://name@example.org/', 'login details', '@'],
  ['https://:pass@example.org/', 'login details', '@'], ['https://a:12 3', 'digits', ' '],
  ['https://@example.org/', 'extra @', '@'], ['https:///host', 'Add a domain', ''],
  ['https://1234567890123/page', 'domain or IP address', '1234567890123'],
  ['http://[fe80::1%25en0]/course', 'IPv6 address', '[fe80::1%25en0]'],
  ['https://bad host.com/münchen', 'Remove spaces from the domain.', ' '],
  ['https://example..com', 'Remove extra dots from the domain.', '.'],
  ['https://bad host..org', 'Remove spaces and extra dots from the domain.', ' '],
  ['https://bad host.org:abc', 'Remove spaces from the domain and use only digits in the port number.', ' '],
  ['https://bad host..org:abc/a b%x', 'Check the domain, port, and end of the link.', ' '],
  ['https://name:pass@bad host:abc', 'Remove the login details and check the domain and port.', '@'],
  ['https://example.com/a b', '%20', ' '], ['https://a/%xx', '%25', '%'],
  ['https://-bad.org', 'hyphen', '-'], ['https://bad_host.com', 'letters', '_'],
  ['https://münchen.example/', 'xn--', 'ü'], ['https://a:', 'colon', ':'],
  ['https://a/' + 'x'.repeat(2048), 'shorter version', 'x'.repeat(10)], ['https://a:0/', 'port', '0'],
  ['https://[::1]:12a', 'digits', 'a'], ['https://a:65536', 'port', '65536'],
  ['https://' + longestHost + 'b.', 'Use a shorter domain.', 'b'], ['https://a.' + longestDomainLabel + 'z.com', 'Use a shorter domain.', 'z'],
  ['https://x ' + 'x'.repeat(62) + '.org', 'Remove spaces from the domain.', ' '],
  ['https://' + 'x'.repeat(512) + '.com/münchen', 'Use a shorter domain.'],
  ['https://' + 'x'.repeat(118) + ' ' + 'x'.repeat(394) + '.com/münchen', 'Use a shorter domain without spaces.', ' ']
];

function testUrlValidation() {
  for (const [url, hint, selected] of invalidUrls) {
    shorten(url);
    const text = $('#message').textContent;
    check(!dialog.open && !calls.length, 'reject before signing in or submitting');
    check(input.getAttribute('aria-invalid') === 'true' && document.activeElement === input, 'focus the invalid URL');
    check(text.includes(hint) && !/position|name:pass|part \d/i.test(text), 'target validation ' + hint);
    check(input.value === url, 'leave the original address intact');
    if (selected !== undefined) {
      check(input.value.slice(input.selectionStart, input.selectionEnd) === selected, 'selection ' + hint);
    }
  }
  check(input.scrollLeft > 0 && input.scrollLeft + input.clientWidth < input.scrollWidth, 'scroll to the middle of a long URL');
  input.dispatchEvent(new Event('input'));
  check(!input.hasAttribute('aria-invalid') && !$('#message').textContent, 'editing clears the error');
  for (const url of ['https://' + longestHost + '.:443/münchen', 'http://127.0.0.1:8080/', 'https://[::1]:65535/', 'https://example.org/@name']) {
    shorten(url);
    check(dialog.open && !calls.length, 'valid host accepted');
    $('#close-signin').click();
  }
}

function testSignInDialog() {
  calls.length = 0;
  testUrlValidation();
  shorten(target);
  check(dialog.open && !calls.length && !$('#access-dialog'), 'Google is the only sign-in option');
  check(dialog.getBoundingClientRect().width <= innerWidth, 'sign-in dialog fits on a phone');
  check(dialog.contains(document.activeElement), 'keyboard focus enters sign-in dialog');
  check($('#google').pathname === '/oauth2/authorization/google', 'link to Google sign-in');
}

async function testSuccessfulCreation() {
  check(!$('#sign-out').hidden && $('#admin-nav').hidden, 'regular user navigation');
  shorten(target);
  check(submit.disabled && submit.getAttribute('aria-busy') === 'true'
    && getComputedStyle(submit).cursor === 'wait', 'shortening announces pending work');
  await finished();
  check(!submit.hasAttribute('aria-busy'), 'busy state clears after creation');
  check(!$('#result').hidden && /^https:\/\/short\.example\/r\/[A-Za-z0-9]{8}$/.test(link.href), 'created link');
  check(link.textContent === link.href && !$('#sign-out').hidden, 'display matches the copy destination');
  check(calls.length === 1 && calls[0].path === '/api/links', 'one submission');
  const { options } = calls[0];
  check(options.headers['X-Session-View'] && !options.headers.Authorization, 'bind creation to the current login');
  check(options.mode === 'same-origin' && options.credentials === 'same-origin' && options.redirect === 'error'
    && options.cache === 'no-store' && options.referrerPolicy === 'no-referrer' && options.signal, 'fetch options');
}

async function testDuplicateAndCustomAlias() {
  const original = link.href;
  shorten(target);
  await finished();
  check(!$('#duplicate-url').hidden && !$('#result').hidden && link.href === original && !$('#result-qr').hidden,
    'the same user reuses their link');
  $('#add-alias').click();
  $('#custom-code').value = 'My_course-1';
  shorten('https://example.org/lesson');
  await finished();
  check(link.href === 'https://short.example/r/My_course-1' && $('#new-alias').hidden, 'custom alias with Google sign-in');
}

async function testServerValidation() {
  shorten('https://example.org/' + '界'.repeat(1000));
  await finished();
  check(input.getAttribute('aria-invalid') === 'true' && $('#message').textContent === 'Try a shorter version of this link.'
    && $('#result').hidden && !link.hasAttribute('href'), 'encoded URL limit');

  shorten('https://example.org/a<b');
  await finished();
  check($('#message').textContent === 'Check the highlighted character in the link.' && input.value.slice(input.selectionStart, input.selectionEnd) === '<',
    'select the character rejected by the server');
}

const apiErrors = [
  [400, { errorCode: 'INVALID_HOST' }, 'domain or IP address'],
  [400, { errorCode: 'INVALID_URL', position: 12 }, 'highlighted character'],
  [400, { errorCode: 'INVALID_HOST', position: 12 }, 'domain or IP address'],
  [400, { errorCode: 'INVALID_URL', position: 9999 }, 'complete link'],
  [400, { errorCode: 'constructor', position: -1 }, 'complete link'],
  [400, { errorCode: 'DOMAIN_LABEL_TOO_LONG' }, 'shorter domain'],
  [400, { errorCode: 'HOST_TOO_LONG', actualLength: 516, maxLength: 253 }, 'shorter domain'],
  [400, { errorCode: 'INVALID_PORT' }, 'port'],
  [400, { errorCode: 'INVALID_SCHEME' }, 'https://'],
  [400, { errorCode: 'INVALID_USER_INFO' }, 'login details'],
  [400, { errorCode: 'URL_TOO_LONG' }, 'shorter version'],
  [400, { errorCode: 'ENCODED_URL_TOO_LONG' }, 'shorter version'],
  [400, { code: 'target_url_too_long' }, 'shorter version'],
  [409, { errorCode: 'DUPLICATE_URL', code: 'Abcd1234', shortUrl: 'https://other.example/r/Abcd1234' }, 'couldn’t shorten'],
  [409, { errorCode: 'DUPLICATE_URL' }, 'couldn’t shorten'],
  [413, {}, 'shorter version'],
  [500, { errorCode: 'CODE_GENERATION_FAILED' }, 'assign a short code'],
  [500, { errorCode: 'INTERNAL_ERROR' }, 'couldn’t shorten'],
  [503, { errorCode: 'DATABASE_UNAVAILABLE' }, 'temporarily unavailable']
];

async function testApiErrors() {
  // Supply invalid responses only after the real API has stored the first link.
  for (const [status, fields, expected] of apiErrors) {
    window.fetch = async () => new Response(JSON.stringify({ ...fields, detail: 'private diagnostic' }), {
      status, headers: { 'Content-Type': 'application/problem+json' }
    });
    shorten(target);
    await finished();
    const text = $('#message').textContent;
    check($('#message').dataset.state === 'error', 'API failure uses error feedback');
    check(text.includes(expected) && !/private diagnostic|position|\d/i.test(text) && $('#result').hidden
      && $('#duplicate-url').hidden, expected);
    if (fields.position === 12) check(input.selectionStart === 11 && input.selectionEnd === 12, 'API selection');
  }
}

async function testAliasErrorPosition() {
  const alias = $('#custom-code');
  $('#add-alias').click();
  alias.value = 'my_alias';
  for (const [position, selection] of [[3, '_'], [0, alias.value], [999, alias.value]]) {
    window.fetch = async () => Response.json({ errorCode: 'INVALID_CODE', position }, { status: 400 });
    shorten(target);
    await finished();
    check(document.activeElement === alias && alias.value.slice(alias.selectionStart, alias.selectionEnd) === selection,
      'select the rejected alias character or fall back to the full alias');
  }
  $('#clear-alias').click();
}

async function testUnexpectedResponses() {
  const valid = 'https://Short.Example:443/r/Abcd1234';
  $('#add-alias').click();
  $('#custom-code').value = 'my_alias';
  window.fetch = async () => Response.json({ code: 'Abcd1234', shortUrl: valid }, { status: 201 });
  shorten(target);
  await finished();
  check($('#result').hidden && !link.hasAttribute('href') && $('#custom-code').value === 'my_alias', 'reject an unexpected alias');
  $('#clear-alias').click();
  for (const [shortUrl, status = 201, type = 'application/json'] of [
    ['javascript:alert(1)'], ['https://other.example/r/Abcd1234'], ['https://Short.Example:443/r/Wrong123'],
    [valid + '?extra'], [valid + '#fragment'], [valid, 200], [valid, 201, 'text/html']
  ]) {
    window.fetch = async () => new Response(JSON.stringify({ code: 'Abcd1234', shortUrl }), {
      status, headers: { 'Content-Type': type }
    });
    shorten(target);
    await finished();
    check($('#result').hidden && !link.hasAttribute('href') && $('#message').textContent, 'unsafe response ' + shortUrl);
  }
}

async function testCreation() {
  await testSuccessfulCreation();
  await testDuplicateAndCustomAlias();
  await testServerValidation();
  try {
    await testApiErrors();
    await testAliasErrorPosition();
    await testUnexpectedResponses();
  } finally {
    window.fetch = record;
  }
  await testLateCreationResponse();
  window.fetch = record;
  window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
  await finished();
  await testRestore();
}

async function testRestore() {
  check(!$('#sign-out').hidden && $('#sign-out').title.includes('Signed in until'), 'restored after navigation');
  shorten(target);
  await finished();
  check(!dialog.open && !$('#result').hidden && !calls.at(-1).options.headers.Authorization, 'shorten after restoring the session');
  const path = link.pathname;
  window.fetch = async () => new Response('', { status: 503 });
  $('#sign-out').click();
  await finished();
  check(!$('#sign-out').hidden && $('#message').textContent.includes('Couldn’t sign out'), 'failed sign-out is visible');
  window.fetch = record;
  $('#sign-out').click();
  await finished();
  check(calls.at(-1).options.method === 'DELETE' && $('#sign-out').hidden, 'sign-out ends server session');
  testSignInDialog();
  page.dataset.passed = path;
}

async function testLateCreationResponse() {
  const created = { code: 'Abcd1234', shortUrl: 'https://Short.Example:443/r/Abcd1234' };
  const response = Response.json(created, { status: 201 });
  // End the session between receiving the headers and finishing the body.
  response.json = async () => {
    window.dispatchEvent(new Event('pagehide'));
    return created;
  };
  window.fetch = async () => response;
  shorten(target);
  await finished();
  check($('#sign-out').hidden && $('#result').hidden && !link.hasAttribute('href') && !$('#message').textContent,
    'ignore link received after the session ends');
}

function record(path, options) {
  calls.push({ path, options });
  return realFetch(path, options);
}

try {
  await finished();
  const notice = $('#library-message');
  if (notice.dataset.state === 'loading') {
    await new Promise(resolve => {
      const observer = new MutationObserver(() => {
        observer.disconnect();
        resolve();
      });
      observer.observe(notice, { childList: true, attributes: true });
    });
  }
  check(notice.textContent.includes('first short link'), 'new account has an empty library');
  $('#new-link').click();
  window.fetch = record;
  testServerLimits();
  testTheme();
  await testCreation();
} catch (error) {
  page.dataset.failed = error.message;
} finally {
  window.fetch = realFetch;
}
