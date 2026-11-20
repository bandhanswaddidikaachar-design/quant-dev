/**
 * QuantDev (QuantGit + Coding Agents + QuantStore) — Standalone Luxury Industrial Obsidian UI (Port: 4230)
 *
 * Wired 100% live to:
 *  - GET/POST /v1/repos (GitHub CODE + Hugging Face MODEL/DATASET/SPACE)
 *  - GET /v1/repos/:owner/:name & POST /v1/hf/models/:owner/:name/lfs
 *  - GET/POST /v1/agents/runs (OpenCode / OpenHands -> Firecracker MicroVMs)
 *  - GET/POST /v1/store/listings (QuantStore AGPL Firewall + 85/15 Creator Split)
 */

export function renderQuantDevHtml(): string {
  return `<!DOCTYPE html>
<html lang="en" class="dark">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <meta name="theme-color" content="#090A0E" />
  <title>QuantGit &amp; QuantStore — Sovereign Code, Models &amp; Marketplace</title>
  <style>
    :root {
      --bg-canvas: #090A0E; --bg-panel: #111318; --bg-elevated: #161922;
      --border: #1C1F26; --border-strong: #2A2F3D; --accent: #FF7A00;
      --accent-dim: rgba(255, 122, 0, 0.14); --text-primary: #F3F4F6;
      --text-secondary: #9CA3AF; --text-muted: #6B7280;
      --green: #10B981; --red: #EF4444;
      --font-sans: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      --font-mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    html, body { min-height: 100%; max-width: 100vw; overflow-x: hidden; background: var(--bg-canvas); color: var(--text-primary); font-family: var(--font-sans); font-size: 13px; line-height: 1.5; }
    button, input, select, textarea { font-family: inherit; color: inherit; }

    .topbar {
      position: sticky; top: 0; z-index: 40; height: 52px; padding: 0 14px;
      background: rgba(17,19,24,0.95); backdrop-filter: blur(12px);
      border-bottom: 1px solid var(--border);
      display: flex; align-items: center; justify-content: space-between; gap: 10px;
    }
    .brand { display: flex; align-items: center; gap: 9px; font-weight: 700; font-size: 13.5px; flex-shrink: 0; }
    .brand-mark { width: 28px; height: 28px; border-radius: 7px; background: linear-gradient(135deg,#FF7A00,#C45300); color: #090A0E; font-weight: 800; display: grid; place-items: center; }
    .tabs { display: flex; gap: 4px; overflow-x: auto; }
    .tab-btn { height: 32px; padding: 0 11px; border-radius: 6px; border: 1px solid transparent; background: transparent; color: var(--text-secondary); font-size: 12px; font-weight: 600; cursor: pointer; white-space: nowrap; }
    .tab-btn.active { background: var(--bg-elevated); color: var(--text-primary); border-color: var(--accent); }

    .shell { max-width: 1380px; margin: 0 auto; padding: 16px; }
    .grid-2 { display: grid; grid-template-columns: minmax(300px, 390px) minmax(0, 1fr); gap: 16px; align-items: start; }
    @media (max-width: 900px) { .grid-2 { grid-template-columns: 1fr; } }

    .card { background: var(--bg-panel); border: 1px solid var(--border); border-radius: 10px; overflow: hidden; min-width: 0; }
    .card-head { padding: 11px 14px; border-bottom: 1px solid var(--border); background: rgba(22,25,34,0.6); display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
    .card-title { font-size: 13px; font-weight: 700; }
    .card-body { padding: 14px; display: flex; flex-direction: column; gap: 10px; }

    .field { display: flex; flex-direction: column; gap: 4px; }
    .field label { font-family: var(--font-mono); font-size: 10px; color: var(--text-muted); text-transform: uppercase; letter-spacing: 0.06em; }
    .input, .select, .textarea { width: 100%; padding: 7px 10px; border-radius: 7px; border: 1px solid var(--border-strong); background: var(--bg-canvas); font-size: 12.5px; outline: none; }
    .input:focus, .select:focus, .textarea:focus { border-color: var(--accent); }

    .btn { height: 33px; padding: 0 12px; border-radius: 7px; border: 1px solid var(--border-strong); background: var(--bg-elevated); font-size: 12px; font-weight: 600; cursor: pointer; display: inline-flex; align-items: center; justify-content: center; gap: 6px; white-space: nowrap; }
    .btn:hover { border-color: var(--accent); }
    .btn.primary { background: var(--accent); color: #090A0E; border-color: var(--accent); font-weight: 700; }

    .badge { font-family: var(--font-mono); font-size: 10px; padding: 2px 7px; border-radius: 4px; border: 1px solid var(--border-strong); text-transform: uppercase; }
    .badge.green { color: #34D399; border-color: rgba(16,185,129,0.4); background: rgba(16,185,129,0.12); }
    .badge.orange { color: #FFA34D; border-color: rgba(255,122,0,0.45); background: var(--accent-dim); }
    .badge.red { color: #F87171; border-color: rgba(239,68,68,0.5); background: rgba(239,68,68,0.14); }

    .row { background: var(--bg-canvas); border: 1px solid var(--border); border-radius: 8px; padding: 11px 12px; display: flex; flex-direction: column; gap: 5px; }
    .mono { font-family: var(--font-mono); font-size: 11px; color: var(--text-muted); word-break: break-all; }
    .view { display: none; }
    .view.active { display: block; }
    .toast { position: fixed; bottom: 16px; right: 16px; z-index: 90; background: var(--bg-elevated); border: 1px solid var(--accent); padding: 9px 14px; border-radius: 8px; font-size: 12px; display: none; }
    .toast.show { display: block; }
  </style>
</head>
<body data-app="quant-dev">
  <header class="topbar">
    <div class="brand">
      <div class="brand-mark">Q</div>
      <span>QuantGit &amp; Store</span>
    </div>
    <nav class="tabs" role="tablist">
      <button class="tab-btn active" data-view="repos" type="button">Code &amp; AI Models Hub</button>
      <button class="tab-btn" data-view="agents" type="button">Coding Agents</button>
      <button class="tab-btn" data-view="store" type="button">QuantStore (85/15)</button>
    </nav>
    <button class="btn" id="refresh-all" type="button" style="height:28px;font-size:11px;">Refresh</button>
  </header>

  <main class="shell">
    <!-- TAB 1: Unified Code + HF Models Hub -->
    <section class="view active" id="view-repos">
      <div class="grid-2">
        <div class="card">
          <div class="card-head"><span class="card-title">Create Unified Repo (Code / Model / Dataset)</span></div>
          <div class="card-body">
            <div class="field"><label for="r-owner">Owner / Org</label><input class="input" id="r-owner" value="quantrinitylab" /></div>
            <div class="field"><label for="r-name">Repository Name</label><input class="input" id="r-name" placeholder="bharat-voice-7b" /></div>
            <div class="field">
              <label for="r-kind">Repository Kind</label>
              <select class="select" id="r-kind">
                <option value="CODE">CODE (Git Repository)</option>
                <option value="MODEL">MODEL (Hugging Face Weights LFS)</option>
                <option value="DATASET">DATASET (Parquet / Arrow LFS)</option>
                <option value="SPACE">SPACE (Interactive App)</option>
              </select>
            </div>
            <div class="field"><label for="r-desc">Description</label><input class="input" id="r-desc" placeholder="Sovereign repo description" /></div>
            <button class="btn primary" id="create-repo-btn" type="button">Create Repository</button>
          </div>
        </div>

        <div class="card">
          <div class="card-head">
            <span class="card-title">QuantGit Repositories</span>
            <span class="badge orange" id="repos-count">0 repos</span>
          </div>
          <div class="card-body" id="repos-list"></div>
        </div>
      </div>
    </section>

    <!-- TAB 2: Autonomous Coding Agents -->
    <section class="view" id="view-agents">
      <div class="grid-2">
        <div class="card">
          <div class="card-head"><span class="card-title">Dispatch Autonomous Coding Agent</span><span class="badge green">FIRECRACKER</span></div>
          <div class="card-body">
            <div class="field">
              <label for="ag-engine">Agent Engine</label>
              <select class="select" id="ag-engine">
                <option value="opencode">OpenCode (MIT Plan/Build)</option>
                <option value="openhands">OpenHands (MIT Issue-to-PR + Receipt)</option>
              </select>
            </div>
            <div class="field"><label for="ag-owner">Repo Owner</label><input class="input" id="ag-owner" value="quantrinitylab" /></div>
            <div class="field"><label for="ag-repo">Repo Name</label><input class="input" id="ag-repo" placeholder="my-service" /></div>
            <div class="field"><label for="ag-prompt">Engineering Task Prompt</label><textarea class="textarea" id="ag-prompt" rows="3" placeholder="Implement feature and run unit tests before opening PR..."></textarea></div>
            <button class="btn primary" id="dispatch-agent-btn" type="button">Dispatch Agent in Sandbox</button>
          </div>
        </div>
        <div class="card">
          <div class="card-head"><span class="card-title">Agent Execution Runs &amp; Verification Receipts</span></div>
          <div class="card-body" id="agents-list"></div>
        </div>
      </div>
    </section>

    <!-- TAB 3: QuantStore Marketplace -->
    <section class="view" id="view-store">
      <div class="grid-2">
        <div class="card">
          <div class="card-head"><span class="card-title">Publish to QuantStore</span><span class="badge orange">AGPL FIREWALL</span></div>
          <div class="card-body">
            <div class="field"><label for="st-name">Listing Name</label><input class="input" id="st-name" placeholder="QuantRide Mini-Program" /></div>
            <div class="field">
              <label for="st-kind">Category</label>
              <select class="select" id="st-kind">
                <option value="MINI_PROGRAM">Mini-Program (QuickJS)</option>
                <option value="MCP_SKILL">Quanty MCP Skill</option>
                <option value="AI_MODEL">AI Model Weights</option>
                <option value="APP_TEMPLATE">Cloud App Template</option>
              </select>
            </div>
            <div class="field">
              <label for="st-license">SPDX License (AGPL/GPL auto-rejected 403!)</label>
              <select class="select" id="st-license">
                <option value="MIT">MIT (Permissive - Allowed)</option>
                <option value="Apache-2.0">Apache-2.0 (Permissive - Allowed)</option>
                <option value="AGPL-3.0">AGPL-3.0 (Banned - Test 403 Firewall!)</option>
              </select>
            </div>
            <div class="field"><label for="st-price">Price (Quant Credits, 85% to Creator)</label><input class="input" id="st-price" type="number" value="100" /></div>
            <button class="btn primary" id="publish-store-btn" type="button">Publish Listing</button>
          </div>
        </div>
        <div class="card">
          <div class="card-head"><span class="card-title">QuantStore Verified Marketplace</span><span class="badge green" id="store-count">0 listings</span></div>
          <div class="card-body" id="store-list"></div>
        </div>
      </div>
    </section>
  </main>

  <div class="toast" id="toast" role="status"></div>

  <script>
    (function () {
      const esc = (v) => String(v == null ? '' : v).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
      function toast(msg) {
        const el = document.getElementById('toast');
        el.textContent = msg; el.classList.add('show');
        clearTimeout(el._t); el._t = setTimeout(() => el.classList.remove('show'), 2800);
      }
      async function reqJson(url, opts) {
        const res = await fetch(url, Object.assign({ headers: { 'content-type': 'application/json' } }, opts || {}));
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error((data.error && data.error.message) || ('HTTP ' + res.status));
        return data;
      }

      document.querySelectorAll('.tab-btn').forEach((b) => b.addEventListener('click', () => {
        document.querySelectorAll('.tab-btn').forEach((x) => x.classList.remove('active'));
        document.querySelectorAll('.view').forEach((v) => v.classList.remove('active'));
        b.classList.add('active');
        document.getElementById('view-' + b.getAttribute('data-view')).classList.add('active');
      }));

      async function loadRepos() {
        const data = await reqJson('/v1/repos');
        const list = data.repos || [];
        document.getElementById('repos-count').textContent = list.length + ' repos';
        const el = document.getElementById('repos-list');
        if (list.length === 0) {
          el.innerHTML = '<div class="mono">0 repositories yet. Create a CODE or MODEL repository on the left.</div>';
          return;
        }
        el.innerHTML = list.map((r) =>
          '<div class="row"><div style="display:flex;justify-content:space-between;align-items:center;gap:8px;"><strong>' + esc(r.fullName || (r.owner + '/' + r.name)) + '</strong><span class="badge orange">' + esc(r.kind) + '</span></div>' +
          '<div class="mono">' + esc(r.description || 'No description') + ' · visibility: ' + esc(r.visibility) + '</div></div>'
        ).join('');
      }

      async function loadAgents() {
        const data = await reqJson('/v1/agents/runs');
        const list = data.runs || [];
        const el = document.getElementById('agents-list');
        if (list.length === 0) {
          el.innerHTML = '<div class="mono">0 coding agent runs yet. Dispatch OpenCode or OpenHands on the left.</div>';
          return;
        }
        el.innerHTML = list.map((r) =>
          '<div class="row"><div style="display:flex;justify-content:space-between;align-items:center;gap:8px;"><strong>' + esc(r.engine) + ' · ' + esc(r.repoFullName || r.repoName) + '</strong><span class="badge green">' + esc(r.status) + '</span></div>' +
          '<div class="mono">Runtime: ' + esc(r.runtime) + ' · Run ID: ' + esc(r.runId) + '</div></div>'
        ).join('');
      }

      async function loadStore() {
        const data = await reqJson('/v1/store/listings');
        const list = data.listings || [];
        document.getElementById('store-count').textContent = list.length + ' listings';
        const el = document.getElementById('store-list');
        if (list.length === 0) {
          el.innerHTML = '<div class="mono">0 QuantStore listings yet. Publish a permissive MIT/Apache-2.0 listing (or try AGPL-3.0 to test the 403 License Firewall!).</div>';
          return;
        }
        el.innerHTML = list.map((l) =>
          '<div class="row"><div style="display:flex;justify-content:space-between;align-items:center;gap:8px;"><strong>' + esc(l.name) + '</strong><span class="badge green">' + esc(l.license) + ' · ' + esc(l.priceCredits) + ' cr</span></div>' +
          '<div class="mono">' + esc(l.kind) + ' · Creator 85% / Platform 15%</div></div>'
        ).join('');
      }

      document.getElementById('create-repo-btn').addEventListener('click', async () => {
        try {
          await reqJson('/v1/repos', {
            method: 'POST',
            body: JSON.stringify({
              owner: document.getElementById('r-owner').value.trim(),
              name: document.getElementById('r-name').value.trim(),
              kind: document.getElementById('r-kind').value,
              visibility: 'public',
              description: document.getElementById('r-desc').value.trim(),
            }),
          });
          toast('Repository created in QuantGit'); loadRepos();
        } catch (err) { toast(err.message); }
      });

      document.getElementById('dispatch-agent-btn').addEventListener('click', async () => {
        try {
          await reqJson('/v1/agents/runs', {
            method: 'POST',
            body: JSON.stringify({
              engine: document.getElementById('ag-engine').value,
              owner: document.getElementById('ag-owner').value.trim(),
              repoName: document.getElementById('ag-repo').value.trim(),
              prompt: document.getElementById('ag-prompt').value.trim(),
              runtime: 'firecracker-microvm',
            }),
          });
          toast('Coding Agent dispatched to Firecracker sandbox'); loadAgents();
        } catch (err) { toast(err.message); }
      });

      document.getElementById('publish-store-btn').addEventListener('click', async () => {
        try {
          const name = document.getElementById('st-name').value.trim();
          const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || ('app-' + Date.now());
          await reqJson('/v1/store/listings', {
            method: 'POST',
            body: JSON.stringify({
              slug,
              name,
              creatorId: 'founder-1',
              kind: document.getElementById('st-kind').value,
              version: '1.0.0',
              license: document.getElementById('st-license').value,
              priceCredits: Number(document.getElementById('st-price').value || 0),
              description: 'Published live from QuantStore Obsidian UI',
            }),
          });
          toast('Published to QuantStore (85/15 split active)'); loadStore();
        } catch (err) { toast('Blocked: ' + err.message); }
      });

      document.getElementById('refresh-all').addEventListener('click', () => { loadRepos(); loadAgents(); loadStore(); });
      loadRepos(); loadAgents(); loadStore();
    })();
  </script>
</body>
</html>`;
}
