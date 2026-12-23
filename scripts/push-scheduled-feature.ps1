param(
  [Parameter(Mandatory = $true)]
  [ValidatePattern('^[0-9a-f]{40}$')]
  [string]$CommitSha,

  [Parameter(Mandatory = $true)]
  [ValidatePattern('^[0-9a-f]{40}$')]
  [string]$ExpectedParent
)

$ErrorActionPreference = 'Stop'
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$logDirectory = Join-Path $env:LOCALAPPDATA 'DeTai14'
$logPath = Join-Path $logDirectory 'scheduled-push.log'
New-Item -ItemType Directory -Path $logDirectory -Force | Out-Null

function Write-Log {
  param([string]$Message)
  Add-Content -Path $logPath -Value "[$(Get-Date -Format o)] $Message" -Encoding UTF8
}

function Invoke-Git {
  param([string[]]$Arguments)
  & git -C $repoRoot @Arguments 2>&1 | ForEach-Object {
    Write-Log ([string]$_)
  }
  if ($LASTEXITCODE -ne 0) {
    throw "git $($Arguments -join ' ') failed with exit code $LASTEXITCODE."
  }
}

try {
  Write-Log "Starting scheduled push for $CommitSha."
  Invoke-Git @('fetch', 'origin', 'main')

  $remoteHead = (& git -C $repoRoot rev-parse origin/main).Trim()
  if ($LASTEXITCODE -ne 0) {
    throw 'Could not read origin/main.'
  }
  if ($remoteHead -ne $ExpectedParent) {
    throw "Expected origin/main at $ExpectedParent, found $remoteHead."
  }

  $commitParent = (& git -C $repoRoot show -s --format=%P $CommitSha).Trim()
  if ($LASTEXITCODE -ne 0) {
    throw "Commit $CommitSha is not available locally."
  }
  if ($commitParent -ne $ExpectedParent) {
    throw "Commit $CommitSha does not directly follow $ExpectedParent."
  }

  Invoke-Git @('push', 'origin', "${CommitSha}:refs/heads/main")
  Write-Log "Successfully pushed $CommitSha."
} catch {
  Write-Log "Scheduled push failed: $($_.Exception.Message)"
  exit 1
}
