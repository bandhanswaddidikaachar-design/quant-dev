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

- Registration is invite-only. An admin creates accounts in Site Administration > User Accounts, or:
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

## Upgrading the Gitea binary

These files under `custom/` are full copies of Gitea 28.4.0 files. Gitea uses them in place of
its built-in files, so a newer binary would still serve the old ones:

- `options/locale/locale_en-US.json`. Keys added upstream would show as raw key names.
- `templates/base/head_navbar.tmpl`, `templates/home.tmpl`, `templates/user/auth/*.tmpl`.

`apply.sh` stops when `/usr/local/bin/gitea --version` is not `GITEA_EXPECTED`. That check only
runs during a deploy. Swapping the binary by hand leaves the old overrides live, so always
follow these steps:

1. Install the new binary somewhere other than `/usr/local/bin/gitea`, and extract its
   files to a temp dir:
   `/path/to/new/gitea embedded extract --destination /tmp/up 'options/locale/locale_en-US.json' 'templates/**'`
2. Copy each upstream file into `custom/` again, then reapply the QuantGit changes:
   - In the locale file, replace Gitea with QuantGit in the same 50 values (diff against the
     old upstream copy to find them). Keep the CLI command names, the gitea.com migration
     source and the Gitea webhook type.
   - In `head_navbar.tmpl`, remove the two `docs.gitea.com` Help links.
   - Reapply the `home.tmpl` and `user/auth/` changes the same way.
3. Check the locale file: every key in the new upstream file is present, and `%s`/`%d`
   placeholders and HTML tags are unchanged in each value.
4. Set `GITEA_EXPECTED` in `ops/apply.sh`, swap the binary, then run `.\deploy.ps1 -Check`
   and `.\deploy.ps1`.

Phase 2 (QuantGit fork) moves these changes into the fork and deletes the full copies.

## Known gaps

- Backups stay on the VM. Off-VM copies are planned in `ops/OFFSITE_BACKUP_PLAN.md` (not set up).
- No brute-force lockout: Cloudflare hides client IPs from Gitea, so fail2ban would ban edge IPs.
  A Cloudflare rate-limit rule on `/user/login` is the intended fix.
- `PASSWORD_CHECK_PWN` is off on purpose: it calls an external API, and `OFFLINE_MODE` is on.
- The Swagger API explorer is off (`[api] ENABLE_SWAGGER = false`); the API itself works with tokens.
- HSTS is set by Caddy for git.quantrinity.in only (one year, no includeSubDomains, no preload).
- No Gitea Actions runner: 1 GB RAM is not enough.
- SSH git access is off (`DISABLE_SSH`); HTTPS with tokens only.
