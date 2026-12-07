// QuantGit passkey smoke test for qg-smoketest. Never prints secrets.
// Flow: password + TOTP sign-in -> register passkey on a CDP virtual authenticator
//       -> clear cookies -> "Sign in with a passkey" -> signed in without a password.
const fs = require('fs');
const crypto = require('crypto');
const { chromium } = require('C:\\Users\\arpita\\AppData\\Local\\KiloDesktop\\tools\\playwright\\node_modules\\playwright-core');

const BASE = 'https://git.quantrinity.in';
const raw = fs.readFileSync('C:\\antigravity\\quant-os\\.secrets\\quantgit-smoketest.txt', 'ascii');
const s = Object.fromEntries(raw.split(/\r?\n/).filter(l => l.includes('=')).map(l => {
  const i = l.indexOf('=');
  return [l.slice(0, i).trim(), l.slice(i + 1).trim()];
}));

function b32(str) {
  const a = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const c of str.toUpperCase().replace(/=+$/, '')) bits += a.indexOf(c).toString(2).padStart(5, '0');
  const out = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) out.push(parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(out);
}
function totp() {
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)));
  const h = crypto.createHmac('sha1', b32(s.totp_secret)).update(buf).digest();
  const o = h[h.length - 1] & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1000000).padStart(6, '0');
}

let failed = false;
function step(name, ok, detail) {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ': ' + detail : ''}`);
  if (!ok) failed = true;
  return ok;
}
const path = (page) => new URL(page.url()).pathname;

(async () => {
  const browser = await chromium.launch({
    headless: true,
    executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  });
  try {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    const cdp = await ctx.newCDPSession(page);
    await cdp.send('WebAuthn.enable');
    const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', {
      options: {
        protocol: 'ctap2', transport: 'internal', hasResidentKey: true,
        hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true,
      },
    });

    // 1. Password + TOTP sign-in
    await page.goto(BASE + '/user/login');
    await page.fill('#user_name', s.username);
    await page.fill('#password', s.password);
    await Promise.all([page.waitForNavigation(), page.click('form[action$="/user/login"] button[type=submit]')]);
    // Users with a registered passkey land on /user/webauthn first; TOTP stays available.
    if (path(page) === '/user/webauthn') await page.goto(BASE + '/user/two_factor');
    step('password accepted, 2FA prompt shown', path(page) === '/user/two_factor', path(page));
    await page.fill('#passcode', totp());
    await page.waitForTimeout(1500);
    if (path(page) === '/user/two_factor') {
      await page.click('form[action$="/user/two_factor"] button[type=submit]').catch(() => null);
    }
    await page.waitForURL(u => !['/user/two_factor', '/user/login'].includes(u.pathname), { timeout: 20000 }).catch(() => null);
    const flash = ((await page.locator('.ui.negative.message').first().textContent().catch(() => '')) || '').trim();
    if (!step('TOTP accepted', !['/user/two_factor', '/user/login'].includes(path(page)), `${path(page)}${flash ? ' flash=' + flash : ''}`)) return;

    // 2. Register a passkey (unique nickname: Gitea rejects a name already in use)
    const nick = 'qg-virtual-passkey-' + Date.now().toString(36);
    await page.goto(BASE + '/user/settings/security');
    await page.fill('#nickname', nick);
    await Promise.all([
      page.waitForNavigation({ timeout: 20000 }).catch(() => null),
      page.click('#register-webauthn'),
    ]);
    await page.waitForTimeout(1500);
    const regErr = ((await page.locator('#webauthn-error-msg:visible, .ui.negative.message:visible').first().textContent({ timeout: 1000 }).catch(() => '')) || '').trim();
    const creds = await cdp.send('WebAuthn.getCredentials', { authenticatorId });
    step('authenticator holds a resident credential',
      creds.credentials.length === 1 && creds.credentials[0].isResidentCredential,
      `count=${creds.credentials.length}${regErr ? ' error=' + regErr : ''}`);
    await page.goto(BASE + '/user/settings/security');
    step('passkey listed in security settings', (await page.content()).includes(nick));

    // 3. Sign out, then sign in with the passkey only
    await ctx.clearCookies();
    await page.goto(BASE + '/user/login');
    await page.click('a.signin-passkey');
    await page.waitForURL(u => !u.pathname.startsWith('/user/login'), { timeout: 20000 }).catch(() => null);
    const errText = (await page.locator('#webauthn-error-msg').textContent().catch(() => '')) || '';
    step('passkey sign-in leaves the login page', !path(page).startsWith('/user/login'),
      `${path(page)}${errText.trim() ? ' error=' + errText.trim() : ''}`);
    await page.goto(BASE + '/user/settings');
    step('signed in by passkey (settings reachable)', path(page) === '/user/settings', path(page));
  } finally {
    await browser.close();
  }
  console.log(failed ? 'SOME FAILED' : 'ALL PASS');
  process.exitCode = failed ? 1 : 0;
})().catch(e => { console.log('ERROR ' + e.message.split('\n')[0]); process.exitCode = 2; });
