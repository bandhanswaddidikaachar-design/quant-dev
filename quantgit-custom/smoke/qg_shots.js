// Browser-smoke screenshots (CI lane). Never prints secrets.
// Usage: node qg_shots.js <outDir>
// Env: QG_SMOKE_USERNAME / QG_SMOKE_PASSWORD / QG_SMOKE_TOTP_SECRET, optional SHOT_URLS
// (comma or space separated https://*.quantrinity.in URLs, added to the default set).
// Each page is captured at 375x812 (mobile UA, touch) and 1440x900. The script reports
// horizontal overflow and visible "Gitea" text, and never opens token or key pages.
const fs = require('fs');
const nodePath = require('path');
const { chromium } = require('playwright');
const { BASE, IN_CI, creds, signIn, pathOf, overflowReport } = require('./qg_common');

const OUT = process.argv[2] || 'shots';
const MOBILE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const VIEWPORTS = {
  m375: { viewport: { width: 375, height: 812 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, userAgent: MOBILE_UA },
  d1440: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 },
};
// Pages that show tokens, keys or secrets. Never navigate there, whatever the input says.
const DENY = [
  /\/user\/settings\/(applications|keys|security|actions|hooks|oauth2)/i,
  /\/settings\/(keys|hooks|actions|secrets|variables|applications|deploy_keys)/i,
  /\/(-\/)?(admin)(\/|$)/i,
  /token|secret|ssh|gpg|apikey|api_key|passkey|webauthn/i,
  /^\/api\/v\d/i,
];
// Gitea collapses repeated slashes and the router sees decoded paths, so check the same
// canonical form: percent-decoded until stable (catches %25 double encoding), "//" collapsed,
// lower case. Undecodable or still-encoded paths are denied.
function decodeAll(s) {
  for (let i = 0; i < 4; i++) {
    const d = decodeURIComponent(s);
    if (d === s) return s;
    s = d;
  }
  throw new Error('too deeply encoded');
}
function canonical(u) {
  const p = new URL(u);
  try {
    return (decodeAll(p.pathname).replace(/[\\/]+/g, '/') + decodeAll(p.search)).toLowerCase();
  } catch (e) {
    return null;
  }
}
const denied = u => {
  const c = canonical(u);
  return c === null || DENY.some(re => re.test(c));
};

function extraUrls() {
  return (process.env.SHOT_URLS || '').split(/[\s,]+/).filter(Boolean).filter(u => {
    let p;
    try { p = new URL(u); } catch (e) { console.log(`SKIP invalid url (${u.length} chars)`); return false; }
    if (p.protocol !== 'https:' || !(p.hostname === 'quantrinity.in' || p.hostname.endsWith('.quantrinity.in'))) {
      console.log(`SKIP ${p.hostname}: only https://*.quantrinity.in is allowed`);
      return false;
    }
    if (p.port || p.username || p.password) {
      console.log(`SKIP ${p.hostname}: ports and user:password@ are not allowed`);
      return false;
    }
    return true;
  });
}

const slug = u => {
  const p = new URL(u);
  return (p.hostname.split('.')[0] + p.pathname).replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').slice(0, 60) || 'root';
};

const results = [];
let errors = 0;

async function shoot(ctxs, name, url, auth) {
  if (denied(url)) { console.log(`SKIP ${name}: token/key page is never captured`); return; }
  for (const [vp, ctx] of Object.entries(ctxs)) {
    const page = await ctx.newPage();
    try {
      const resp = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
      await page.waitForLoadState('networkidle', { timeout: 10000 }).catch(() => null);
      // A redirect can land on a denied page (e.g. a settings default tab). Do not capture it.
      if (denied(page.url())) { console.log(`SKIP ${name} ${vp}: redirected to a denied page`); continue; }
      if (auth && pathOf(page) === '/user/login') throw new Error('session lost (landed on /user/login)');
      const rep = await page.evaluate(overflowReport);
      const file = `${vp}-${name}.png`;
      await page.screenshot({ path: nodePath.join(OUT, file), fullPage: true });
      const status = resp ? resp.status() : 0;
      const r = { name, vp, url: new URL(page.url()).origin + new URL(page.url()).pathname, status, file,
        overflow: rep.sw > rep.vw, sw: rep.sw, vw: rep.vw, offenders: rep.offenders, gitea: rep.gitea };
      results.push(r);
      console.log(`${r.overflow ? 'OVERFLOW' : 'ok      '} ${vp} ${name} status=${status} sw=${rep.sw} vw=${rep.vw} gitea=${rep.gitea} ${rep.offenders.join(' | ')}`);
      if (status >= 400) { errors++; console.log(`FAIL ${vp} ${name}: HTTP ${status}`); }
      if (IN_CI && r.overflow && vp === 'm375') console.log(`::warning title=overflow at 375px::${name} scrollWidth=${rep.sw} ${rep.offenders.slice(0, 3).join(' | ')}`);
      if (IN_CI && rep.gitea) console.log(`::warning title=Gitea text::${name} (${vp}) shows "Gitea" ${rep.gitea}x`);
    } catch (e) {
      errors++;
      console.log(`FAIL ${vp} ${name}: ${String(e.message).split('\n')[0]}`);
    } finally {
      await page.close();
    }
  }
}

async function contexts(browser, storageState) {
  const out = {};
  for (const [vp, opts] of Object.entries(VIEWPORTS)) out[vp] = await browser.newContext({ ...opts, storageState });
  return out;
}

// Private fixture repo owned by the smoke user, so a repo page always exists. Created once
// through the web form (no API token needed) and kept; never deleted by this script.
const FIXTURE = 'qg-smoke-fixture';
async function fixtureRepo(page, s) {
  const url = `${BASE}/${s.username}/${FIXTURE}`;
  let r = await page.goto(url);
  if (r && r.status() === 200) return url;
  await page.goto(BASE + '/repo/create');
  await page.fill('#repo_name', FIXTURE);
  await page.evaluate(() => {
    const f = document.querySelector('form.ui.form input[name="repo_name"]').form;
    for (const n of ['private', 'auto_init']) {
      const cb = f.querySelector(`input[name="${n}"]`);
      if (cb) cb.checked = true;
    }
    const d = f.querySelector('input[name="description"], textarea[name="description"]');
    if (d) d.value = 'Browser smoke fixture (kept, private)';
  });
  await Promise.all([
    page.waitForNavigation({ timeout: 30000 }).catch(() => null),
    page.evaluate(() => document.querySelector('form.ui.form input[name="repo_name"]').form.requestSubmit()),
  ]);
  r = await page.goto(url);
  if (r && r.status() === 200) { console.log(`INFO created fixture repo ${FIXTURE}`); return url; }
  return null;
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const s = creds();
  const browser = await chromium.launch({ headless: true });
  try {
    // 1. Logged out: QuantGit login and the public sites.
    let ctxs = await contexts(browser);
    await shoot(ctxs, 'qg-login', BASE + '/user/login', false);
    for (const u of ['https://ai.quantrinity.in', 'https://mail.quantrinity.in', 'https://quantzing.quantrinity.in']) {
      await shoot(ctxs, slug(u), u, false);
    }
    const extra = extraUrls();
    for (const u of extra.filter(u => new URL(u).origin !== BASE)) await shoot(ctxs, 'url-' + slug(u), u, false);
    for (const c of Object.values(ctxs)) await c.close();

    // 2. Logged in as the smoke user. One TOTP sign-in, then the session is shared.
    const loginCtx = await browser.newContext(VIEWPORTS.d1440);
    const page = await loginCtx.newPage();
    let signedIn = false;
    try {
      const landed = await signIn(page, s);
      signedIn = true;
      console.log(`PASS signed in (landed=${landed})`);
    } catch (e) {
      errors++;
      console.log(`FAIL sign-in: ${String(e.message).split('\n')[0]}`);
    }
    if (signedIn) {
      const repo = await fixtureRepo(page, s);
      const state = await loginCtx.storageState();
      ctxs = await contexts(browser, state);
      await shoot(ctxs, 'qg-home', BASE + '/', true);
      if (repo) await shoot(ctxs, 'qg-repo', repo, true);
      else { errors++; console.log('FAIL fixture repo missing and could not be created'); }
      await shoot(ctxs, 'qg-settings', BASE + '/user/settings', true);
      for (const u of extra.filter(u => new URL(u).origin === BASE)) await shoot(ctxs, 'url-' + slug(u), u, true);
      for (const c of Object.values(ctxs)) await c.close();
      // The fixture must stay private. The instance requires sign-in for every page, so a
      // logged-out redirect alone proves nothing. The API refuses cookie sessions (403), so
      // read the signed-in pages instead (never screenshotted): the "private" checkbox on the
      // repo settings form, and the "Private" label in the repo header.
      // Explicitly public fails the run; unconfirmed is a warning (the fixture holds only a README).
      if (repo) {
        let form = null, label = null, at = '';
        try {
          await page.goto(`${repo}/settings`, { waitUntil: 'domcontentloaded', timeout: 30000 });
          at = pathOf(page);
          form = await page.evaluate(() => {
            const cb = document.querySelector('input[type="checkbox"][name="private"]');
            return cb ? cb.checked : null;
          });
          await page.goto(repo, { waitUntil: 'domcontentloaded', timeout: 30000 });
          label = await page.evaluate(() => [...document.querySelectorAll('.repo-header .ui.label, .repo-title .ui.label, .repo-header .label')]
            .some(el => /^\s*private\s*$/i.test(el.textContent)));
        } catch (e) { /* reported below as unconfirmed */ }
        const detail = `settings=${at} checkbox=${form} header_label=${label}`;
        // The header label is Gitea's own rendering of IsPrivate, so it wins over the checkbox.
        if (label === true) console.log(`PASS fixture repo private (${detail})`);
        else if (form === false) { errors++; console.log(`FAIL fixture repo is public (${detail}); make it private`); }
        else if (form === true) console.log(`PASS fixture repo private (${detail})`);
        else {
          console.log(`WARN fixture repo privacy not confirmed (${detail})`);
          if (IN_CI) console.log(`::warning title=fixture privacy::not confirmed (${detail})`);
        }
      }
      if (repo) {
        const anon = await browser.newContext();
        try {
          const ap = await anon.newPage();
          const r = await ap.goto(repo);
          const st = r ? r.status() : 0;
          const at = pathOf(ap);
          if (st === 404 || at === '/user/login') console.log(`PASS fixture repo is private (logged out: HTTP ${st} at ${at})`);
          else { errors++; console.log(`FAIL fixture repo is visible logged out (HTTP ${st} at ${at}); make it private`); }
        } finally {
          await anon.close();
        }
      }
    }
    await loginCtx.close();
  } finally {
    await browser.close();
  }

  fs.writeFileSync(nodePath.join(OUT, 'report.json'), JSON.stringify(results, null, 2));
  if (process.env.GITHUB_STEP_SUMMARY) {
    const rows = results.map(r => `| ${r.name} | ${r.vp} | ${r.status} | ${r.overflow ? `**${r.sw}px > ${r.vw}px**` : 'no'} | ${r.gitea || ''} | ${r.offenders.slice(0, 2).join('<br>').replace(/\|/g, '/')} |`);
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY,
      ['### Browser smoke screenshots', '', '| page | viewport | HTTP | horizontal overflow | "Gitea" | offenders |', '|---|---|---|---|---|---|', ...rows, ''].join('\n'));
  }
  console.log(`${errors ? 'SOME FAILED' : 'ALL PASS'} shots=${results.length} errors=${errors}`);
  process.exitCode = errors ? 1 : 0;
})().catch(e => { console.log('ERROR ' + String(e.message).split('\n')[0]); process.exitCode = 2; });
