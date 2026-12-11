[CmdletBinding()]
param()

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Assert-Contract {
  param(
    [Parameter(Mandatory = $true)][bool]$Condition,
    [Parameter(Mandatory = $true)][string]$Code
  )

  if (-not $Condition) {
    throw "UPDATE_PRODUCTION_CONTRACT_FAILED:$Code"
  }
}

$scriptDirectory = Split-Path -Parent $MyInvocation.MyCommand.Path
$repositoryRoot = (Resolve-Path -LiteralPath (Join-Path $scriptDirectory '..')).Path
$updateScript = Join-Path $repositoryRoot 'scripts\update-production.ps1'
$cmdWrapper = Join-Path $repositoryRoot 'scripts\update-production.cmd'

Assert-Contract (Test-Path -LiteralPath $updateScript -PathType Leaf) 'SCRIPT_MISSING'
Assert-Contract (Test-Path -LiteralPath $cmdWrapper -PathType Leaf) 'CMD_MISSING'

$tokens = $null
$parseErrors = $null
[void][System.Management.Automation.Language.Parser]::ParseFile(
  $updateScript,
  [ref]$tokens,
  [ref]$parseErrors
)
Assert-Contract ($parseErrors.Count -eq 0) 'POWERSHELL_PARSE'

$source = Get-Content -LiteralPath $updateScript -Raw -Encoding UTF8
$cmdSource = Get-Content -LiteralPath $cmdWrapper -Raw -Encoding ASCII

foreach ($requiredText in @(
    "'--env-file', `$envFile",
    'compose.local.yml',
    'compose.public.yml',
    'compose.cloudflare-tunnel.yml',
    "'--profile', 'public-tunnel'",
    'BUSINESS_NOT_PAUSED',
    'DIRTY_WORKTREE',
    'GIT_NOT_SYNCHRONIZED_WITH_UPSTREAM',
    'verify-windows-secret-file-acl.ps1',
    'scripts/backup-postgres.sh',
    'scripts/backup-storage.sh',
    'REDIS_QUEUE_',
    "'build', 'api', 'web', 'worker-python'",
    "'stop', 'cloudflared', 'nginx', 'web', 'api'",
    "'up', '-d', '--no-build', '--wait'",
    "'prisma', 'migrate', 'status'",
    'scripts/healthcheck.sh',
    '$env:API_HEALTH_URL = "$lanHealthOrigin/api/health"',
    '$env:WEB_URL = "$lanHealthOrigin/"',
    'LAN_BROWSER_ORIGIN_INVALID',
    'tunnel-origin-probe',
    'Assert-NoRuntimeHostPort',
    'PRODUCTION_UPDATE:PASS'
  )) {
  Assert-Contract ($source.Contains($requiredText)) ("MISSING_{0}" -f ([Math]::Abs($requiredText.GetHashCode())))
}

foreach ($forbiddenPattern in @(
    '(?i)down\s+-v',
    '(?i)docker\s+system\s+prune',
    "(?i)'-lc'",
    '(?i)Remove-Item[^\r\n]*(postgres|storage|\.env|\.secrets)',
    '(?i)Get-Content[^\r\n]*\.env[^\r\n]*(Write-Host|Write-Output|Out-File)'
  )) {
  Assert-Contract (-not [regex]::IsMatch($source, $forbiddenPattern)) 'FORBIDDEN_OPERATION'
}

$buildIndex = $source.IndexOf("'build', 'api', 'web', 'worker-python'", [System.StringComparison]::Ordinal)
$stopIndex = $source.IndexOf("'stop', 'cloudflared', 'nginx', 'web', 'api'", [System.StringComparison]::Ordinal)
$upIndex = $source.IndexOf("'up', '-d', '--no-build', '--wait'", [System.StringComparison]::Ordinal)
Assert-Contract ($buildIndex -ge 0 -and $buildIndex -lt $stopIndex) 'BUILD_MUST_PRECEDE_STOP'
Assert-Contract ($stopIndex -ge 0 -and $stopIndex -lt $upIndex) 'STOP_MUST_PRECEDE_UP'

Assert-Contract ($cmdSource.Contains('update-production.ps1')) 'CMD_TARGET'
Assert-Contract ($cmdSource.Contains('%*')) 'CMD_ARGUMENT_FORWARDING'

# Behavioural check of the native-command helper under the same strict
# settings as the update script. On Windows PowerShell 5.1 a redirected
# native stderr line used to abort the update even when the command exited 0.
$scriptAst = [System.Management.Automation.Language.Parser]::ParseFile($updateScript, [ref]$null, [ref]$null)
$helperAsts = @($scriptAst.FindAll({
      param($node)
      $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and
      @('Stop-ProductionUpdate', 'Invoke-NativeChecked') -contains $node.Name
    }, $true))
Assert-Contract ($helperAsts.Count -eq 2) 'HELPER_FUNCTIONS_MISSING'
foreach ($helperAst in $helperAsts) {
  . ([scriptblock]::Create($helperAst.Extent.Text))
}

$stderrLine = 'contract-informational-stderr-line'
$capturedStderr = @(Invoke-NativeChecked `
    -FilePath 'cmd.exe' `
    -Arguments @('/d', '/c', "echo $stderrLine 1>&2") `
    -FailureCode 'CONTRACT_STDERR_CAPTURE' `
    -Capture)
Assert-Contract (($capturedStderr | Out-String).Contains($stderrLine)) 'STDERR_CAPTURE_TEXT'
Assert-Contract (@($capturedStderr | Where-Object { $_ -isnot [string] }).Count -eq 0) 'STDERR_CAPTURE_NOT_TEXT'
Assert-Contract ($ErrorActionPreference -eq 'Stop') 'ERROR_PREFERENCE_NOT_RESTORED'

Invoke-NativeChecked `
  -FilePath 'cmd.exe' `
  -Arguments @('/d', '/c', "echo $stderrLine 1>&2") `
  -FailureCode 'CONTRACT_STDERR_STREAM' 2>&1 | Out-Null

$nonZeroMessage = ''
try {
  Invoke-NativeChecked -FilePath 'cmd.exe' -Arguments @('/d', '/c', 'exit 3') -FailureCode 'CONTRACT_EXIT' -Capture | Out-Null
}
catch {
  $nonZeroMessage = $_.Exception.Message
}
Assert-Contract ($nonZeroMessage -eq 'PRODUCTION_UPDATE_FAILED:CONTRACT_EXIT') 'NONZERO_EXIT_NOT_FAILED'

$previousPreference = $ErrorActionPreference
try {
  $ErrorActionPreference = 'Continue'
  $failureOutput = @(& powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File $updateScript 2>&1 | ForEach-Object { $_.ToString() })
  $pauseGateExitCode = $LASTEXITCODE
}
finally {
  $ErrorActionPreference = $previousPreference
}
Assert-Contract ($pauseGateExitCode -ne 0) 'PAUSE_GATE_EXIT'
Assert-Contract (($failureOutput | Out-String).Contains('PRODUCTION_UPDATE_FAILED:BUSINESS_NOT_PAUSED')) 'PAUSE_GATE_CODE'

Write-Output 'Update production contract: PASS'
