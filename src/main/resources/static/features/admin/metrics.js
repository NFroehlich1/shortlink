export const number = new Intl.NumberFormat('en-US').format;
const bytesPerMebibyte = 1024 * 1024;
export const mebibytes = bytes => number(Math.round(bytes / bytesPerMebibyte));
export const milliseconds = value => value == null ? '—' : value.toLocaleString('en-US', { maximumFractionDigits: 2 }) + ' ms';
export const ratio = (value, total) => total ? (100 * value / total).toLocaleString('en-US', { maximumFractionDigits: 2 }) + '%' : '—';
export const sum = (rows, key) => rows.reduce((total, row) => total + row[key], 0);
export const countLabel = (n, label) => number(n) + ' ' + label + (n === 1 ? '' : 's');

export function uptime(seconds) {
  if (seconds < 60) return 'under 1 min';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return minutes + ' min';
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? hours + 'h ' + minutes % 60 + 'm' : Math.floor(hours / 24) + 'd ' + hours % 24 + 'h';
}
