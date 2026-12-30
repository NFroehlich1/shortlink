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

export async function until(test, root = document.body, timeoutMillis = waitTimeoutMillis) {
  if (test()) return;
  const page = document.documentElement;
  const condition = test.name || test.toString();
  page.dataset.waiting = condition;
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
    await waitFor(changed, condition, timeoutMillis);
  } finally {
    observer?.disconnect();
    delete page.dataset.waiting;
  }
}

export function check(ok, reason) {
  if (!ok) throw new Error(reason);
}
