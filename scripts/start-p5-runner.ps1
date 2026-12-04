param(
    [Parameter(Mandatory)]
    [ValidateSet('lp', 'agent')]
    [string]$Role,
    [string]$CommitmentHash
)

$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
if ($Role -eq 'lp') {
    $signerVariable = 'OATHBOOK_LP_PRIVATE_KEY'
    $wallet = 'LP wallet ending in 04AC'
    $arguments = @('run', 'lp:sepolia', '--', 'lp-p5.local.json', '--broadcast')
} else {
    $signerVariable = 'OATHBOOK_AGENT_PRIVATE_KEY'
    $wallet = 'treasury wallet ending in 0EE9'
    $arguments = @('run', 'agent:sepolia', '--', 'agent-p5.local.json', '10', '9', '--broadcast')
    if ($CommitmentHash) { $arguments += $CommitmentHash }
}

Push-Location -LiteralPath $root
try {
    $policy = if ($Role -eq 'lp') { 'lp-p5.local.json' } else { 'agent-p5.local.json' }
    if (-not (Test-Path -LiteralPath $policy -PathType Leaf)) { throw "Missing $policy." }
    $secret = Read-Host "Paste the Sepolia private key for the $wallet" -AsSecureString
    try {
        $key = [System.Net.NetworkCredential]::new('', $secret).Password.Trim()
        if ($key -match '^[0-9a-fA-F]{64}$') { $key = "0x$key" }
        if ($key -notmatch '^0x[0-9a-fA-F]{64}$') { throw 'Expected a 32-byte private key.' }
        [Environment]::SetEnvironmentVariable($signerVariable, $key, 'Process')
        $key = $null
        & npm.cmd @arguments
        if ($LASTEXITCODE -ne 0) { throw "$Role runner exited with code $LASTEXITCODE." }
    } finally {
        [Environment]::SetEnvironmentVariable($signerVariable, $null, 'Process')
        $secret.Dispose()
    }
} finally {
    Pop-Location
}
