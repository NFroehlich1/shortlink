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

export async function readJson(response, status, mediaType = 'application/json') {
  const type = response.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase();
  if (response.status !== status || type !== mediaType) throw new Error();
  return response.json();
}
