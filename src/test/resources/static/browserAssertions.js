// Leave time to report failures before the browser's five-second virtual time budget expires.
const waitTimeoutMillis = 4_000;

export async function waitFor(promise, condition, timeoutMillis = waitTimeoutMillis) {
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('Timed out waiting for ' + condition)), timeoutMillis);
  });
  try {
    return await Promise.race([promise, deadline]);
  } finally {
    clearTimeout(timer);
  }
}

const activeWaits = new Map();

function showActiveWaits() {
  const page = document.documentElement;
  if (activeWaits.size) page.dataset.waiting = [...activeWaits.values()].join(' | ');
  else delete page.dataset.waiting;
}

export async function until(test, root = document.body, timeoutMillis = waitTimeoutMillis) {
  if (test()) return;
  const condition = test.name || test.toString();
  let observer;
  try {
    const changed = new Promise((resolve, reject) => {
      observer = new MutationObserver(() => {
        try {
          if (test()) resolve();
        } catch (error) {
          reject(error);
        }
      });
      observer.observe(root, { attributes: true, childList: true, characterData: true, subtree: true });
    });
    activeWaits.set(observer, condition);
    showActiveWaits();
    await waitFor(changed, condition, timeoutMillis);
  } finally {
    observer?.disconnect();
    activeWaits.delete(observer);
    showActiveWaits();
  }
}

export function check(ok, reason) {
  if (!ok) throw new Error(reason);
}
