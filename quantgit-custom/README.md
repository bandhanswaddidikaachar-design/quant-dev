# quantgit-custom

Customizations and ops scripts for QuantGit (https://git.quantrinity.in), a Gitea 28.4.0
instance on a 1 GB OCI VM behind Caddy and Cloudflare. Gitea is MIT licensed (see `NOTICES.txt`).

## Layout

| Path | Purpose |
| --- | --- |
| `custom/` | Copied to `/var/lib/gitea/custom/`: templates, CSS, logos |
| `conf/app.ini.fragment` | Non-secret keys merged into `/etc/gitea/app.ini` |
| `ops/apply.sh` | Runs on the VM: back up, install, restart, verify, roll back on failure |
| `ops/ini_merge.py` | Order-preserving ini merge; prints key names only, never values; injects secrets from root-only files (`--secret`) |
| `ops/quantgit-backup.sh` + timer | Daily `gitea dump` at 21:30 UTC, keeps 7 in `/var/backups/quantgit-dumps` |
| `ops/quantgit-health.sh` + timer | Checks `/api/healthz` every 5 min, restarts gitea after 3 failures |
| `deploy.ps1` | Packages the bundle, copies it to the VM and runs `apply.sh` |
| `smoke/` | End-to-end sign-in, 2FA, passkey and token/git tests |
| `tools/render_icons.py` | Renders the PNG logo and favicons (Pillow) |

## Deploy

```powershell
.\deploy.ps1 -Check   # show the app.ini and Caddyfile diff only
.\deploy.ps1          # apply
```

`deploy.ps1` uploads into a fresh private `mktemp -d` directory on the VM and removes it afterwards.
`apply.sh` saves `app.ini`, the `/etc/gitea` mode, the Caddyfile and the old `custom/` to
`/var/backups/quantgit/<timestamp>/` (keeps 10), swaps in the new files, sets `app.ini` to
root:git 640 and `/etc/gitea` to 750, installs `conf/Caddyfile` when it differs (validated first),
restarts gitea, then requires: healthz 200, login page 200, `quantgit.css` 200, the `qg-auth` and
`signin-passkey` markers on the login page, and healthz 200 through Caddy.
Any failed check, or any failing command after the backup exists (ERR trap), restores the backup,
reloads Caddy if its file changed, and restarts gitea.

When `quantgit.css` changes, bump `?v=` in `custom/templates/custom/header.tmpl`
so Cloudflare and browsers fetch the new file.

### SMTP password

Gitea 28.4.0 has no file option for `[mailer] PASSWD`, so the value has to be in `app.ini`
(root:git 640). It is never in git or the bundle: `apply.sh` reads it on every deploy from
`/etc/quantgit/smtp-pass` (root:root 600, one line) and `ini_merge.py --secret` writes it
backtick-quoted. With `[mailer] ENABLED = true` in the fragment, `apply.sh` refuses to run if the
file is missing or not root-owned 600. To set or rotate it, pipe the value over ssh stdin
(never argv), then deploy:

```powershell
$v = (Get-Content C:\antigravity\quant-os\.secrets\quantgit-smtp.txt | Where-Object { $_ -match '^pass=' }) -replace '^pass=',''
$v | & ssh.exe -i $env:USERPROFILE\.ssh\quantgit_oci_ed25519 ubuntu@130.210.46.18 'sudo install -o root -g root -m 600 /dev/stdin /etc/quantgit/smtp-pass'
Remove-Variable v; .\deploy.ps1
```

Manual rollback:

```bash
ts=<timestamp>; sudo install -o root -g git -m 640 /var/backups/quantgit/$ts/app.ini /etc/gitea/app.ini
sudo rm -rf /var/lib/gitea/custom && sudo tar -xzf /var/backups/quantgit/$ts/custom.tgz -C /var/lib/gitea
sudo install -m 644 /var/backups/quantgit/$ts/Caddyfile /etc/caddy/Caddyfile && sudo systemctl reload caddy
sudo systemctl restart gitea
```

`app.ini` is read-only for gitea (640). Admin UI actions that write `app.ini` will fail; change
`conf/app.ini.fragment` and deploy instead.

## Accounts and sign-in

- Local self-signup is closed. New users get an account on their first "Continue with QuantID"
  (Quant ID OIDC), see the runbook below. Admins can still create accounts in Site Administration >
  User Accounts, or:
  `sudo -u git /usr/local/bin/gitea --config /etc/gitea/app.ini --work-path /var/lib/gitea admin user create --username NAME --email EMAIL --random-password --must-change-password`
- Anonymous visitors see only the sign-in page (`REQUIRE_SIGNIN_VIEW`).
- Supported: password (12+ chars, lowercase and digit), TOTP 2FA, passkeys, scoped access tokens.
- Users with a passkey or 2FA cannot use password basic auth for git or the API. They use an
  access token from Settings > Applications. Creating a repo through the API needs `write:user`.
- Password reset by email: Sign in > Forgot password sends a reset link from
  `QuantGit <no-reply@quantmail.in>` through QuantMail (`mail.quantmail.in:587`, STARTTLS).
  The link goes to the user's primary email. Admin reset still works:
  `... admin user change-password --username NAME --password '...' --must-change-password`
- 2FA is not enforced site-wide, so automation accounts keep working.

## Sign in with QuantID (QuantID OIDC)

Every QuantID user gets a QuantGit account automatically on the first "Continue with
QuantID"; org and repo access is still invite-based through organization membership.
QuantGit is a confidential OIDC client (`client_secret_basic`) exempt from PKCE, because
Gitea's goth OpenID Connect provider does not send PKCE.

### 1. Register the client in Quant ID

Quant ID (the `quant-mail` repo) must have this client live before QuantGit is deployed:

```json
{
  "client_id": "quantgit",
  "client_name": "QuantGit",
  "secretEnv": "QUANTID_CLIENT_QUANTGIT_SECRET",
  "redirect_uris": ["https://git.quantrinity.in/user/oauth2/QuantID/callback"],
  "token_endpoint_auth_method": "client_secret_basic",
  "grant_types": ["authorization_code", "refresh_token"],
  "pkceExempt": true
}
```

The callback path is `QuantID` (the auth source name): the button reads
"Continue with QuantID". The issuer defaults to `https://id.quantmail.in/oidc`
(`QUANTID_ISSUER` overrides it).

### 2. Create the shared secret

Generate one value and install it on both hosts; never paste it into git, shell history or
chat. On the QuantGit VM it is `/etc/quantgit/quantid-client-secret` (root:root 600); on the
Quant ID host it is the `QUANTID_CLIENT_QUANTGIT_SECRET` value.

```sh
openssl rand -base64 48 | sudo install -o root -g root -m 600 /dev/stdin /etc/quantgit/quantid-client-secret
sudo sha256sum /etc/quantgit/quantid-client-secret   # compare the digest only
```

### 3. Apply, in this order

1. Deploy the Quant ID client change (separate PR) with the secret above.
2. Deploy QuantGit so the `[service]`/`[oauth2_client]` fragment is live:
   `.\deploy.ps1 -Check`, then `.\deploy.ps1`. This restarts gitea; registration is now
   external-only and auto-registration is armed.
3. Run the auth source script (installed by `apply.sh` as
   `/usr/local/sbin/quantid-auth-source.sh`). It is a dry-run by default and reads the
   root-only secret; `--apply` writes the source. The secret is briefly visible in the
   process list while `gitea admin auth` runs.

   ```sh
   sudo /usr/local/sbin/quantid-auth-source.sh
   sudo /usr/local/sbin/quantid-auth-source.sh --apply
   ```

4. Restart gitea once: `sudo systemctl restart gitea`. Providers are registered in goth at
   startup, so a CLI-added source is not usable until the server restarts.
5. Check that `gitea admin auth list` shows `QuantID` and the sign-in page has the button.

For the Wave 47 rebrand of an existing QuantMail auth source (id=1), use the in-place
migration script instead of re-creating the source:

```sh
sudo QUANTID_QUANTGIT_SECRET="$(cat /etc/quantgit/quantid-client-secret)" /usr/local/sbin/upgrade-quantgit-oidc.sh
sudo systemctl restart gitea
```

It backs up `/var/lib/gitea/data/gitea.db` under `/var/backups/quantgit/wave47/<timestamp>/`,
sets `name=QuantID`, scopes/claims/IconURL/AdminGroup and rotates ClientSecret in one
transaction, and is idempotent (`DRY_RUN=1` only validates and prints planned key names).

`quantgit.css` changed, so bump `?v=` in `custom/templates/custom/header.tmpl` before
deploying, or browsers and Cloudflare may serve the old CSS.

### Rollback

- Remove the source:
  `sudo -u git /usr/local/bin/gitea --config /etc/gitea/app.ini --work-path /var/lib/gitea admin auth list`
  to get its id, then `admin auth delete --id ID`, and restart gitea.
- Or set `ENABLE_AUTO_REGISTRATION = false` in `conf/app.ini.fragment` and redeploy. New
  QuantID users then land on the link page instead of being created automatically;
  existing linked users keep signing in.
- Auto-registered users have no local password. If you also remove the source, reset one with
  `admin user change-password --username NAME --password '...' --must-change-password`.

### Existing users

Account linking is `login`, not `auto`: `auto` treats a username match alone as the same
person (routers/web/auth/auth.go:450) and would let a QuantID handle take over an existing
QuantGit account of the same name. The first QuantID sign-in for an existing user shows the
sign-in form; they enter their QuantGit password once and the accounts are linked. After
that, QuantID signs them in.

## Smoke tests

Run from a workstation. They read `C:\antigravity\quant-os\.secrets\quantgit-smoketest.txt`
(`username`, `password`, `totp_secret`) and never print secrets.

```powershell
python smoke\qg_totp_test.py     # password sign-in, TOTP enrollment (first run) and TOTP sign-in
node smoke\qg_passkey_test.js    # passkey register + passwordless sign-in (virtual authenticator, headless Chrome)
python smoke\qg_pat_test.py      # scoped token, private repo, HTTPS push/clone, cleanup
```

`qg_passkey_test.js` loads playwright-core from the KiloDesktop tools folder; edit the path if needed.

## Backups

- `quantgit-backup.timer` runs `gitea dump` (database, repos, custom, data) daily.
- Check: `systemctl list-timers 'quantgit-*'` and `sudo ls -l /var/backups/quantgit-dumps`.
- Restore: stop gitea, unzip the dump, restore `gitea-db.sql` into sqlite and the repos dir,
  then start gitea (see https://docs.gitea.com/administration/backup-and-restore).

## Upgrading the QuantGit binary

Since 2026-12-07 the VM runs the QuantGit fork binary (`quantrinitylab/quantgit`, release
`quantgit-v28.4.0-2`, sha256 `fc65a45b...d309`), built by its `release.yml` and installed with
its `ops/deploy-binary.sh --file ... --sha256 ...`. The locale strings, `home.tmpl` and
`head_navbar.tmpl` changes now live in the fork, so those overrides were removed from `custom/`.

These files under `custom/` are still full copies of Gitea 28.4.0 files. Gitea uses them in
place of its built-in files, so a newer binary would still serve the old ones:

- `templates/user/auth/*.tmpl` (QuantGit brand block on sign-in, reset and 2FA pages).

`apply.sh` stops when `/usr/local/bin/gitea --version` is not `GITEA_EXPECTED`. That check only
runs during a deploy. To upgrade:

1. Rebase the fork onto the new upstream tag and cut a new release there.
2. Extract the new upstream auth templates to a temp dir:
   `/path/to/new/gitea embedded extract --destination /tmp/up 'templates/user/auth/**'`
   and reapply the brand block to each `custom/templates/user/auth/*.tmpl` (or port it into the
   fork and delete these copies).
3. Set `GITEA_EXPECTED` in `ops/apply.sh`, swap the binary with the fork's `deploy-binary.sh`,
   then run `.\deploy.ps1 -Check` and `.\deploy.ps1`.

## Known gaps

- Off-VM copies: encrypted daily upload to OCI Object Storage, see `ops/OFFSITE_BACKUP_PLAN.md`
  (no human alerting yet).
- No brute-force lockout: Cloudflare hides client IPs from Gitea, so fail2ban would ban edge IPs.
  A Cloudflare rate-limit rule on `/user/login` is the intended fix.
- `PASSWORD_CHECK_PWN` is off on purpose: it calls an external API, and `OFFLINE_MODE` is on.
- The Swagger API explorer is off (`[api] ENABLE_SWAGGER = false`); the API itself works with tokens.
- HSTS is set by Caddy for git.quantrinity.in only (one year, no includeSubDomains, no preload).
- No Gitea Actions runner: 1 GB RAM is not enough.
- SSH git access is off (`DISABLE_SSH`); HTTPS with tokens only.
