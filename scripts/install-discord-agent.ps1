#Requires -RunAsAdministrator
#Requires -Version 5.1
<#
.SYNOPSIS
  Cai dat Windows Background Agent (khong cua so den) dinh ky gui trang thai may vao Discord Webhook.
.DESCRIPTION
  Tao thu muc C:\ProgramData\WinOps, ghi script agent va cau hinh voi ACL chat (Administrators + SYSTEM),
  roi dang ky Windows Scheduled Task "WinOps-Discord-Heartbeat" chay an duoi nen moi N phut va khi khoi dong.
.EXAMPLE
  .\install-discord-agent.ps1 -WebhookUrl 'https://discord.com/api/webhooks/...' -IntervalMinutes 5
.EXAMPLE
  .\install-discord-agent.ps1 -Uninstall
#>
[CmdletBinding()]
param(
    [string]$WebhookUrl,
    [ValidateRange(1, 1440)]
    [int]$IntervalMinutes = 5,
    [string]$NodeName = $env:COMPUTERNAME,
    [switch]$Uninstall
)

$ErrorActionPreference = 'Stop'
$InstallDir = Join-Path $env:ProgramData 'WinOps'
$AgentPath  = Join-Path $InstallDir 'discord-agent.ps1'
$ConfigPath = Join-Path $InstallDir 'discord-agent.json'
$LogPath    = Join-Path $InstallDir 'discord-agent.log'
$TaskName   = 'WinOps-Discord-Heartbeat'

function Step([string]$m) { Write-Host "`n==> $m" -ForegroundColor Cyan }
function Info([string]$m) { Write-Host "    $m" }

if ($Uninstall) {
    Step "Go cai dat $TaskName"
    if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) {
        Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
        Info "Da xoa Scheduled Task $TaskName."
    }
    foreach ($p in @($AgentPath, $ConfigPath, $LogPath)) {
        if (Test-Path -LiteralPath $p) {
            Remove-Item -LiteralPath $p -Force
            Info "Da xoa $p."
        }
    }
    Step 'Hoan tat go cai dat.'
    return
}

# ---------- 1. Kiem tra tham so ----------
Step '1. Kiem tra tham so Discord Webhook'
if (-not $WebhookUrl) {
    throw 'Can truyen -WebhookUrl (dang https://discord.com/api/webhooks/<id>/<token>).'
}
$WebhookUrl = $WebhookUrl.Trim()
if ($WebhookUrl -notmatch '^https://(ptb\.|canary\.)?(discord\.com|discordapp\.com)/api/webhooks/\d+/[A-Za-z0-9._-]+$') {
    throw 'WebhookUrl khong hop le. Phai co dang https://discord.com/api/webhooks/<id>/<token>.'
}
if ($NodeName -notmatch '^[A-Za-z0-9_.-]{1,63}$') {
    throw "NodeName khong hop le: $NodeName"
}

# ---------- 2. Tao thu muc va ACL bao ve cau hinh ----------
Step "2. Tao thu muc $InstallDir va ghi script chay nen"
New-Item -ItemType Directory -Path $InstallDir -Force | Out-Null

$agentScript = @'
#Requires -Version 5.1
$ErrorActionPreference = 'Stop'
$InstallDir = Join-Path $env:ProgramData 'WinOps'
$ConfigPath = Join-Path $InstallDir 'discord-agent.json'
$LogPath    = Join-Path $InstallDir 'discord-agent.log'

function Write-AgentLog([string]$Message) {
    try {
        if ((Test-Path -LiteralPath $LogPath) -and ((Get-Item -LiteralPath $LogPath).Length -gt 1MB)) {
            Move-Item -LiteralPath $LogPath -Destination "$LogPath.old" -Force
        }
        $ts = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')
        Add-Content -LiteralPath $LogPath -Value "[$ts] $Message" -Encoding UTF8
    } catch { }
}

if (-not (Test-Path -LiteralPath $ConfigPath)) {
    Write-AgentLog "Khong tim thay file cau hinh: $ConfigPath"
    exit 1
}

try {
    $cfg = Get-Content -LiteralPath $ConfigPath -Raw -Encoding UTF8 | ConvertFrom-Json
    $nodeName = if ($cfg.node_name) { [string]$cfg.node_name } else { $env:COMPUTERNAME }
    $webhook  = [string]$cfg.webhook_url

    # Thu thap thong so he thong
    $os  = Get-CimInstance Win32_OperatingSystem
    $cpu = (Get-CimInstance Win32_Processor | Measure-Object -Property LoadPercentage -Average).Average
    if ($null -eq $cpu) { $cpu = 0 } else { $cpu = [math]::Round([double]$cpu, 1) }

    $totalRamGb = [math]::Round($os.TotalVisibleMemorySize / 1MB, 2)
    $freeRamGb  = [math]::Round($os.FreePhysicalMemory / 1MB, 2)
    $usedRamGb  = [math]::Round($totalRamGb - $freeRamGb, 2)
    $ramPct     = if ($totalRamGb -gt 0) { [math]::Round(($usedRamGb / $totalRamGb) * 100, 1) } else { 0 }

    $disk = Get-CimInstance Win32_LogicalDisk -Filter "DeviceID='C:'"
    $diskTotalGb = if ($disk) { [math]::Round($disk.Size / 1GB, 1) } else { 0 }
    $diskFreeGb  = if ($disk) { [math]::Round($disk.FreeSpace / 1GB, 1) } else { 0 }
    $diskUsedPct = if ($diskTotalGb -gt 0) { [math]::Round((($diskTotalGb - $diskFreeGb) / $diskTotalGb) * 100, 1) } else { 0 }

    $uptimeSpan = (Get-Date) - $os.LastBootUpTime
    $uptimeStr  = "{0}d {1}h {2}m" -f [int]$uptimeSpan.TotalDays, $uptimeSpan.Hours, $uptimeSpan.Minutes

    # Trang thai dich vu quan tri (OpenSSH, Tailscale, RDP)
    function Get-SvcState([string]$Name) {
        $s = Get-Service -Name $Name -ErrorAction SilentlyContinue
        if ($null -eq $s) { return 'not-installed' }
        return $s.Status.ToString()
    }
    $sshdState = Get-SvcState 'sshd'
    $tsSvcState = Get-SvcState 'Tailscale'
    $rdpSvcState = Get-SvcState 'TermService'
    $rdpDeny = (Get-ItemProperty 'HKLM:\SYSTEM\CurrentControlSet\Control\Terminal Server' -ErrorAction SilentlyContinue).fDenyTSConnections
    $rdpStatus = if ($rdpDeny -eq 0 -and $rdpSvcState -eq 'Running') { 'Enabled (Running)' } else { "Disabled ($rdpSvcState)" }

    # Thong tin Tailscale
    $tsIp = 'N/A'
    $tsDns = 'N/A'
    $tsExe = Join-Path $env:ProgramFiles 'Tailscale\tailscale.exe'
    if (Test-Path -LiteralPath $tsExe) {
        try {
            $tsJson = & $tsExe status --json 2>$null | ConvertFrom-Json
            if ($tsJson.Self) {
                if ($tsJson.Self.TailscaleIPs) { $tsIp = ($tsJson.Self.TailscaleIPs | Where-Object { $_ -like '*.*' } | Select-Object -First 1) }
                if ($tsJson.Self.DNSName) { $tsDns = $tsJson.Self.DNSName.TrimEnd('.') }
            }
        } catch { }
    }

    # Chon mau Embed: Xanh (binh thuong), Vang (canh bao tai cao), Do (dich vu quan trong dung)
    $color = 3066993 # Green
    $statusBadge = 'ONLINE'
    if ($ramPct -ge 85 -or $diskUsedPct -ge 90 -or $cpu -ge 90) {
        $color = 15844367 # Gold
        $statusBadge = 'HIGH LOAD'
    }
    if ($sshdState -eq 'Stopped' -or $tsSvcState -eq 'Stopped') {
        $color = 15158332 # Red
        $statusBadge = 'SERVICE DEGRADED'
    }

    $payload = @{
        username = "WinOps Agent ($nodeName)"
        embeds   = @(
            @{
                title       = "[$statusBadge] $nodeName"
                color       = $color
                timestamp   = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')
                fields      = @(
                    @{ name = 'CPU'; value = "$cpu%"; inline = $true }
                    @{ name = 'RAM'; value = "$usedRamGb / $totalRamGb GB ($ramPct%)"; inline = $true }
                    @{ name = 'Disk C:'; value = "Trong $diskFreeGb / $diskTotalGb GB ($diskUsedPct% dung)"; inline = $true }
                    @{ name = 'Uptime'; value = $uptimeStr; inline = $true }
                    @{ name = 'Tailscale IP'; value = "$tsIp"; inline = $true }
                    @{ name = 'MagicDNS'; value = "$tsDns"; inline = $true }
                    @{ name = 'SSH (sshd)'; value = $sshdState; inline = $true }
                    @{ name = 'Tailscale'; value = $tsSvcState; inline = $true }
                    @{ name = 'RDP (Computer Use)'; value = $rdpStatus; inline = $true }
                )
                footer      = @{ text = "$($os.Caption) | WinOps Heartbeat" }
            }
        )
    } | ConvertTo-Json -Depth 6 -Compress

    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    Invoke-RestMethod -Uri $webhook -Method Post -ContentType 'application/json; charset=utf-8' `
        -Body ([System.Text.Encoding]::UTF8.GetBytes($payload)) -TimeoutSec 15 | Out-Null
    Write-AgentLog "Heartbeat OK (CPU=$cpu% RAM=$ramPct% Disk=$diskUsedPct%)"
} catch {
    Write-AgentLog "Heartbeat ERROR: $($_.Exception.Message)"
    exit 1
}
'@

$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::WriteAllText($AgentPath, $agentScript, $utf8NoBom)

$configObj = [ordered]@{
    node_name        = $NodeName
    webhook_url      = $WebhookUrl
    interval_minutes = $IntervalMinutes
}
[System.IO.File]::WriteAllText($ConfigPath, ($configObj | ConvertTo-Json), $utf8NoBom)

# Dat ACL: chi Administrators va SYSTEM duoc truy cap file chua Webhook URL
icacls.exe $InstallDir /inheritance:r /grant:r "*S-1-5-32-544:(OI)(CI)F" "*S-1-5-18:(OI)(CI)F" | Out-Null
if ($LASTEXITCODE -ne 0) { throw "icacls dat quyen $InstallDir that bai." }
Info "Da ghi $AgentPath va $ConfigPath (chi Administrators & SYSTEM doc duoc)."

# ---------- 3. Dang ky Windows Scheduled Task chay an duoi nen ----------
Step "3. Dang ky Scheduled Task '$TaskName' (chay nen khong cua so, moi $IntervalMinutes phut)"
if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) {
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
}

$action = New-ScheduledTaskAction `
    -Execute "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" `
    -Argument "-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$AgentPath`""

$triggerRepeat = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) `
    -RepetitionInterval (New-TimeSpan -Minutes $IntervalMinutes) `
    -RepetitionDuration (New-TimeSpan -Days 3650)
$triggerBoot = New-ScheduledTaskTrigger -AtStartup

$principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
$settings  = New-ScheduledTaskSettingsSet `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries `
    -StartWhenAvailable `
    -Hidden `
    -ExecutionTimeLimit (New-TimeSpan -Minutes 2) `
    -MultipleInstances IgnoreNew

Register-ScheduledTask `
    -TaskName $TaskName `
    -Description 'WinOps Discord Heartbeat Agent - dinh ky bao cao trang thai may len Discord' `
    -Action $action `
    -Trigger @($triggerRepeat, $triggerBoot) `
    -Principal $principal `
    -Settings $settings | Out-Null

# ---------- 4. Chay thu ngay 1 lan de xac nhan ----------
Step '4. Chay thu heartbeat lan dau'
Start-ScheduledTask -TaskName $TaskName
Start-Sleep -Seconds 3
if (Test-Path -LiteralPath $LogPath) {
    Info "Log moi nhat:"
    Get-Content -LiteralPath $LogPath -Tail 5 | ForEach-Object { Info "  $_" }
}
Step "Hoan tat! May $NodeName se tu dong gui trang thai len Discord moi $IntervalMinutes phut (chay nen)."
Info "Xem log : Get-Content `"$LogPath`" -Tail 20"
Info "Go bo   : .\install-discord-agent.ps1 -Uninstall"
