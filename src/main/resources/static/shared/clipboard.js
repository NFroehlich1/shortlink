const copiedFeedbackDurationMillis = 1_800;

// A late clipboard response must not change a newer result or a closed dialog.
export async function copyLink(anchor, onCopied, onManualCopy) {
  const url = anchor.href;
  const isCurrent = () => anchor.isConnected && anchor.href === url && !anchor.hidden;
  if (!url) return;
  try {
    await navigator.clipboard.writeText(url);
  } catch {
    if (!isCurrent()) return;
    getSelection().selectAllChildren(anchor);
    onManualCopy();
    return;
  }
  if (isCurrent()) onCopied();
}

export function copyWithFeedback(anchor, button, feedback) {
  const url = anchor.href;
  const label = button.textContent;
  return copyLink(anchor, () => {
    button.textContent = 'Copied';
    if (label !== 'Copied') setTimeout(() => {
      if (anchor.isConnected && anchor.href === url && !anchor.hidden) button.textContent = label;
    }, copiedFeedbackDurationMillis);
  }, () => { feedback.textContent = 'Copy the selected link manually.'; });
}
