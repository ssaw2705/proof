# Put the project's local tools (tools/, ignored by Git) on PATH for the current PowerShell session.
# Nothing is changed system-wide. Usage, from the repository root:
#     . .\scripts\env.ps1
# Versions and checksums: docs/research/08_sdk_and_environment.md, section 7.3.

$root  = Split-Path -Parent $PSScriptRoot
$tools = Join-Path $root "tools"

$env:JAVA_HOME   = Join-Path $tools "jdk\jdk-21.0.12.1+1"
$env:TLA2TOOLS   = Join-Path $tools "tla\tla2tools.jar"
$env:GOTOOLCHAIN = "local"   # never download another Go toolchain on its own

$paths = @(
    (Join-Path $tools "node\node-v24.22.1-win-x64"),   # node 24.22.1, npm 11.19.1, pnpm 11.1.1 (corepack)
    (Join-Path $tools "go\1.24.13\go\bin"),            # go 1.24.13
    (Join-Path $tools "foundry\v1.5.1"),               # forge, cast, anvil, chisel 1.5.1
    (Join-Path $env:JAVA_HOME "bin")                   # java 21 for TLC
)
$env:PATH = ($paths -join ";") + ";" + $env:PATH

Write-Host ("node {0} | {1} | {2} | TLA2TOOLS={3}" -f (node --version), (go version), (forge --version | Select-Object -First 1), $env:TLA2TOOLS)
