# Browser smoke on GitHub Actions

Browser work (screenshots, passkey and login smoke) runs on GitHub Actions, not on a laptop
(fleet-rules item 4a). The workflow is `.github/workflows/browser-smoke.yml`.

## Trigger a run

After the workflow is merged to main:

```powershell
gh workflow run browser-smoke.yml -R quantrinitylab/quant-dev -f suite=all
# optional: -f suite=shots | passkey, -f urls="https://git.quantrinity.in/explore/repos"
```

Before merge, push to the branch `agent/browser-smoke` (or the review branch
`agent/browser-smoke-review`); every push there runs `suite=all`. Drop the `push:` block
from the workflow when merging to main.
A weekly run happens on Monday at 04:17 UTC.

Dependencies are pinned by `package-lock.json` (sha512) and installed with `npm ci`.
To bump Playwright, change both files in one commit and take the hashes from
`https://registry.npmjs.org/<pkg>/<version>` (`dist.integrity`).

Watch and fetch the result:

```powershell
gh run list -R quantrinitylab/quant-dev -w browser-smoke.yml -L 3
gh run watch <run-id> -R quantrinitylab/quant-dev
gh run view <run-id> -R quantrinitylab/quant-dev --log-failed
gh run download <run-id> -R quantrinitylab/quant-dev -D C:\Users\arpita\AppData\Local\Temp\kilo\shots\<run-id>
```

## Suites

- `shots` (`qg_shots.js`): every page at 375x812 (iPhone UA, touch, 2x) and 1440x900.
  Pages: QuantGit `/user/login` logged out; QuantGit home, the private fixture repo `qg-smoketest/qg-smoke-fixture` (created on first run, kept)
  and `/user/settings` logged in; https://ai.quantrinity.in, https://mail.quantrinity.in and
  https://quantzing.quantrinity.in. `urls` adds more pages, limited to `https://*.quantrinity.in`.
  The artifact is `browser-smoke-shots-<run-id>` (PNG files plus `report.json`) and is kept for 7 days.
  The log and the job summary flag horizontal overflow and visible "Gitea" text per page.
  The script never opens token, key, security, hook, secret, admin or `/api/v1` pages, including after a
  redirect. Paths are checked after percent-decoding and collapsing `//`. Extra URLs with a port or
  `user:password@` are skipped. Fixture privacy is read with the signed-in session (not captured):
the repo header's "Private" label passes. Without the label, the run fails if the settings checkbox
`private` is unchecked, and only warns if neither signal can be read.
- `passkey` (`qg_passkey_test.js`, then `qg_passkey_cleanup.py delete` with `if: always()`):
  signs in with password and TOTP, registers a passkey on a CDP WebAuthn virtual authenticator,
  clears cookies, signs in with the passkey and checks that `/user/settings` loads.
  The cleanup deletes every `qg-virtual-passkey-*` credential and fails if one remains.
  The run passes only if both steps pass.

Both suites run as steps of one job (one browser install, about 3 to 4 min; the job cap is 20 min).
The passkey steps run even when a screenshot step fails.

## Secrets

Repo secrets: `QG_SMOKE_USERNAME`, `QG_SMOKE_PASSWORD`, `QG_SMOKE_TOTP_SECRET`.
They are set only on the three steps that sign in, not on the install or upload steps.
The scripts mask the values and every generated TOTP code with `::add-mask::`.
To rotate, pipe the value from `.secrets\quantgit-smoketest.txt` into
`gh secret set NAME -R quantrinitylab/quant-dev` on stdin; never echo it.

## Failure modes

- `FAIL sign-in ... flash=...`: wrong password or TOTP secret, or the account is locked.
- A run waits up to 30 s per sign-in: Gitea refuses a reused TOTP code, so each sign-in waits
  for an unused 30 s window (shared state file `qg_totp_last_window`).
- `FAIL could not map every passkey row; refusing to delete`: the security settings HTML changed;
  update the regex in `qg_passkey_cleanup.py`.
- `FAIL smoke passkeys remain`: delete them with `python qg_passkey_cleanup.py delete` (it signs in over HTTP, no browser).
- `FAIL fixture repo missing and could not be created`: the /repo/create form changed or repo creation is disabled for the user.

Local runs still work (the scripts fall back to the `.secrets` file), but on the laptop use CI.
