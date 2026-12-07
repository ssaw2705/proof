<#
.SYNOPSIS
  Dựng môi trường làm việc cục bộ cho X402Guard trên Windows: công cụ trong tools/, mã x402 ghim
  trong third_party/, fixture Anvil, image Redis. Idempotent: chạy lại chỉ làm phần còn thiếu.

.DESCRIPTION
  Mọi gói tải từ nguồn phát hành chính thức và được kiểm sha256 TRƯỚC khi giải nén; mã băm ghi cứng
  dưới đây là mã đã kiểm ngày 28/10/2026 (docs/research/08_sdk_and_environment.md, mục 7.3).
  Không đổi PATH hệ thống, không ghi registry; mọi thứ nằm trong thư mục repository (tools/ và
  third_party/ bị Git bỏ qua). Dùng xong, mỗi phiên làm việc chạy:  . .\scripts\env.ps1

.PARAMETER Check
  Chỉ kiểm và báo cáo trạng thái, không tải, không ghi gì.

.PARAMETER Only
  Chỉ làm các phần được liệt kê: tools, x402, submodules, fixture, docker. Mặc định: tất cả trừ docker.

.PARAMETER WithDocker
  Kéo image Redis theo digest (cần Docker Desktop đang chạy). Chỉ cần cho cấu hình B1 trở đi.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\bootstrap.ps1
  powershell -ExecutionPolicy Bypass -File scripts\bootstrap.ps1 -Check
  powershell -ExecutionPolicy Bypass -File scripts\bootstrap.ps1 -Only tools,x402
#>
[CmdletBinding()]
param(
    [switch]$Check,
    [ValidateSet("tools", "x402", "submodules", "fixture", "docker")]
    [string[]]$Only,
    [switch]$WithDocker
)

$ErrorActionPreference = "Stop"
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$Root  = Split-Path -Parent $PSScriptRoot
$Tools = Join-Path $Root "tools"
$Dl    = Join-Path $Tools "_downloads"

# ----------------------------------------------------------------------------------------------
# Danh mục gói: phiên bản, URL phát hành, sha256 đã kiểm, cách nhận biết đã cài.
# ----------------------------------------------------------------------------------------------
$Packages = @(
    @{ Name = "Temurin JDK 21.0.12.1+1 (cho TLC)";
       Url  = "https://github.com/adoptium/temurin21-binaries/releases/download/jdk-21.0.12.1%2B1/OpenJDK21U-jdk_x64_windows_hotspot_21.0.12.1_1.zip";
       File = "jdk\OpenJDK21U-jdk_x64_windows_hotspot_21.0.12.1_1.zip";
       Sha  = "f9d6e191ab098c0d416e7d588a24420a8621cd2f4720dab2459b8b7b2d2d8b4e";
       Dest = "jdk";                                   # zip có thư mục gốc jdk-21.0.12.1+1\
       Probe = "jdk\jdk-21.0.12.1+1\bin\java.exe" },
    @{ Name = "TLA+ tools 1.7.4 (TLC 2.19)";
       Url  = "https://github.com/tlaplus/tlaplus/releases/download/v1.7.4/tla2tools.jar";
       File = "tla\tla2tools.jar";
       Sha  = "936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88";
       Dest = "tla"; Copy = "tla2tools.jar";          # không phải zip: chép nguyên file
       Probe = "tla\tla2tools.jar" },
    @{ Name = "Node.js 24.22.1 (npm 11.19.1, pnpm qua corepack)";
       Url  = "https://nodejs.org/dist/v24.22.1/node-v24.22.1-win-x64.zip";
       File = "node-v24.22.1\node-v24.22.1-win-x64.zip";
       Sha  = "d2046d28c2c3dcd211ac5145c0bf30e2047ef9dfb306693c8c6e2eccd8b95fa5";
       Dest = "node";                                  # zip có thư mục gốc node-v24.22.1-win-x64\
       Probe = "node\node-v24.22.1-win-x64\node.exe" },
    @{ Name = "Go 1.24.13";
       Url  = "https://go.dev/dl/go1.24.13.windows-amd64.zip";
       File = "go1.24.13\go1.24.13.windows-amd64.zip";
       Sha  = "40b16bc8f00540a2cb02dff4de72b73e966fdd8d65f95e33d8e4080b48a2459a";
       Dest = "go\1.24.13";                            # zip có thư mục gốc go\
       Probe = "go\1.24.13\go\bin\go.exe" },
    @{ Name = "Foundry 1.5.1 (forge, cast, anvil, chisel)";
       Url  = "https://github.com/foundry-rs/foundry/releases/download/v1.5.1/foundry_v1.5.1_win32_amd64.zip";
       File = "foundry-v1.5.1\foundry_v1.5.1_win32_amd64.zip";
       Sha  = "293fedd9ad45eb9d774008815dbda820bddd3c85cab3baf55a0be3775e86d5ae";
       Dest = "foundry\v1.5.1";                        # zip phẳng: các .exe nằm ngay trong
       Probe = "foundry\v1.5.1\anvil.exe" }
)

$X402Sha     = "e95b06661e1a2a8a9a21fce34cc28b9934834650"
$X402Url     = "https://github.com/x402-foundation/x402.git"
$Submodules  = @("contracts/evm/lib/forge-std", "contracts/evm/lib/openzeppelin-contracts", "contracts/evm/lib/permit2")
$SubmoduleShas = @{ "contracts/evm/lib/forge-std" = "1801b0541f4fda118a10798fd3486bb7051c5dd6";
                    "contracts/evm/lib/openzeppelin-contracts" = "fcbae5394ae8ad52d8e580a3477db99814b9d565";
                    "contracts/evm/lib/permit2" = "cc56ad0f3439c502c246fc5cfcc3db92bb8b7219" }
$FixtureCommit = "5d156ee3"
$FixturePath   = "testbed/fixtures/base-sepolia-47591000.json"
$RedisImage    = "redis:7.4-alpine@sha256:6ba19c50b56777f5c11c58eff8ddb69d0d5f27ba131cffb63f180ccfd43c66af"

$Status = [ordered]@{}
function Step($msg) { Write-Host ""; Write-Host "== $msg" -ForegroundColor Cyan }
function Ok($msg)   { Write-Host "   [OK]   $msg" -ForegroundColor Green }
function Todo($msg) { Write-Host "   [CẦN]  $msg" -ForegroundColor Yellow }
function Fail($msg) { Write-Host "   [LỖI]  $msg" -ForegroundColor Red }
function Want($part) { -not $Only -or ($Only -contains $part) }

function Sha256([string]$path) { (Get-FileHash -Algorithm SHA256 -Path $path).Hash.ToLower() }

function Get-Verified([hashtable]$p) {
    $zip = Join-Path $Dl $p.File
    New-Item -ItemType Directory -Force (Split-Path $zip) | Out-Null
    if (Test-Path $zip) {
        if ((Sha256 $zip) -eq $p.Sha) { Ok "đã có bản tải, sha256 khớp: $($p.File)"; return $zip }
        Write-Host "   bản tải cũ sai sha256, tải lại" -ForegroundColor Yellow
        Remove-Item -Force $zip
    }
    Write-Host "   tải $($p.Url)"
    Invoke-WebRequest -Uri $p.Url -OutFile $zip -UseBasicParsing
    $got = Sha256 $zip
    if ($got -ne $p.Sha) {
        Remove-Item -Force $zip
        throw "sha256 KHÔNG khớp cho $($p.Name): nhận $got, mong $($p.Sha). Không giải nén. Kiểm lại nguồn trước khi tiếp tục."
    }
    Ok "sha256 khớp: $($p.File)"
    return $zip
}

# ---------------------------------------------------------------- 1. tools/
if (Want "tools") {
    Step "Công cụ cục bộ trong tools\ (không đổi PATH hệ thống)"
    foreach ($p in $Packages) {
        $probe = Join-Path $Tools $p.Probe
        if (Test-Path $probe) { Ok "$($p.Name): có ($($p.Probe))"; $Status[$p.Name] = "có"; continue }
        if ($Check) { Todo "$($p.Name): chưa có"; $Status[$p.Name] = "THIẾU"; continue }
        Write-Host "   $($p.Name): cài"
        $zip  = Get-Verified $p
        $dest = Join-Path $Tools $p.Dest
        New-Item -ItemType Directory -Force $dest | Out-Null
        if ($p.Copy) { Copy-Item -Force $zip (Join-Path $dest $p.Copy) }
        else { Expand-Archive -Path $zip -DestinationPath $dest -Force }
        if (Test-Path $probe) { Ok "$($p.Name): đã cài"; $Status[$p.Name] = "đã cài" }
        else { Fail "$($p.Name): giải nén xong nhưng không thấy $($p.Probe)"; $Status[$p.Name] = "LỖI" }
    }
}

# ---------------------------------------------------------------- 2. third_party/x402
$X402 = Join-Path $Root "third_party\x402"
if (Want "x402") {
    Step "Mã x402 ghim tại $X402Sha trong third_party\x402 (chỉ để đọc và biên dịch)"
    $head = if (Test-Path (Join-Path $X402 ".git")) { (git -C $X402 rev-parse HEAD 2>$null) } else { $null }
    if ($head -eq $X402Sha) { Ok "đã có đúng commit"; $Status["x402"] = "có" }
    elseif ($Check) { Todo "chưa có hoặc sai commit (HEAD = $head)"; $Status["x402"] = "THIẾU" }
    else {
        if ($head) { Write-Host "   HEAD hiện tại $head, lấy lại đúng commit" }
        New-Item -ItemType Directory -Force $X402 | Out-Null
        if (-not (Test-Path (Join-Path $X402 ".git"))) { git -C $X402 init -q; git -C $X402 remote add origin $X402Url }
        git -C $X402 fetch --depth 1 origin $X402Sha
        if ($LASTEXITCODE -ne 0) { throw "git fetch x402 thất bại" }
        git -C $X402 checkout -q FETCH_HEAD
        if ((git -C $X402 rev-parse HEAD) -eq $X402Sha) { Ok "đã lấy $X402Sha"; $Status["x402"] = "đã lấy" } else { throw "x402 không ở đúng commit" }
    }
}

# ---------------------------------------------------------------- 3. submodule hợp đồng
if (Want "submodules") {
    Step "Submodule hợp đồng (forge-std, openzeppelin-contracts 5.5.0, permit2) để forge build"
    if (-not (Test-Path (Join-Path $X402 ".git"))) { Todo "cần có third_party\x402 trước"; $Status["submodules"] = "THIẾU" }
    else {
        $missing = @()
        foreach ($s in $Submodules) {
            $line = (git -C $X402 submodule status -- $s 2>$null)
            if ($line -and $line.TrimStart().StartsWith($SubmoduleShas[$s])) { Ok "$s @ $($SubmoduleShas[$s].Substring(0,8))" } else { $missing += $s }
        }
        if (-not $missing) { $Status["submodules"] = "có" }
        elseif ($Check) { Todo ("chưa lấy: " + ($missing -join ", ")); $Status["submodules"] = "THIẾU" }
        else {
            git -C $X402 submodule update --init -- $missing
            if ($LASTEXITCODE -ne 0) { throw "submodule update thất bại" }
            $bad = @()
            foreach ($s in $missing) {
                $line = (git -C $X402 submodule status -- $s)
                if ($line.TrimStart().StartsWith($SubmoduleShas[$s])) { Ok "$s @ $($SubmoduleShas[$s].Substring(0,8))" } else { Fail "$s không ở commit đã ghim: $line"; $bad += $s }
            }
            $Status["submodules"] = if ($bad) { "LỖI" } else { "đã lấy" }
        }
    }
}

# ---------------------------------------------------------------- 4. fixture Anvil
if (Want "fixture") {
    Step "Fixture Anvil (ảnh trạng thái Base Sepolia, 1 229 921 byte) từ commit $FixtureCommit"
    $fx = Join-Path $Root $FixturePath
    $wantBlob = (git -C $Root rev-parse "${FixtureCommit}:$FixturePath")
    if ((Test-Path $fx) -and ((git -C $Root hash-object $fx) -eq $wantBlob)) { Ok "đã có, blob khớp $($wantBlob.Substring(0,8))"; $Status["fixture"] = "có" }
    elseif ($Check) { Todo "chưa có hoặc khác nội dung"; $Status["fixture"] = "THIẾU" }
    else {
        git -C $Root checkout $FixtureCommit -- $FixturePath
        git -C $Root reset -q -- $FixturePath
        if ((git -C $Root hash-object $fx) -eq $wantBlob) { Ok "đã lấy về đúng đường dẫn cũ"; $Status["fixture"] = "đã lấy" } else { Fail "nội dung không khớp"; $Status["fixture"] = "LỖI" }
    }
}

# ---------------------------------------------------------------- 5. Redis (tùy chọn)
if ((Want "docker") -and ($WithDocker -or ($Only -contains "docker"))) {
    Step "Image Redis theo digest (chỉ cần cho cấu hình B1 trở đi)"
    $docker = Get-Command docker -ErrorAction SilentlyContinue
    if (-not $docker) { Todo "không có docker trên PATH; cài Docker Desktop rồi chạy lại với -WithDocker"; $Status["redis"] = "THIẾU" }
    else {
        docker info *> $null
        if ($LASTEXITCODE -ne 0) { Todo "Docker engine chưa chạy: docker desktop start"; $Status["redis"] = "THIẾU" }
        elseif ($Check) { $have = docker image inspect $RedisImage *> $null; if ($LASTEXITCODE -eq 0) { Ok "đã có image"; $Status["redis"] = "có" } else { Todo "chưa kéo image"; $Status["redis"] = "THIẾU" } }
        else { docker pull $RedisImage; if ($LASTEXITCODE -eq 0) { Ok "đã kéo image"; $Status["redis"] = "đã kéo" } else { Fail "docker pull thất bại"; $Status["redis"] = "LỖI" } }
    }
}

# ---------------------------------------------------------------- tóm tắt
Step "Tóm tắt"
$Status.GetEnumerator() | ForEach-Object { Write-Host ("   {0,-55} {1}" -f $_.Key, $_.Value) }
$bad = $Status.Values | Where-Object { $_ -in @("THIẾU", "LỖI") }
Write-Host ""
if ($bad) { Write-Host "Còn phần chưa xong (xem [CẦN]/[LỖI] ở trên). Chạy lại không có -Check để cài phần thiếu." -ForegroundColor Yellow; exit 1 }
Write-Host "Môi trường đủ. Mỗi phiên làm việc: . .\scripts\env.ps1  (hoặc Git Bash: source scripts/env.sh)" -ForegroundColor Green
Write-Host 'Bước kế tiếp: README.md, mục "Đọc từ đâu"'
exit 0
