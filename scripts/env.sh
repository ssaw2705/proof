# Put the project's local tools (tools/, ignored by Git) on PATH for the current shell (Git Bash).
# Nothing is changed system-wide. Usage, from the repository root:
#     source scripts/env.sh
# Versions and checksums: docs/research/08_sdk_and_environment.md, section 7.3.

_x402_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
_x402_tools="$_x402_root/tools"

export JAVA_HOME="$_x402_tools/jdk/jdk-21.0.12.1+1"
export TLA2TOOLS="$_x402_tools/tla/tla2tools.jar"
export GOTOOLCHAIN=local   # never download another Go toolchain on its own

# node 24.22.1 (npm 11.19.1, pnpm 11.1.1 via corepack), go 1.24.13, foundry 1.5.1, java 21
export PATH="$_x402_tools/node/node-v24.22.1-win-x64:$_x402_tools/go/1.24.13/go/bin:$_x402_tools/foundry/v1.5.1:$JAVA_HOME/bin:$PATH"

echo "node $(node --version) | $(go version) | $(forge --version | head -1) | TLA2TOOLS=$TLA2TOOLS"
unset _x402_root _x402_tools
