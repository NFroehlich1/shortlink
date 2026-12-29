// Selection offsets let a field highlight exactly the part the user needs to fix.
export function inputIssue(action, start, end) {
  return { action, start, end };
}

// Disabled controls are not necessarily busy (for example an expired link's Copy button).
export function setBusy(button, busy) {
  button.disabled = busy;
  if (busy) button.setAttribute('aria-busy', 'true');
  else button.removeAttribute('aria-busy');
}

export function showFeedback(element, text, state = 'info') {
  element.textContent = text;
  if (text) element.dataset.state = state;
  else delete element.dataset.state;
}
