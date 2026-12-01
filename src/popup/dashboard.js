let allLogs = [];
let autoRefreshInterval = null;

const logsContainer = document.getElementById('logsContainer');
const searchInput = document.getElementById('searchInput');
const levelFilter = document.getElementById('levelFilter');
const sourceFilter = document.getElementById('sourceFilter');
const refreshBtn = document.getElementById('refreshBtn');
const clearBtn = document.getElementById('clearBtn');
const exportBtn = document.getElementById('exportBtn');
const autoRefreshCheckbox = document.getElementById('autoRefresh');

refreshBtn.addEventListener('click', loadLogs);
clearBtn.addEventListener('click', clearLogs);
exportBtn.addEventListener('click', exportLogs);
searchInput.addEventListener('input', renderLogs);
levelFilter.addEventListener('change', renderLogs);
sourceFilter.addEventListener('change', renderLogs);
autoRefreshCheckbox.addEventListener('change', toggleAutoRefresh);

loadLogs();
toggleAutoRefresh();

async function loadLogs() {
  try {
    const result = await chrome.storage.local.get(['debugLogs']);
    allLogs = result.debugLogs || [];
    renderLogs();
  } catch (error) {
    console.error('Failed to load logs:', error);
    logsContainer.innerHTML = `<div class="empty-state">Failed to load logs: ${escapeHtml(
      error.message
    )}</div>`;
  }
}

function renderLogs() {
  const searchTerm = searchInput.value.toLowerCase();
  const levelValue = levelFilter.value;
  const sourceValue = sourceFilter.value;

  let filteredLogs = allLogs;

  if (searchTerm) {
    filteredLogs = filteredLogs.filter(
      (log) =>
        String(log.message || '').toLowerCase().includes(searchTerm) ||
        (log.data && JSON.stringify(log.data).toLowerCase().includes(searchTerm))
    );
  }

  if (levelValue !== 'all') {
    filteredLogs = filteredLogs.filter((log) => log.level === levelValue);
  }

  if (sourceValue !== 'all') {
    filteredLogs = filteredLogs.filter((log) => log.source === sourceValue);
  }

  updateStats();

  if (filteredLogs.length === 0) {
    logsContainer.innerHTML = '<div class="empty-state">No log events match your filters</div>';
    return;
  }

  logsContainer.innerHTML = filteredLogs
    .map((log) => {
      const timestamp = new Date(log.timestamp).toLocaleString();
      const dataHtml = log.data
        ? `<div class="log-data">${escapeHtml(
            typeof log.data === 'string' ? log.data : JSON.stringify(log.data, null, 2)
          )}</div>`
        : '';

      return `
        <div class="log-entry">
          <div class="log-timestamp">${escapeHtml(timestamp)}</div>
          <div class="log-level ${escapeHtml(log.level)}">${escapeHtml(log.level)}</div>
          <div class="log-source">${escapeHtml(log.source)}</div>
          <div class="log-message">${escapeHtml(log.message)}</div>
          ${dataHtml}
        </div>
      `;
    })
    .join('');
}

function updateStats() {
  document.getElementById('totalCount').textContent = allLogs.length;
  document.getElementById('infoCount').textContent = allLogs.filter(
    (l) => l.level === 'info'
  ).length;
  document.getElementById('warnCount').textContent = allLogs.filter(
    (l) => l.level === 'warn'
  ).length;
  document.getElementById('errorCount').textContent = allLogs.filter(
    (l) => l.level === 'error'
  ).length;
}

async function clearLogs() {
  if (!confirm('Clear all recorded activity logs?')) return;

  try {
    await chrome.runtime.sendMessage({ action: 'CLEAR_LOGS' });
    allLogs = [];
    renderLogs();
  } catch (error) {
    alert('Failed to clear logs: ' + error.message);
  }
}

function exportLogs() {
  const dataStr = JSON.stringify(allLogs, null, 2);
  const dataBlob = new Blob([dataStr], { type: 'application/json' });
  const url = URL.createObjectURL(dataBlob);

  const a = document.createElement('a');
  a.href = url;
  a.download = `n8n-sender-logs-${new Date().toISOString().split('T')[0]}.json`;
  a.click();

  URL.revokeObjectURL(url);
}

function toggleAutoRefresh() {
  if (autoRefreshInterval) {
    clearInterval(autoRefreshInterval);
    autoRefreshInterval = null;
  }

  if (autoRefreshCheckbox.checked) {
    autoRefreshInterval = setInterval(loadLogs, 2000);
  }
}

function escapeHtml(text) {
  const div = document.createElement('div');
  div.textContent = String(text ?? '');
  return div.innerHTML;
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.debugLogs && autoRefreshCheckbox.checked) {
    allLogs = changes.debugLogs.newValue || [];
    renderLogs();
  }
});
