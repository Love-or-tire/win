#Requires -RunAsAdministrator
#Requires -Version 5.1
# Wrapper ngan gon tai va chay scripts/install-win-agent.ps1, tu don file tam sau khi xong
$ErrorActionPreference = 'Stop'
$tmpBase = [System.IO.Path]::GetTempPath()
if (-not $tmpBase -or -not (Test-Path -LiteralPath $tmpBase)) { $tmpBase = $env:TEMP }
$p = Join-Path $tmpBase ("winops-setup-{0}.ps1" -f $PID)
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
try {
    Invoke-RestMethod 'https://raw.githubusercontent.com/Love-or-tire/win/main/scripts/install-win-agent.ps1' -OutFile $p -TimeoutSec 30
    & $p @args
} finally {
    try { if ($p) { [System.IO.File]::Delete($p) } } catch { }
}
