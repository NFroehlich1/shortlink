export const requestTimeoutMillis = 8_000;

export function request(path, options = {}) {
  return fetch(path, {
    mode: 'same-origin',
    credentials: 'omit',
    redirect: 'error',
    referrerPolicy: 'no-referrer',
    cache: 'no-store',
    signal: AbortSignal.timeout(requestTimeoutMillis),
    ...options
  });
}

export const httpDatePrecisionMillis = 1_000;

// Date.parse also accepts unrelated inputs such as "1.5" as calendar dates.
export function httpDateMillis(value) {
  const millis = Date.parse(value);
  return Number.isFinite(millis) && new Date(millis).toUTCString() === value ? millis : NaN;
}

export async function readJson(response, status, mediaType = 'application/json') {
  const type = response.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase();
  if (response.status !== status || type !== mediaType) throw new Error();
  return response.json();
}
