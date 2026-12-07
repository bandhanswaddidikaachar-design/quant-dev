# Off-VM backup plan (not set up)

Status: plan only. No bucket, policy or credential exists yet. Creating them is an ASK to main.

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
   is encrypted with `openssl enc -aes-256-cbc -pbkdf2 -iter 200000` (OpenSSL, Apache-2.0,
   already on the VM) using a 32-byte random key file in `/etc/quantgit/offsite.key`
   (root:root 600). A copy of the key goes to `C:\antigravity\quant-os\.secrets\` so the backup
   can be restored if the VM is gone. Upload `sha256` of the plaintext alongside.
6. Job: `quantgit-offsite.service` + timer, run after the daily dump (22:00 UTC), as root:
   encrypt the newest dump to a temp file, `curl --fail -T` it to
   `<PAR>quantgit-<ts>.zip.enc`, then report the result to the health log.
   On failure the timer retries next day; the health check warns when the newest off-VM
   object is older than 48 h (checked through a second, read-only `ObjectRead` PAR on a
   `latest.txt` marker the job writes).
7. Restore drill (monthly, from the workstation): download the newest object with the OCI
   console or CLI, `openssl enc -d`, check the sha256, unzip, and confirm `gitea-db.sql` and
   the repos are present.

## Why this design

- PAR plus `curl` adds no software to a 1 GB VM and gives a write-only credential. An instance
  principal with the OCI CLI would need Python packages on the VM and a dynamic group policy
  with wider rights.
- OpenSSL is already installed and permissively licensed. `age` (BSD-3) is nicer but is an
  extra package.
- The retention rule protects against deletion by an attacker holding root on the VM.

## ASK to main

Approve creating, in the VM's compartment: bucket `quantgit-backups` (Standard, private),
the 30-day lifecycle rule, the 7-day retention rule, one `AnyObjectWrite` PAR and one
`ObjectRead` PAR on `latest.txt`. Expected use: about 4 MB now, under 20 GB at 500 MB of repos.
Cost: 0 within Always Free.
