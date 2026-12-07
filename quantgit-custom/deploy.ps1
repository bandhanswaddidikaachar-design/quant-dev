<#
.SYNOPSIS
  Package quantgit-custom and apply it to the QuantGit VM.
.EXAMPLE
  .\deploy.ps1 -Check   # show the app.ini changes only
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
try {
  $bundle = Join-Path $tmp 'qg.tgz'
  & tar.exe -czf $bundle -C $root custom conf ops
  if ($LASTEXITCODE -ne 0) { throw 'tar failed' }
  $sshOpts = @('-i', $Key, '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15')
  & scp.exe @sshOpts $bundle (Join-Path $root 'ops\apply.sh') "${VmHost}:/tmp/"
  if ($LASTEXITCODE -ne 0) { throw 'scp failed' }
  $mode = if ($Check) { '--check' } else { '' }
  & ssh.exe @sshOpts $VmHost "sed -i 's/\r$//' /tmp/apply.sh; sudo bash /tmp/apply.sh /tmp/qg.tgz $mode; rc=`$?; rm -f /tmp/apply.sh /tmp/qg.tgz; exit `$rc"
  if ($LASTEXITCODE -ne 0) { throw "apply failed (exit $LASTEXITCODE)" }
}
finally {
  Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue
}
