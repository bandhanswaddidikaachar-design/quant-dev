const PANEL_STYLES = `
:root { color-scheme: dark; --bg:#0d1117; --panel:#161b22; --panel2:#1c222b; --border:#30363d; --text:#e6edf3; --muted:#8b949e; --accent:#58a6ff; --ok:#3fb950; --warn:#d29922; --bad:#f85149; }
* { box-sizing: border-box; }
body { margin:0; background:radial-gradient(1200px 500px at 15% -10%, #16233a 0%, var(--bg) 55%); color:var(--text); font:14px/1.55 -apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans", Helvetica, Arial, sans-serif; }
.qg-qc { max-width:1180px; margin:0 auto; padding:32px 20px 64px; }
.qg-qc-header { display:flex; flex-wrap:wrap; align-items:flex-end; justify-content:space-between; gap:16px; margin-bottom:22px; }
.qg-qc-eyebrow { margin:0 0 4px; color:var(--muted); font-size:12px; letter-spacing:.08em; text-transform:uppercase; }
.qg-qc h1 { margin:0; font-size:32px; line-height:1.1; letter-spacing:-.01em; }
.qg-qc-sub { margin:8px 0 0; color:var(--muted); max-width:720px; }
.qg-qc-controls { display:flex; align-items:center; gap:10px; }
.qg-qc-link { color:var(--accent); text-decoration:none; font-weight:600; }
.qg-qc-btn { border:1px solid var(--border); border-radius:7px; background:#21262d; color:var(--text); padding:8px 14px; cursor:pointer; font:inherit; font-weight:600; }
.qg-qc-btn:hover { border-color:var(--accent); }
.qg-qc-btn:disabled { opacity:.55; cursor:progress; }
.qg-qc-btn-primary { background:#1f6feb; border-color:#388bfd; color:#fff; }
.qg-qc-btn-primary:hover { background:#2a7bf5; }
.qg-qc-btn-ghost { background:transparent; }
.qg-qc-panel { border:1px solid var(--border); border-radius:10px; background:var(--panel); padding:18px; margin-bottom:18px; }
.qg-qc-panel h2 { margin:0 0 4px; font-size:16px; }
.qg-qc-panel-desc { margin:0 0 14px; color:var(--muted); font-size:13px; }
.qg-qc-form { display:grid; grid-template-columns:minmax(220px,1.4fr) minmax(120px,.5fr); gap:12px; }
.qg-qc-field { display:flex; flex-direction:column; gap:6px; }
.qg-qc-field-wide { grid-column:1 / -1; }
.qg-qc-field label { color:var(--muted); font-size:12px; font-weight:600; letter-spacing:.03em; }
.qg-qc-field input, .qg-qc-field textarea { width:100%; border:1px solid var(--border); border-radius:7px; background:#0d1117; color:var(--text); padding:9px 11px; font:inherit; }
.qg-qc-field textarea { min-height:64px; resize:vertical; }
.qg-qc-field input:focus, .qg-qc-field textarea:focus { outline:2px solid rgba(56,139,253,.45); border-color:var(--accent); }
.qg-qc-form-actions { grid-column:1 / -1; display:flex; flex-wrap:wrap; align-items:center; gap:12px; }
.qg-qc-hint { color:var(--muted); font-size:12px; }
.qg-qc-error { border:1px solid var(--bad); border-radius:8px; background:rgba(248,81,73,.1); color:#ffb4ae; padding:10px 12px; margin-bottom:16px; overflow-wrap:anywhere; }
.qg-qc-notice { border:1px solid var(--accent); border-radius:8px; background:rgba(88,166,255,.08); color:#cfe4ff; padding:10px 12px; margin-bottom:16px; overflow-wrap:anywhere; }
.qg-qc-cards { display:grid; grid-template-columns:repeat(auto-fit, minmax(150px, 1fr)); gap:10px; margin-bottom:18px; }
.qg-qc-card { display:flex; flex-direction:column; gap:4px; border:1px solid var(--border); border-radius:8px; background:var(--panel); padding:12px; }
.qg-qc-card-label { color:var(--muted); font-size:11px; text-transform:uppercase; letter-spacing:.06em; }
.qg-qc-card strong { font-size:17px; overflow-wrap:anywhere; }
.qg-qc-plan-head { display:flex; flex-wrap:wrap; align-items:center; gap:10px; justify-content:space-between; margin-bottom:10px; }
.qg-qc-plan-meta { color:var(--muted); font-size:12px; overflow-wrap:anywhere; }
.qg-qc-plan { margin:0; padding:14px; border:1px solid var(--border); border-radius:8px; background:#0b0f15; white-space:pre-wrap; word-break:break-word; font:13px/1.6 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; max-height:520px; overflow:auto; }
.qg-qc-plan-empty { margin:0; color:var(--muted); }
.qg-qc-table-wrap { overflow-x:auto; }
.qg-qc-table { width:100%; border-collapse:collapse; font-size:13px; }
.qg-qc-table th, .qg-qc-table td { padding:8px 10px; border-bottom:1px solid var(--border); text-align:left; vertical-align:top; white-space:nowrap; }
.qg-qc-table th { color:var(--muted); font-weight:600; }
.qg-qc-table tbody tr { cursor:pointer; }
.qg-qc-table tbody tr:hover { background:rgba(88,166,255,.06); }
.qg-qc-table tbody tr.is-selected { background:rgba(88,166,255,.12); }
.qg-qc-status { display:inline-block; border-radius:999px; border:1px solid var(--border); padding:1px 8px; font-size:11px; font-weight:700; }
.qg-qc-status-RUNNING { color:var(--accent); border-color:var(--accent); }
.qg-qc-status-COMPLETED { color:var(--ok); border-color:var(--ok); }
.qg-qc-status-FAILED, .qg-qc-status-BLOCKED { color:var(--bad); border-color:var(--bad); }
.qg-qc-status-CANCELLED, .qg-qc-status-QUEUED { color:var(--warn); border-color:var(--warn); }
.qg-qc-audit { list-style:none; margin:0; padding:0; display:grid; gap:4px; font-family:ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size:12px; }
.qg-qc-audit li { color:var(--muted); overflow-wrap:anywhere; }
.qg-qc-empty { margin:0; color:var(--muted); }
.qg-qc-live { display:inline-flex; align-items:center; gap:6px; color:var(--muted); font-size:12px; }
.qg-qc-dot { width:8px; height:8px; border-radius:999px; background:var(--bad); display:inline-block; }
.qg-qc-dot.is-ok { background:var(--ok); }
@media (max-width: 640px) { .qg-qc { padding:20px 14px 48px; } .qg-qc h1 { font-size:26px; } .qg-qc-form { grid-template-columns:1fr; } }
`;

const PANEL_SCRIPT = `
(function () {
  'use strict';
  var statusUrl = '/quantcode/api/status';
  var dispatchUrl = '/quantcode/api/dispatch';
  var state = { jobs: [], selectedJobId: null, pollTimer: null, busy: false };

  function el(id) { return document.getElementById(id); }
  function setText(id, value) {
    var node = el(id);
    if (!node) return;
    node.textContent = value === undefined || value === null || value === '' ? '\\u2014' : String(value);
  }
  function showError(message) {
    var box = el('qc-error');
    if (!box) return;
    if (!message) { box.hidden = true; box.textContent = ''; return; }
    box.hidden = false;
    box.textContent = message;
  }
  function showNotice(message) {
    var box = el('qc-notice');
    if (!box) return;
    if (!message) { box.hidden = true; box.textContent = ''; return; }
    box.hidden = false;
    box.textContent = message;
  }

  function renderSummary(data) {
    var webhook = data.webhook || {};
    var jobs = data.jobs || {};
    var analysis = data.analysis || {};
    setText('qc-service', data.service === 'quantcode' ? 'online' : (data.service || 'unknown'));
    setText('qc-model', analysis.model || webhook.model);
    setText('qc-analysis', analysis.available ? 'ready' : 'unavailable');
    setText('qc-executor', webhook.executorConfigured ? (webhook.executorMode || 'configured') : 'unconfigured');
    setText('qc-store', webhook.jobStore || 'memory');
    setText('qc-total', jobs.total);
    setText('qc-running', jobs.running);
    setText('qc-completed', jobs.completed);
    setText('qc-failed', jobs.failed);
    var dot = el('qc-live-dot');
    if (dot) dot.className = 'qg-qc-dot is-ok';
    setText('qc-updated', 'Live \\u00b7 updated ' + new Date().toLocaleTimeString());
    if (analysis.available === false) {
      showNotice('QuantCode read token is not configured on the dispatcher, so new analyses are disabled. Status below is still live.');
    } else {
      showNotice('');
    }
  }

  function statusBadge(status) {
    var badge = document.createElement('span');
    var value = String(status || 'UNKNOWN');
    badge.className = 'qg-qc-status qg-qc-status-' + value.replace(/[^A-Z_]/g, '');
    badge.textContent = value;
    return badge;
  }

  function formatJobError(code) {
    if (code === 'ROUTER_RATE_LIMITED') return 'ROUTER_RATE_LIMITED (Quanty daily quota reached; resets 00:00 UTC \\u2014 resubmit after the reset)';
    if (code === 'ROUTER_TIMEOUT') return 'ROUTER_TIMEOUT (Quanty did not reply in time \\u2014 resubmit to retry)';
    if (code === 'ROUTER_HTTP_401' || code === 'ROUTER_HTTP_403') return (code || 'ROUTER_AUTH') + ' (dispatcher router key was rejected \\u2014 operator must fix the router key)';
    return code || 'unknown error';
  }

  function renderPlan(job) {
    var meta = el('qc-plan-meta');
    var pre = el('qc-plan');
    var empty = el('qc-plan-empty');
    if (!meta || !pre || !empty) return;
    if (!job) {
      meta.textContent = '';
      pre.hidden = true;
      pre.textContent = '';
      empty.hidden = false;
      empty.textContent = 'Run an analysis to see the Quanty plan here.';
      return;
    }
    var parts = [job.repoFullName + ' #' + job.issueNumber, job.jobId, job.status];
    if (job.issueTitle) parts.push(job.issueTitle);
    if (job.dispatchError) parts.push('error: ' + formatJobError(job.dispatchError));
    meta.textContent = parts.join(' \\u00b7 ');
    if (job.plan) {
      pre.hidden = false;
      pre.textContent = job.plan;
      empty.hidden = true;
      empty.textContent = '';
    } else if (job.status === 'RUNNING' || job.status === 'QUEUED') {
      pre.hidden = true;
      pre.textContent = '';
      empty.hidden = false;
      empty.textContent = 'QuantCode is running Quanty (' + (job.mode || 'plan') + ') for this issue\\u2026';
    } else if (job.status === 'FAILED') {
      pre.hidden = true;
      pre.textContent = '';
      empty.hidden = false;
      empty.textContent = 'Analysis failed: ' + formatJobError(job.dispatchError);
    } else {
      pre.hidden = true;
      pre.textContent = '';
      empty.hidden = false;
      empty.textContent = 'No plan text is stored on this job.';
    }
  }

  function renderJobs(list) {
    var body = el('qc-jobs');
    var empty = el('qc-jobs-empty');
    if (!body) return;
    body.textContent = '';
    var rows = Array.isArray(list) ? list.slice().reverse() : [];
    state.jobs = rows;
    if (empty) empty.hidden = rows.length > 0;
    for (var i = 0; i < rows.length; i += 1) {
      var job = rows[i];
      var tr = document.createElement('tr');
      tr.setAttribute('data-job-id', job.jobId);
      if (job.jobId === state.selectedJobId) tr.className = 'is-selected';
      var repoCell = document.createElement('td');
      repoCell.textContent = job.repoFullName;
      tr.appendChild(repoCell);
      var issueCell = document.createElement('td');
      issueCell.textContent = '#' + job.issueNumber + (job.issueTitle ? ' ' + job.issueTitle : '');
      tr.appendChild(issueCell);
      var modeCell = document.createElement('td');
      modeCell.textContent = job.mode || '';
      tr.appendChild(modeCell);
      var statusCell = document.createElement('td');
      statusCell.appendChild(statusBadge(job.status));
      tr.appendChild(statusCell);
      var planCell = document.createElement('td');
      planCell.textContent = job.plan ? (job.plan.length + ' chars') : (job.dispatchError || '');
      tr.appendChild(planCell);
      var updatedCell = document.createElement('td');
      updatedCell.textContent = job.updatedAt || '';
      tr.appendChild(updatedCell);
      (function (selected) {
        tr.addEventListener('click', function () {
          state.selectedJobId = selected.jobId;
          renderPlan(selected);
          renderJobs(state.jobs);
        });
      })(job);
      body.appendChild(tr);
    }
  }

  function renderAudit(list) {
    var ul = el('qc-audit');
    var empty = el('qc-audit-empty');
    if (!ul) return;
    ul.textContent = '';
    var entries = Array.isArray(list) ? list.slice().reverse() : [];
    if (empty) empty.hidden = entries.length > 0;
    for (var i = 0; i < entries.length; i += 1) {
      var entry = entries[i];
      var li = document.createElement('li');
      var text = (entry.ts || '') + ' ' + (entry.decision || '');
      if (entry.repo) text += ' ' + entry.repo;
      if (entry.issue !== undefined) text += '#' + entry.issue;
      if (entry.job_id) text += ' job=' + entry.job_id;
      if (entry.error) text += ' error=' + entry.error;
      li.textContent = text;
      ul.appendChild(li);
    }
  }

  function schedulePoll(ms) {
    if (state.pollTimer) window.clearTimeout(state.pollTimer);
    state.pollTimer = window.setTimeout(refresh, ms);
  }

  function isBusyJob(job) { return job.status === 'RUNNING' || job.status === 'QUEUED'; }

  function refresh() {
    return fetch(statusUrl, { headers: { accept: 'application/json' }, credentials: 'same-origin' })
      .then(function (res) {
        if (!res.ok) {
          return res.text().then(function (text) {
            var code = '';
            try { var parsed = JSON.parse(text); if (parsed && parsed.error && parsed.error.code) code = ' ' + parsed.error.code; } catch (e) {}
            throw new Error('HTTP ' + res.status + code);
          });
        }
        return res.json();
      })
      .then(function (data) {
        showError('');
        renderSummary(data);
        renderJobs(data.recentJobs);
        renderAudit(data.auditTail);
        var jobs = Array.isArray(data.recentJobs) ? data.recentJobs : [];
        var selected = null;
        for (var i = 0; i < jobs.length; i += 1) {
          if (jobs[i].jobId === state.selectedJobId) selected = jobs[i];
        }
        if (!selected && jobs.length > 0) {
          selected = jobs[jobs.length - 1];
          state.selectedJobId = selected.jobId;
        }
        renderPlan(selected);
        var busy = jobs.some(isBusyJob);
        schedulePoll(busy ? 1500 : 10000);
      })
      .catch(function (err) {
        var dot = el('qc-live-dot');
        if (dot) dot.className = 'qg-qc-dot';
        showError('Unable to load QuantCode status: ' + (err && err.message ? err.message : 'network error'));
        schedulePoll(5000);
      });
  }

  function runAnalysis(event) {
    if (event) event.preventDefault();
    if (state.busy) return;
    var repoInput = el('qc-repo');
    var issueInput = el('qc-issue');
    var instructionInput = el('qc-instruction');
    var button = el('qc-run');
    var repo = repoInput ? repoInput.value.trim() : '';
    var issueNumber = issueInput ? Number(issueInput.value.trim()) : NaN;
    var instruction = instructionInput ? instructionInput.value.trim() : '';
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*\\/[A-Za-z0-9][A-Za-z0-9._-]*$/.test(repo)) {
      showError('Enter a repository as owner/name (for example quantadmin/Quant-Ecosystem).');
      return;
    }
    if (!Number.isInteger(issueNumber) || issueNumber < 1) {
      showError('Enter a positive issue number.');
      return;
    }
    state.busy = true;
    if (button) { button.disabled = true; button.textContent = 'QuantCode is analyzing\\u2026'; }
    showError('');
    fetch(dispatchUrl, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json', 'x-quantcode-request': 'analyze', accept: 'application/json' },
      body: JSON.stringify({ repo: repo, issueNumber: issueNumber, instruction: instruction || undefined })
    })
      .then(function (res) {
        return res.json().catch(function () { return {}; }).then(function (data) {
          if (!res.ok) {
            var code = data && data.error && data.error.code ? data.error.code + ': ' : '';
            var message = data && data.error && data.error.message ? data.error.message : ('HTTP ' + res.status);
            throw new Error(code + message);
          }
          return data;
        });
      })
      .then(function (data) {
        if (data && data.job && data.job.jobId) {
          state.selectedJobId = data.job.jobId;
          showNotice('QuantCode job ' + data.job.jobId + ' is running for ' + repo + ' #' + issueNumber + '. The plan appears below when Quanty replies.');
        }
        state.busy = false;
        if (button) { button.disabled = false; button.textContent = 'Run QuantCode \\u00b7 Analyze issue'; }
        refresh();
      })
      .catch(function (err) {
        state.busy = false;
        if (button) { button.disabled = false; button.textContent = 'Run QuantCode \\u00b7 Analyze issue'; }
        showError('QuantCode dispatch failed: ' + (err && err.message ? err.message : 'network error'));
      });
  }

  var form = el('qc-analyze-form');
  if (form) form.addEventListener('submit', runAnalysis);
  var refreshBtn = el('qc-refresh');
  if (refreshBtn) refreshBtn.addEventListener('click', function () { refresh(); });

  try {
    var params = new URLSearchParams(window.location.search);
    var repoParam = params.get('repo');
    var issueParam = params.get('issue');
    if (repoParam && el('qc-repo')) el('qc-repo').value = repoParam;
    if (issueParam && el('qc-issue')) el('qc-issue').value = issueParam;
  } catch (e) {}

  refresh();
})();
`;

export function renderQuantCodePanelHtml(): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="dark">
  <title>QuantCode · QuantGit</title>
  <style>${PANEL_STYLES}</style>
</head>
<body>
  <main class="qg-qc">
    <header class="qg-qc-header">
      <div>
        <p class="qg-qc-eyebrow">QuantGit · QuantCode</p>
        <h1>QuantCode</h1>
        <p class="qg-qc-sub">Analyze any QuantGit issue with Quanty through the live QuantCode dispatcher. Read-only plans, real job history, persisted state.</p>
      </div>
      <div class="qg-qc-controls">
        <span class="qg-qc-live"><span id="qc-live-dot" class="qg-qc-dot"></span><span id="qc-updated">connecting…</span></span>
        <a class="qg-qc-link" href="/">Back to QuantGit</a>
        <button id="qc-refresh" type="button" class="qg-qc-btn">Refresh</button>
      </div>
    </header>

    <div id="qc-error" class="qg-qc-error" hidden role="alert"></div>
    <div id="qc-notice" class="qg-qc-notice" hidden role="status"></div>

    <section class="qg-qc-panel" aria-labelledby="qc-analyze-heading">
      <h2 id="qc-analyze-heading">Analyze issue with Quanty</h2>
      <p class="qg-qc-panel-desc">QuantCode reads the issue from QuantGit, asks Quanty for a grounded read-only plan, and stores the plan on a durable job.</p>
      <form id="qc-analyze-form" class="qg-qc-form" novalidate>
        <div class="qg-qc-field">
          <label for="qc-repo">Repository</label>
          <input id="qc-repo" name="repo" type="text" autocomplete="off" spellcheck="false" placeholder="owner/repository" required>
        </div>
        <div class="qg-qc-field">
          <label for="qc-issue">Issue number</label>
          <input id="qc-issue" name="issueNumber" type="number" min="1" step="1" inputmode="numeric" placeholder="1" required>
        </div>
        <div class="qg-qc-field qg-qc-field-wide">
          <label for="qc-instruction">Operator note (optional)</label>
          <textarea id="qc-instruction" name="instruction" maxlength="2000" placeholder="Focus the plan on a specific file, failure, or acceptance criterion."></textarea>
        </div>
        <div class="qg-qc-form-actions">
          <button id="qc-run" type="submit" class="qg-qc-btn qg-qc-btn-primary">Run QuantCode · Analyze issue</button>
          <span class="qg-qc-hint">Read-only: QuantCode does not modify files or open pull requests from this panel.</span>
        </div>
      </form>
    </section>

    <section class="qg-qc-cards" aria-label="QuantCode summary">
      <article class="qg-qc-card"><span class="qg-qc-card-label">Dispatcher</span><strong id="qc-service">—</strong></article>
      <article class="qg-qc-card"><span class="qg-qc-card-label">Model</span><strong id="qc-model">—</strong></article>
      <article class="qg-qc-card"><span class="qg-qc-card-label">Analysis</span><strong id="qc-analysis">—</strong></article>
      <article class="qg-qc-card"><span class="qg-qc-card-label">Executor</span><strong id="qc-executor">—</strong></article>
      <article class="qg-qc-card"><span class="qg-qc-card-label">Job store</span><strong id="qc-store">—</strong></article>
    </section>

    <section class="qg-qc-cards" aria-label="Job counts">
      <article class="qg-qc-card"><span class="qg-qc-card-label">Total jobs</span><strong id="qc-total">—</strong></article>
      <article class="qg-qc-card"><span class="qg-qc-card-label">Running</span><strong id="qc-running">—</strong></article>
      <article class="qg-qc-card"><span class="qg-qc-card-label">Completed</span><strong id="qc-completed">—</strong></article>
      <article class="qg-qc-card"><span class="qg-qc-card-label">Failed</span><strong id="qc-failed">—</strong></article>
    </section>

    <section class="qg-qc-panel" aria-labelledby="qc-plan-heading">
      <div class="qg-qc-plan-head">
        <h2 id="qc-plan-heading">Quanty plan</h2>
        <span id="qc-plan-meta" class="qg-qc-plan-meta"></span>
      </div>
      <pre id="qc-plan" class="qg-qc-plan" hidden></pre>
      <p id="qc-plan-empty" class="qg-qc-plan-empty">Run an analysis to see the Quanty plan here.</p>
    </section>

    <section class="qg-qc-panel" aria-labelledby="qc-jobs-heading">
      <div class="qg-qc-plan-head">
        <h2 id="qc-jobs-heading">Recent jobs</h2>
        <span class="qg-qc-hint">Click a job to view its plan.</span>
      </div>
      <div class="qg-qc-table-wrap">
        <table class="qg-qc-table">
          <thead>
            <tr>
              <th scope="col">Repository</th>
              <th scope="col">Issue</th>
              <th scope="col">Mode</th>
              <th scope="col">Status</th>
              <th scope="col">Plan / error</th>
              <th scope="col">Updated</th>
            </tr>
          </thead>
          <tbody id="qc-jobs"></tbody>
        </table>
      </div>
      <p id="qc-jobs-empty" class="qg-qc-empty" hidden>No QuantCode jobs yet.</p>
    </section>

    <section class="qg-qc-panel" aria-labelledby="qc-audit-heading">
      <div class="qg-qc-panel-head">
        <h2 id="qc-audit-heading">Audit tail</h2>
      </div>
      <ul id="qc-audit" class="qg-qc-audit"></ul>
      <p id="qc-audit-empty" class="qg-qc-empty" hidden>No audit entries.</p>
    </section>
  </main>
  <script>${PANEL_SCRIPT}</script>
</body>
</html>
`;
}
