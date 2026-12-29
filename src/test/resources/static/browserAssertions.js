export async function until(test, root = document.body) {
  if (test()) return;
  const page = document.documentElement;
  page.dataset.waiting = test.toString().slice(6);
  await new Promise(resolve => {
    const observer = new MutationObserver(() => {
      if (test()) {
        observer.disconnect();
        resolve();
      }
    });
    observer.observe(root, { attributes: true, childList: true, subtree: true });
  });
  delete page.dataset.waiting;
}

export function check(ok, reason) {
  if (!ok) throw new Error(reason);
}
