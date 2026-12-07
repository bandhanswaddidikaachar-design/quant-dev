// QuantGit passkey smoke test for qg-smoketest. Never prints secrets.
// Flow: password + TOTP sign-in -> register passkey on a CDP virtual authenticator
//       -> clear cookies -> "Sign in with a passkey" -> signed in without a password.
// Credentials: env QG_SMOKE_* in CI, else the local .secrets file (see qg_common.js).
// Server-side cleanup of the registered passkey: qg_passkey_cleanup.py delete.
let chromium;
try {
  ({ chromium } = require('playwright'));
} catch (e) {
  ({ chromium } = require('C:\\Users\\arpita\\AppData\\Local\\KiloDesktop\\tools\\playwright\\node_modules\\playwright-core'));
}
const { BASE, creds, signIn, pathOf } = require('./qg_common');

let failed = false;
function step(name, ok, detail) {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ': ' + detail : ''}`);
  // Set the exit code here too: an early return below skips the summary at the end.
  if (!ok) { failed = true; process.exitCode = 1; }
  return ok;
}

(async () => {
  const s = creds();
  const launch = { headless: true };
  if (!process.env.GITHUB_ACTIONS && process.platform === 'win32') {
    launch.executablePath = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
  }
  const browser = await chromium.launch(launch);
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
    try {
      const landed = await signIn(page, s);
      step('password + TOTP sign-in', true, landed);
    } catch (e) {
      step('password + TOTP sign-in', false, String(e.message).split('\n')[0]);
      return;
    }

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
    const creds1 = await cdp.send('WebAuthn.getCredentials', { authenticatorId });
    step('authenticator holds a resident credential',
      creds1.credentials.length === 1 && creds1.credentials[0].isResidentCredential,
      `count=${creds1.credentials.length}${regErr ? ' error=' + regErr : ''}`);
    await page.goto(BASE + '/user/settings/security');
    step('passkey listed in security settings', (await page.content()).includes(nick), nick);

    // 3. Sign out, then sign in with the passkey only
    await ctx.clearCookies();
    await page.goto(BASE + '/user/login');
    await page.click('a.signin-passkey');
    await page.waitForURL(u => !u.pathname.startsWith('/user/login'), { timeout: 20000 }).catch(() => null);
    const errText = (await page.locator('#webauthn-error-msg').textContent().catch(() => '')) || '';
    step('passkey sign-in leaves the login page', !pathOf(page).startsWith('/user/login'),
      `${pathOf(page)}${errText.trim() ? ' error=' + errText.trim() : ''}`);
    await page.goto(BASE + '/user/settings');
    step('signed in by passkey (settings reachable)', pathOf(page) === '/user/settings', pathOf(page));
    const html = await page.content();
    step('session belongs to the smoke user', html.includes('/user/logout') && html.includes(`/${s.username}`));
    // The authenticator dies with the browser; nothing to remove on the client side.
    await cdp.send('WebAuthn.removeVirtualAuthenticator', { authenticatorId }).catch(() => null);
  } finally {
    await browser.close();
  }
  console.log(failed ? 'SOME FAILED' : 'ALL PASS');
  process.exitCode = failed ? 1 : 0;
})().catch(e => { console.log('ERROR ' + String(e.message).split('\n')[0]); process.exitCode = 2; });
