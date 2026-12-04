param(
    [Parameter(Mandatory)]
    [ValidateSet('lp', 'agent', 'settlement')]
    [string]$Role,
    [string]$CommitmentHash,
    [switch]$LiveJudge
)

$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
if ($LiveJudge -and $Role -eq 'agent') { throw 'The live judge uses MetaMask. Start only the LP watcher here.' }
if ($Role -eq 'lp') {
    $signerVariable = 'OATHBOOK_LP_PRIVATE_KEY'
    $wallet = 'LP wallet ending in 04AC'
    $policy = if ($LiveJudge) { 'scripts/lp-live-judge-policy.json' } else { 'lp-p5.local.json' }
    $arguments = @('run', 'lp:sepolia', '--', $policy, '--broadcast')
} elseif ($Role -eq 'settlement') {
    $signerVariable = 'OATHBOOK_SETTLEMENT_PRIVATE_KEY'
    $wallet = 'funded Sepolia settlement signer'
    $policy = 'scripts/run-judge-settlement.mjs'
    $arguments = @($policy, '--broadcast')
} else {
    $signerVariable = 'OATHBOOK_AGENT_PRIVATE_KEY'
    $wallet = 'treasury wallet ending in 0EE9'
    $policy = 'agent-p5.local.json'
    $arguments = @('run', 'agent:sepolia', '--', $policy, '10', '9', '--broadcast')
    if ($CommitmentHash) { $arguments += $CommitmentHash }
}

Push-Location -LiteralPath $root
try {
    if (-not (Test-Path -LiteralPath $policy -PathType Leaf)) { throw "Missing $policy." }
    $secret = Read-Host "Paste the Sepolia private key for the $wallet" -AsSecureString
    try {
        $key = [System.Net.NetworkCredential]::new('', $secret).Password.Trim()
        if ($key -match '^[0-9a-fA-F]{64}$') { $key = "0x$key" }
        if ($key -notmatch '^0x[0-9a-fA-F]{64}$') { throw 'Expected a 32-byte private key.' }
        [Environment]::SetEnvironmentVariable($signerVariable, $key, 'Process')
        $key = $null
        if ($LiveJudge) { $env:OATHBOOK_LP_CONTINUOUS = 'true' }
        if ($Role -eq 'settlement') { & node @arguments } else { & npm.cmd @arguments }
        if ($LASTEXITCODE -ne 0) { throw "$Role runner exited with code $LASTEXITCODE." }
    } finally {
        [Environment]::SetEnvironmentVariable($signerVariable, $null, 'Process')
        if ($LiveJudge) { Remove-Item Env:OATHBOOK_LP_CONTINUOUS -ErrorAction SilentlyContinue }
        $secret.Dispose()
    }
} finally {
    Pop-Location
}
