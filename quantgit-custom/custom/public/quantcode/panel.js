/* QuantCode status panel (dependency-free, CSP-friendly, XSS-safe via textContent). */
(() => {
  'use strict';

  const TOKEN_KEY = 'quantcode_admin_token';
  const meta = document.querySelector('meta[name="quantcode-status-url"]');
  const statusUrl = (meta && meta.getAttribute('content')) || '/v1/quantcode/status';

  const el = (id) => document.getElementById(id);
  const setText = (id, value) => {
    const node = el(id);
    if (node) node.textContent = value === undefined || value === null || value === '' ? '—' : String(value);
  };

  const endpointEl = el('qc-endpoint');
  if (endpointEl) endpointEl.textContent = statusUrl;

  const tokenInput = el('qc-token');
  if (tokenInput) {
    try {
      const saved = window.sessionStorage.getItem(TOKEN_KEY);
      if (saved) tokenInput.value = saved;
    } catch {
      /* sessionStorage unavailable */
    }
  }

  function showError(message) {
    const box = el('qc-error');
    if (!box) return;
    if (!message) {
      box.hidden = true;
      box.textContent = '';
      return;
    }
    box.hidden = false;
    box.textContent = message;
  }

  function currentToken() {
    return tokenInput && tokenInput.value ? tokenInput.value.trim() : '';
  }

  function renderSummary(data) {
    const webhook = data.webhook || {};
    const jobs = data.jobs || {};
    setText('qc-executor', webhook.executorConfigured ? webhook.executorMode || 'configured' : 'unconfigured');
    setText('qc-store', webhook.jobStore || 'memory');
    setText('qc-secret', webhook.secretConfigured ? 'configured' : 'missing');
    setText('qc-active', jobs.active);
    setText('qc-total', jobs.total);
    setText('qc-running', jobs.running);
    setText('qc-completed', jobs.completed);
    setText('qc-failed', jobs.failed);
    setText('qc-blocked', jobs.blocked);
    setText('qc-cancelled', jobs.cancelled);
  }

  function renderJobs(list) {
    const body = el('qc-jobs');
    const empty = el('qc-jobs-empty');
    if (!body) return;
    body.textContent = '';
    const rows = Array.isArray(list) ? list : [];
    if (empty) empty.hidden = rows.length > 0;
    for (const job of rows) {
      const tr = document.createElement('tr');
      const cells = [
        job.jobId,
        job.repoFullName,
        job.issueNumber === undefined ? '' : `#${job.issueNumber}`,
        job.branchName,
      ];
      for (const value of cells) {
        const td = document.createElement('td');
        td.textContent = value === undefined || value === null ? '' : String(value);
        tr.appendChild(td);
      }
      const statusTd = document.createElement('td');
      const badge = document.createElement('span');
      const status = String(job.status || 'UNKNOWN');
      badge.className = 'qg-qc-status qg-qc-status-' + status.replace(/[^A-Z_]/g, '');
      badge.textContent = status;
      statusTd.appendChild(badge);
      tr.appendChild(statusTd);
      for (const value of [job.agentRunId, job.updatedAt, job.dispatchError]) {
        const td = document.createElement('td');
        td.textContent = value === undefined || value === null ? '' : String(value);
        tr.appendChild(td);
      }
      body.appendChild(tr);
    }
  }

  function renderAudit(list) {
    const ul = el('qc-audit');
    const empty = el('qc-audit-empty');
    if (!ul) return;
    ul.textContent = '';
    const entries = Array.isArray(list) ? list : [];
    if (empty) empty.hidden = entries.length > 0;
    for (const entry of entries) {
      const li = document.createElement('li');
      const ts = entry.ts || '';
      const decision = entry.decision || '';
      const repo = entry.repo ? ` ${entry.repo}` : '';
      const issue = entry.issue !== undefined ? `#${entry.issue}` : '';
      const job = entry.job_id ? ` job=${entry.job_id}` : '';
      li.textContent = `${ts} ${decision}${repo}${issue}${job}`;
      ul.appendChild(li);
    }
  }

  async function refresh() {
    const headers = { accept: 'application/json' };
    const token = currentToken();
    if (token) headers['x-quant-admin-token'] = token;
    showError('');
    try {
      const res = await fetch(statusUrl, { headers, credentials: 'same-origin' });
      if (!res.ok) {
        let code = `HTTP ${res.status}`;
        try {
          const err = await res.json();
          if (err && err.error && err.error.code) code += ` ${err.error.code}`;
        } catch {
          /* ignore parse failure */
        }
        if (res.status === 401) showError(`${code}: status requires loopback access or an admin token.`);
        else showError(`Unable to load QuantCode status (${code}).`);
        return;
      }
      const data = await res.json();
      renderSummary(data);
      renderJobs(data.recentJobs);
      renderAudit(data.auditTail);
      setText('qc-updated', `Updated ${new Date().toLocaleTimeString()}${data.redacted ? ' · redacted' : ''}`);
    } catch (err) {
      showError(`QuantCode status request failed: ${err && err.message ? err.message : 'network error'}`);
    }
  }

  const refreshBtn = el('qc-refresh');
  if (refreshBtn) refreshBtn.addEventListener('click', refresh);

  const saveBtn = el('qc-save-token');
  if (saveBtn) {
    saveBtn.addEventListener('click', () => {
      try {
        if (currentToken()) window.sessionStorage.setItem(TOKEN_KEY, currentToken());
        else window.sessionStorage.removeItem(TOKEN_KEY);
      } catch {
        /* ignore */
      }
      refresh();
    });
  }

  const clearBtn = el('qc-clear-token');
  if (clearBtn) {
    clearBtn.addEventListener('click', () => {
      if (tokenInput) tokenInput.value = '';
      try {
        window.sessionStorage.removeItem(TOKEN_KEY);
      } catch {
        /* ignore */
      }
      refresh();
    });
  }

  refresh();
  window.setInterval(() => {
    if (!document.hidden) refresh();
  }, 15000);
})();
