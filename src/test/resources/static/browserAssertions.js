// Leave time to report failures before the browser's five-second virtual time budget expires.
const waitTimeoutMillis = 4_000;

export async function until(test, root = document.body, timeoutMillis = waitTimeoutMillis) {
  if (test()) return;
  const page = document.documentElement;
  const condition = test.toString().slice(6);
  page.dataset.waiting = condition;
  let observer;
  let timeout;
  try {
    await new Promise((resolve, reject) => {
      observer = new MutationObserver(() => {
        try {
          if (test()) resolve();
        } catch (error) {
          reject(error);
        }
      });
      observer.observe(root, { attributes: true, childList: true, subtree: true });
      timeout = setTimeout(() => reject(new Error('Timed out waiting for ' + condition)), timeoutMillis);
    });
  } finally {
    observer?.disconnect();
    clearTimeout(timeout);
    delete page.dataset.waiting;
  }
}

export function check(ok, reason) {
  if (!ok) throw new Error(reason);
}
