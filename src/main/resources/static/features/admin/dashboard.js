import { clockLabel } from '../../shared/dateFormat.js';
import { drawChart, trafficWindow } from './charts.js';
import { number, countLabel, mebibytes, milliseconds, ratio, sum, uptime } from './metrics.js';

const style = document.createElement('link');
style.rel = 'stylesheet';
style.href = new URL('./admin.css', import.meta.url).href;
document.head.append(style);

function text(root, id, value) {
  root.querySelector('#' + id).textContent = value;
}

function add(parent, tag, value, className) {
  const node = document.createElement(tag);
  node.textContent = value;
  if (className) node.className = className;
  parent.append(node);
  return node;
}

function resource(root, id, { used, max, label }) {
  const meter = root.querySelector('#' + id);
  meter.hidden = used == null || !max || max < 0;
  text(root, id + '-value', meter.hidden ? '—' : label);
  if (!meter.hidden) {
    meter.max = max;
    meter.value = used;
  }
}

function showTraffic(root, data, durationMinutes) {
  const chart = root.querySelector('#chart');
  const { start, rows } = trafficWindow(data, durationMinutes);
  const requests = countLabel(sum(rows, 'requests'), 'request');
  const errors = countLabel(sum(rows, 'errors'), 'error');
  text(root, 'traffic-total', requests);
  text(root, 'traffic-errors', errors);
  text(root, 'chart-start', clockLabel(start));
  chart.setAttribute('aria-label', requests + ' and ' + errors + ' in the last ' + durationMinutes + ' minutes');
  drawChart(chart, rows, start, durationMinutes);
}

const reasons = { 400: 'Bad request', 401: 'Sign-in required', 403: 'Forbidden', 404: 'Not found',
  405: 'Method not allowed', 413: 'Request too large', 415: 'Unsupported media type', 429: 'Too many requests' };

export function render(root, status, data, refreshIntervalSeconds) {
  if (!root.children.length) root.append(document.querySelector('#overview').content.cloneNode(true));
  const totalRequests = sum(data.endpoints, 'count');
  showSummary(root, data, totalRequests);
  showSelectedPeriod(root, data);
  showSystem(root, data.system, data.latency);
  showEndpoints(root, data.endpoints, totalRequests);
  showIssues(root, data.issues);
  status.textContent = 'Updated ' + clockLabel(data.timestamp) + ' · every ' + refreshIntervalSeconds + 's';
}

function showSummary(root, { system, links, endpoints }, totalRequests) {
  const set = (id, value) => text(root, id, value);
  const lookups = endpoints.filter(row => row.path === '/r/{code}' && row.method === 'GET');
  const redirects = sum(lookups, 'redirects');
  set('uptime', 'Since startup · ' + uptime(system.uptimeSeconds));
  set('active-links', number(links.active));
  set('inventory', number(links.expired) + ' expired · ' + number(links.deleted) + ' deleted');
  set('redirects', number(redirects));
  set('redirect-detail', !lookups.length ? 'No lookups yet' : ratio(redirects, sum(lookups, 'count')) + ' success rate');
  for (const kind of ['client', 'server']) {
    const count = sum(endpoints, kind + 'Errors');
    set(kind + '-rate', ratio(count, totalRequests));
    set(kind + '-count', countLabel(count, 'response'));
    root.querySelector('#' + kind + '-rate').classList.toggle('alert', count > 0);
  }
}

function showSelectedPeriod(root, data) {
  const periods = root.querySelectorAll('.period button');
  for (const button of periods) button.onclick = () => {
    for (const option of periods) option.setAttribute('aria-pressed', option === button);
    showTraffic(root, data, Number(button.value));
  };
  showTraffic(root, data, Number(root.querySelector('.period [aria-pressed=true]').value));
}

function showSystem(root, system, latency) {
  const set = (id, value) => text(root, id, value);
  resource(root, 'heap', {
    used: system.heapUsed, max: system.heapMax,
    label: mebibytes(system.heapUsed) + ' / ' + mebibytes(system.heapMax) + ' MiB'
  });
  resource(root, 'pool', {
    used: system.poolActive, max: system.poolMax,
    label: system.poolActive + ' / ' + system.poolMax
  });
  set('waiting', system.poolPending == null ? 'Pool data unavailable' : number(system.poolPending) + ' waiting for a connection');
  set('cpu', system.cpu == null ? '—' : ratio(system.cpu, 1));
  set('threads', system.threads == null ? '—' : number(system.threads));
  set('shared', number(system.sharedLookups));
  set('collisions', number(system.collisions));
  for (const key of ['p50', 'p95', 'p99']) set(key, milliseconds(latency[key]));
}

function showEndpoints(root, endpoints, totalRequests) {
  text(root, 'request-count', number(totalRequests) + ' total');
  const table = root.querySelector('#endpoint-rows');
  table.replaceChildren();
  root.querySelector('#no-endpoints').hidden = endpoints.length > 0;
  for (const row of endpoints) {
    const tr = table.insertRow();
    const endpoint = tr.insertCell();
    add(endpoint, 'b', row.method);
    add(endpoint, 'code', row.path);
    for (const key of ['count', 'success', 'redirects', 'clientErrors', 'serverErrors']) {
      const cell = tr.insertCell();
      cell.textContent = row[key] ? number(row[key]) : '–';
      if (row[key] && key.endsWith('Errors')) cell.className = 'alert';
    }
    tr.insertCell().textContent = milliseconds(row.meanMs);
    const headers = table.closest('table').tHead.rows[0].cells;
    for (const cell of tr.cells) cell.dataset.label = headers[cell.cellIndex].textContent;
  }
}

function showIssues(root, issues) {
  const list = root.querySelector('#issue-list');
  list.replaceChildren();
  if (!issues.length) add(list, 'small', 'No errors since startup.');
  for (const issue of issues) {
    const line = add(list, 'div', '', 'issue');
    add(line, 'b', issue.status);
    add(line, 'code', issue.code === 'none' ? reasons[issue.status] || 'HTTP error' : issue.code);
    add(line, 'strong', number(issue.count));
  }
}
