<#
.SYNOPSIS
  Package quantgit-custom and apply it to the QuantGit VM.
.EXAMPLE
  .\deploy.ps1 -Check   # show the app.ini and Caddyfile changes only
  .\deploy.ps1          # back up, apply, restart, verify (rolls back on failure)
#>
param(
  [string]$VmHost = 'ubuntu@130.210.46.18',
  [string]$Key = "$env:USERPROFILE\.ssh\quantgit_oci_ed25519",
  [switch]$Check
)
$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$tmp = Join-Path $env:TEMP ("qg-deploy-" + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $tmp | Out-Null
$sshOpts = @('-i', $Key, '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15')
$remote = $null
try {
  $bundle = Join-Path $tmp 'qg.tgz'
  & tar.exe -czf $bundle -C $root custom conf ops
  if ($LASTEXITCODE -ne 0) { throw 'tar failed' }
  # Private (0700) per-run upload dir, so no other VM user can swap the bundle or
  # apply.sh between upload and the root run.
  # Collect all output before taking the first line: Select-Object -First 1 stops the
  # pipeline early, which kills ssh.exe and leaves $LASTEXITCODE at -1.
  $mk = @(& ssh.exe @sshOpts $VmHost 'mktemp -d /tmp/qg-deploy.XXXXXXXX')
  $mkExit = $LASTEXITCODE
  $remote = if ($mk.Count -gt 0) { "$($mk[0])".Trim() } else { '' }
  if ($mkExit -ne 0 -or $remote -notmatch '^/tmp/qg-deploy\.[A-Za-z0-9]{8}$') { throw "remote mktemp failed (exit $mkExit)" }
  & scp.exe @sshOpts $bundle (Join-Path $root 'ops\apply.sh') "${VmHost}:$remote/"
  if ($LASTEXITCODE -ne 0) { throw 'scp failed' }
  $mode = if ($Check) { '--check' } else { '' }
  & ssh.exe @sshOpts $VmHost "sed -i 's/\r$//' $remote/apply.sh; sudo bash $remote/apply.sh $remote/qg.tgz $mode"
  if ($LASTEXITCODE -ne 0) { throw "apply failed (exit $LASTEXITCODE)" }
}
finally {
  # Cleanup must not throw: under 'Stop', Windows PowerShell 5.1 turns any redirected
  # ssh stderr line into a terminating error, which would skip the local cleanup and
  # hide the original error.
  $ErrorActionPreference = 'Continue'
  if ($remote -match '^/tmp/qg-deploy\.[A-Za-z0-9]{8}$') {
    & ssh.exe @sshOpts $VmHost "rm -rf $remote" 2>$null | Out-Null
  }
  Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue
}
