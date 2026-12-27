#Requires -RunAsAdministrator
#Requires -Version 5.1
# Wrapper ngan gon tai va chay scripts/install-win-agent.ps1, tu don file tam sau khi xong
$ErrorActionPreference = 'Stop'
$p = Join-Path $env:TEMP "winops-setup-$PID.ps1"
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
try {
    Invoke-RestMethod 'https://raw.githubusercontent.com/Love-or-tire/win/main/scripts/install-win-agent.ps1' -OutFile $p -TimeoutSec 30
    & $p @args
} finally {
    Remove-Item -LiteralPath $p -Force -ErrorAction SilentlyContinue
}
