# Off-VM backup

Status: set up 2026-12-07. First upload `quantgit-20261207T155435Z.zip.enc` (147,568 bytes)
verified by a restore drill. Lifecycle rule pending owner IAM approval (see "As applied").

## As applied (2026-12-07)

| Item | Setting |
| --- | --- |
| `quantgit-backups` | quant-mail compartment, Standard, NoPublicAccess, versioning off |
| Retention | `quantgit-7d`, 7 days, unlocked. Applied after the first good upload. |
| Lifecycle | NOT applied. OCI needs `Allow service objectstorage-ap-mumbai-1 to manage object-family in compartment ...`; no such policy exists and IAM changes need the owner. Until then the 48 h check plus manual pruning (`offsite_oci.py list` / `delete`) cover it; at about 150 KB a day the 20 GB free tier lasts for decades. |
| `quantgit-backups-status` | same settings, no retention; holds `latest.txt` only |
| PARs (expire 2027-12-07) | `quantgit-offsite-write` AnyObjectWrite, listing denied, on `quantgit-backups`; `quantgit-status-write` ObjectWrite and `quantgit-status-read` ObjectRead on `latest.txt`. Probed: the write PAR returns 404 for list and for reading an object. |
| VM secrets | `/etc/quantgit` root 700: `offsite.env` (PARs), `offsite.key`, `offsite.mac.key`, all root 600. Copies in `.secrets\quantgit-backup-par.txt` and `.secrets\quantgit-backup-keys.txt`. No OCI API key is on the VM. |
| Upload | `quantgit-offsite.timer` daily 22:00 UTC (+ up to 5 min), `Persistent=true`, about 26 min after the 21:34 dump. `ProtectSystem=strict`; writes only `/var/lib/quantgit-offsite` and its private `/var/tmp`. Skips a dump already uploaded and refuses one older than 30 h. |
| Check | `quantgit-offsite-check.timer` hourly: fails when `latest.txt` is unreadable or older than 48 h, or the PARs expire within 30 days. |
| HMAC | python3 `hmac` (sha256), not `openssl dgst -hmac`, which puts the key in argv. The MAC covers `<object name>\n` + ciphertext, so an old object cannot be replayed under a new name. |
| Restore drill | Laptop: `python ops\offsite_oci.py drill <name>` (download, HMAC, decrypt, zip test). VM: `sudo bash ops/quantgit-restore-drill.sh` loads the newest dump into a scratch work dir and runs `gitea admin user list` against it. 2026-12-07: both PASS (54 entries, sha256 matched the VM copy, 118 tables, 2 users, 0 repos). |

Renew the PARs before 2027-11-07 with `offsite_oci.py` (delete `.secrets\quantgit-backup-par.txt`
first), then rerun the env push.

### Open items (review 2026-12-07)

- No human alerting: offsite, check and backup failures and the PAR-expiry warning only
  reach the journal. Add an `OnFailure=` notifier once QuantMail SMTP is live, or an
  external scheduled check that reads `latest.txt` through the read PAR.
- Key escrow is one laptop file. Keep a second offline copy of
  `.secrets\quantgit-backup-keys.txt` (password manager or paper); without it every
  object is unrecoverable.
- If the `.enc` PUT succeeds and the `.hmac` PUT fails, the retry cannot overwrite the
  `.enc` inside the retention window. The object stays orphaned and the next day's dump
  heals the chain. Accepted.
- Retention covers only the newest 7 days; older objects can be overwritten through the
  AnyObjectWrite PAR. Consider 14 to 30 days.
- Pay-as-you-go tenancy: add a budget alert, since the write PAR can upload beyond the
  free tier.
- Manual DR without `offsite_oci.py`: verify the HMAC first, then
  `openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -md sha256 -pass file:<key>`.
- After deploying the hardened units, run `systemd-analyze security` on both and
  `systemctl start quantgit-offsite-check.service` to confirm they still pass.

The sections below are the original plan; "As applied" wins where they differ.

## Problem

`quantgit-backup.timer` writes a daily `gitea dump` to `/var/backups/quantgit-dumps` on the same
boot volume as the data. Losing the VM or its volume loses every backup.

## Target

OCI Object Storage, Always Free tier, same tenancy and region as the VM
(namespace `bme6fdm8n9b2`, region `ap-mumbai-1`). Always Free covers 20 GB of Object Storage
in total and 50,000 API requests a month. One upload a day uses about 30 requests a month.

## Size estimate (measured 2026-12-07)

| Item | Now |
| --- | --- |
| `/var/lib/gitea` (db, repos, LFS, custom) | 2.8 MB |
| One `gitea dump` zip | 131 KB |
| 30 daily dumps kept off-VM | about 4 MB |
| Free-tier headroom | 20 GB |

Repos are the only thing that grows. Even at 500 MB of repos, 30 dumps stay under the 20 GB
free limit (30 x 0.5 GB = 15 GB). Retention drops to 14 days if repo data passes about 600 MB.

## Design

1. Bucket `quantgit-backups`, Standard tier, private, versioning off, no public access.
2. Lifecycle rule: delete objects older than 30 days.
3. Retention rule (time-bound, 7 days, unlocked at first): objects cannot be deleted or
   overwritten for 7 days, so a compromised VM cannot wipe the newest backups.
4. Upload credential: a bucket-scoped pre-authenticated request (PAR) with access type
   `AnyObjectWrite` and a 1-year expiry. It can only PUT objects. It cannot list, read or delete.
   No OCI API key, no CLI and no extra package goes on the VM; `curl` does the upload.
   The PAR URL is a secret: stored in `/etc/quantgit/offsite.env`, root:root 600, never in git.
5. Encryption before upload: the dump contains `app.ini` secrets and the database, so each zip
   is encrypted with `openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -pass file:<key>`
   (OpenSSL, Apache-2.0, already on the VM; the key is passed by file, never in argv) using a
   32-byte random key file in `/etc/quantgit/offsite.key` (root:root 600).
   AES-CBC has no integrity check, so the job then computes
   `openssl dgst -sha256 -hmac` over the ciphertext with a second random key
   (`/etc/quantgit/offsite.mac.key`, root:root 600) and uploads it as `<name>.hmac`
   (encrypt-then-MAC). A plain sha256 next to the object is not enough: anyone who can write
   the bucket can replace both. Copies of both keys go to `C:\antigravity\quant-os\.secrets\`
   before the first upload, so the backup can be restored if the VM is gone.
6. Job: `quantgit-offsite.service` + timer, run after the daily dump (22:00 UTC), as root:
   encrypt the newest dump to a temp file, `curl --fail -T` it and its `.hmac` to
   `<PAR>quantgit-<ts>.zip.enc`, then report the result to the health log.
   On failure the timer retries next day; the health check warns when the newest off-VM
   object is older than 48 h. The `latest.txt` marker the job rewrites daily cannot live in
   `quantgit-backups`: the retention rule blocks overwriting it for 7 days. Put it in a
   second private bucket `quantgit-backups-status` with no retention rule, written and read
   through one `ObjectReadWrite` PAR on `latest.txt` only. The PAR expiry (1 year) also stops
   uploads silently, so the 48 h warning covers it; renew the PAR a month before expiry.
7. Restore drill (monthly, from the workstation, with the key copies in `.secrets`, not the
   VM's): download the newest object with the OCI console or CLI, verify the HMAC before
   decrypting, `openssl enc -d`, unzip, and restore it into a scratch Gitea (local container)
   to confirm the database and repos load, not just that `gitea-db.sql` exists.

## Why this design

- PAR plus `curl` adds no software to a 1 GB VM and gives a write-only credential. An instance
  principal with the OCI CLI would need Python packages on the VM and a dynamic group policy
  with wider rights.
- OpenSSL is already installed and permissively licensed. `age` (BSD-3) is nicer but is an
  extra package.
- The retention rule protects against deletion by an attacker holding root on the VM.

## ASK to main

Approve creating, in the VM's compartment: bucket `quantgit-backups` (Standard, private),
the 30-day lifecycle rule, the 7-day retention rule, one `AnyObjectWrite` PAR, and bucket
`quantgit-backups-status` (Standard, private, no retention) with one `ObjectReadWrite` PAR on
`latest.txt`. Expected use: about 4 MB now, under 20 GB at 500 MB of repos.
Cost: 0 within Always Free. Note: the write PAR lets a VM attacker upload junk up to the
20 GB free limit; on a pay-as-you-go tenancy add a budget alert on Object Storage.
