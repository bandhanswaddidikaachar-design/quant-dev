// Shared helpers for the QuantGit browser smoke scripts. Never prints secrets.
// Credentials come from env (CI: QG_SMOKE_USERNAME / QG_SMOKE_PASSWORD / QG_SMOKE_TOTP_SECRET),
// falling back to the local .secrets file (username= / password= / totp_secret=).
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const nodePath = require('path');

const BASE = 'https://git.quantrinity.in';
const SECRETS = 'C:\\antigravity\\quant-os\\.secrets\\quantgit-smoketest.txt';
const IN_CI = process.env.GITHUB_ACTIONS === 'true';

function mask(v) {
  if (IN_CI && v) console.log(`::add-mask::${v}`);
}

function creds() {
  let s;
  if (process.env.QG_SMOKE_USERNAME) {
    s = {
      username: process.env.QG_SMOKE_USERNAME.trim(),
      password: (process.env.QG_SMOKE_PASSWORD || '').trim(),
      totp_secret: (process.env.QG_SMOKE_TOTP_SECRET || '').trim(),
    };
  } else {
    const raw = fs.readFileSync(SECRETS, 'ascii');
    s = Object.fromEntries(raw.split(/\r?\n/).filter(l => l.includes('=')).map(l => {
      const i = l.indexOf('=');
      return [l.slice(0, i).trim(), l.slice(i + 1).trim()];
    }));
  }
  if (!s.username || !s.password) throw new Error('missing smoke credentials');
  Object.values(s).forEach(mask);
  return s;
}

function b32(str) {
  const a = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const c of str.toUpperCase().replace(/=+$/, '')) bits += a.indexOf(c).toString(2).padStart(5, '0');
  const out = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) out.push(parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(out);
}

function totpAt(secret, counter) {
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(counter));
  const h = crypto.createHmac('sha1', b32(secret)).update(buf).digest();
  const o = h[h.length - 1] & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1000000).padStart(6, '0');
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

// Gitea refuses a TOTP code that was already used, and every script in a run signs in
// with TOTP. The last used 30 s window is kept in a state file shared by the JS and
// Python scripts, so each sign-in waits for a window nobody has used yet.
const STATE = process.env.QG_TOTP_STATE || nodePath.join(process.env.RUNNER_TEMP || os.tmpdir(), 'qg_totp_last_window');
async function freshTotp(secret) {
  let last = -1;
  try { last = parseInt(fs.readFileSync(STATE, 'ascii'), 10); } catch (e) { /* first use */ }
  let now = Math.floor(Date.now() / 30000);
  // Also skip a window with under 3 s left so the code does not expire in flight.
  while (now <= last || 30000 - (Date.now() % 30000) < 3000) {
    await sleep(30000 - (Date.now() % 30000) + 500);
    now = Math.floor(Date.now() / 30000);
  }
  fs.writeFileSync(STATE, String(now));
  const code = totpAt(secret, now);
  mask(code);
  return code;
}

const pathOf = page => new URL(page.url()).pathname;

// Password + TOTP sign-in. Returns the landing path; throws when sign-in fails.
async function signIn(page, s) {
  await page.goto(BASE + '/user/login');
  await page.fill('#user_name', s.username);
  await page.fill('#password', s.password);
  await Promise.all([page.waitForNavigation(), page.click('form[action$="/user/login"] button[type=submit]')]);
  // Users with a registered passkey land on /user/webauthn first; TOTP stays available.
  if (pathOf(page) === '/user/webauthn') await page.goto(BASE + '/user/two_factor');
  if (pathOf(page) === '/user/two_factor') {
    if (!s.totp_secret) throw new Error('2FA prompt shown but no TOTP secret configured');
    await page.fill('#passcode', await freshTotp(s.totp_secret));
    await page.waitForTimeout(1500);
    if (pathOf(page) === '/user/two_factor') {
      await page.click('form[action$="/user/two_factor"] button[type=submit]').catch(() => null);
    }
    await page.waitForURL(u => !['/user/two_factor', '/user/login'].includes(u.pathname), { timeout: 20000 }).catch(() => null);
  }
  const landed = pathOf(page);
  if (['/user/two_factor', '/user/login', '/user/webauthn'].includes(landed)) {
    const flash = ((await page.locator('.ui.negative.message').first().textContent({ timeout: 1000 }).catch(() => '')) || '').trim();
    throw new Error(`sign-in failed at ${landed}${flash ? ' flash=' + flash : ''}`);
  }
  return landed;
}

// Runs in the page: outermost visible elements that stick out past the viewport and are
// not inside a horizontally scrolling or clipping ancestor.
function overflowReport() {
  const vw = document.documentElement.clientWidth;
  const hits = [];
  for (const el of document.querySelectorAll('body *')) {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0 || r.right <= vw + 1) continue;
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || cs.position === 'fixed') continue;
    let p = el.parentElement, clipped = false;
    while (p && p !== document.body) {
      if (/(auto|scroll|hidden|clip)/.test(getComputedStyle(p).overflowX)) { clipped = true; break; }
      p = p.parentElement;
    }
    if (!clipped) hits.push(el);
  }
  const outer = hits.filter(el => !hits.includes(el.parentElement));
  const name = el => el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') +
    (typeof el.className === 'string' && el.className.trim() ? '.' + el.className.trim().split(/\s+/).slice(0, 4).join('.') : '');
  const text = document.body ? document.body.innerText : '';
  return {
    vw, sw: document.documentElement.scrollWidth,
    offenders: outer.slice(0, 6).map(el => `${name(el)} r=${Math.round(el.getBoundingClientRect().right)}`),
    gitea: (text.match(/gitea/gi) || []).length + (/gitea/i.test(document.title) ? 1 : 0),
    title: document.title,
  };
}

module.exports = { BASE, IN_CI, mask, creds, freshTotp, signIn, pathOf, overflowReport, sleep };
