import { clockLabel } from '../../shared/dateFormat.js';
import { number, countLabel } from './metrics.js';

const minuteMillis = 60_000;
const plotWidth = 600;
const plotHeight = 160;
const gridIntervals = 4;
const gridSpacing = plotHeight / gridIntervals;
const barWidthRatio = 0.72;
const minimumBarHeight = 2;

export function trafficWindow({ timestamp: timestampMillis, traffic }, durationMinutes) {
  const currentMinute = Math.floor(timestampMillis / minuteMillis);
  const start = (currentMinute - durationMinutes + 1) * minuteMillis;
  const rows = traffic.filter(row => row.time >= start && row.time <= timestampMillis);
  return { start, rows };
}

function svg(parent, type, attributes) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', type);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
  parent.append(node);
  return node;
}

export function drawChart(chart, rows, start, durationMinutes) {
  chart.replaceChildren();
  const peak = Math.max(0, ...rows.map(row => row.requests));
  if (!peak) {
    const empty = document.createElement('small');
    empty.textContent = 'No link requests in this window.';
    chart.append(empty);
    return;
  }
  const max = Math.ceil(peak / gridIntervals) * gridIntervals;
  const plot = drawGrid(chart, max);
  drawBars(plot, rows, max, { start, durationMinutes });
}

function drawGrid(chart, max) {
  const labels = document.createElement('div');
  labels.className = 'ticks';
  chart.append(labels);
  for (let n = gridIntervals; n >= 0; n--) {
    const tick = document.createElement('span');
    tick.textContent = number(max * n / gridIntervals);
    labels.append(tick);
  }
  const plot = svg(chart, 'svg', { viewBox: [0, 0, plotWidth, plotHeight].join(' '), preserveAspectRatio: 'none', 'aria-hidden': true });
  for (let y = 0; y <= plotHeight; y += gridSpacing) {
    svg(plot, 'line', { x1: 0, x2: plotWidth, y1: y, y2: y });
  }
  return plot;
}

function drawBars(plot, rows, max, { start, durationMinutes }) {
  const step = plotWidth / durationMinutes;
  const barWidth = step * barWidthRatio;
  const padding = (step - barWidth) / 2;
  rows.forEach(row => {
    const x = Math.floor((row.time - start) / minuteMillis) * step;
    const group = svg(plot, 'g', {});
    const tooltip = [clockLabel(row.time), countLabel(row.requests, 'request'), countLabel(row.errors, 'error')];
    svg(group, 'title', {}).textContent = tooltip.join(' · ');
    svg(group, 'rect', { x, y: 0, width: step, height: plotHeight, class: 'hit' });
    for (const key of ['requests', 'errors']) {
      if (!row[key]) continue;
      const height = Math.max(minimumBarHeight, row[key] * plotHeight / max);
      svg(group, 'rect', { x: x + padding, y: plotHeight - height, width: barWidth, height, rx: 2, class: key });
    }
  });
}
