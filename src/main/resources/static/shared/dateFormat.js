export function dateLabel(value) {
  return new Date(value).toLocaleString('en', { dateStyle: 'medium', timeStyle: 'short' });
}

export function clockLabel(time) {
  return new Date(time).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
}
