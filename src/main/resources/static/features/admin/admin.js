import { request, readJson } from '../../core/http.js';
import { setBusy, showFeedback } from '../../shared/controls.js';

const refreshIntervalSeconds = 15;

export function createAdmin({ onSessionLost, onAccessRevoked }) {
  const adminNav = document.querySelector('#admin-nav');
  const monitor = document.querySelector('#monitor');
  const readings = document.querySelector('#readings');
  const refresh = document.querySelector('#refresh');
  const monitorStatus = document.querySelector('#monitor-status');
  let refreshTimer;
  let revision = 0;

  function hide() {
    revision++;
    clearTimeout(refreshTimer);
    setBusy(refresh, false);
    monitor.hidden = true;
    adminNav.removeAttribute('aria-current');
    readings.replaceChildren();
    showFeedback(monitorStatus, '');
    refresh.onclick = null;
  }

  function isActive(current) {
    return !monitor.hidden && current === revision;
  }

  function scheduleRefresh(current) {
    if (document.hidden) return;
    refreshTimer = setTimeout(() => {
      if (!document.hidden && isActive(current)) refresh.click();
    }, refreshIntervalSeconds * 1000);
  }

  async function loadOverview(current) {
    const [response, dashboard] = await Promise.all([
      request('/api/admin/overview', { credentials: 'same-origin' }), import('./dashboard.js')
    ]);
    if (!isActive(current)) return;
    if (response.status === 401) return onSessionLost('Your session has ended. Sign in to view monitoring.');
    if (response.status === 403) return onAccessRevoked();

    const data = await readJson(response, 200);
    if (!isActive(current)) return;
    showFeedback(monitorStatus, '');
    dashboard.render(readings, monitorStatus, data, refreshIntervalSeconds);
  }

  async function refreshOverview(current) {
    if (refresh.disabled || !isActive(current)) return;
    clearTimeout(refreshTimer);
    setBusy(refresh, true);
    try {
      await loadOverview(current);
    } catch {
      if (!isActive(current)) return;
      readings.replaceChildren();
      showFeedback(monitorStatus, 'Monitoring unavailable. Retrying…', 'error');
    } finally {
      if (isActive(current)) {
        setBusy(refresh, false);
        scheduleRefresh(current);
      }
    }
  }

  function show() {
    monitor.hidden = false;
    adminNav.setAttribute('aria-current', 'page');
    const current = ++revision;
    showFeedback(monitorStatus, 'Loading…', 'loading');
    setBusy(refresh, false);
    refresh.onclick = () => refreshOverview(current);
    refresh.click();
  }

  return { show, hide, get visible() { return !monitor.hidden; }, refresh() { refresh.click(); } };
}
