#Requires -RunAsAdministrator
#Requires -Version 5.1
<#
.SYNOPSIS
  Cai dat Windows Background Agent (chay ngam Session 0 khong cua so den) tu dong bao danh va nhan lenh allowlist qua Discord.
.DESCRIPTION
  Tao C:\ProgramData\WinOps\ (ACL chi Administrators + SYSTEM), dang ky Scheduled Task "WinOps-Discord-Agent"
  chay an duoi nen (khong cua so console), co Mutex chong chay trung, tu cho mang khi khoi dong Windows,
  xu ly Discord Rate Limit 429, chong ro ri RAM 24/7 va chi thuc thi cac action co dinh trong allowlist.
.EXAMPLE
  .\install-win-agent.ps1 -t '<BOT_TOKEN>' -c '1586736721624694857' -rdp
.EXAMPLE
  .\install-win-agent.ps1 -Uninstall
#>
[CmdletBinding()]
param(
    [Alias('t')]
    [string]$BotToken,
    [Alias('c')]
    [string]$ChannelId,
    [Alias('n')]
    [string]$NodeName = $env:COMPUTERNAME,
    [ValidateRange(3, 300)]
    [int]$PollSeconds = 5,
    [ValidateRange(15, 3600)]
    [int]$HeartbeatSeconds = 60,
    [string[]]$AllowedServices = @('Spooler', 'wuauserv', 'W32Time', 'TermService', 'Winmgmt'),
    [Alias('rdp')]
    [switch]$EnableRdp,
    [string]$RdpUser,
    [switch]$Uninstall
)

$ErrorActionPreference = 'Stop'
$InstallDir = Join-Path $env:ProgramData 'WinOps'
$AgentPath  = Join-Path $InstallDir 'win-agent.ps1'
$ConfigPath = Join-Path $InstallDir 'agent-config.json'
$LogPath    = Join-Path $InstallDir 'agent.log'
$TaskName   = 'WinOps-Discord-Agent'

function Step([string]$m) { Write-Host "`n==> $m" -ForegroundColor Cyan }
function Info([string]$m) { Write-Host "    $m" }

function Stop-RunningAgentProcess {
    try {
        Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" -ErrorAction SilentlyContinue |
            Where-Object { $_.CommandLine -and $_.CommandLine -like '*WinOps\win-agent.ps1*' -and $_.ProcessId -ne $PID } |
            ForEach-Object {
                Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
            }
    } catch { }
}

if ($Uninstall) {
    Step "Go cai dat $TaskName"
    if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) {
        Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
        Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
        Info "Da xoa Scheduled Task $TaskName."
    }
    Stop-RunningAgentProcess
    foreach ($p in @($AgentPath, $ConfigPath, $LogPath, "$LogPath.old")) {
        if (Test-Path -LiteralPath $p) {
            Remove-Item -LiteralPath $p -Force
            Info "Da xoa $p."
        }
    }
    Step 'Hoan tat go cai dat.'
    return
}

# ---------- 1. Kiem tra tham so ----------
Step '1. Kiem tra tham so ket noi Discord'
if (-not $BotToken -or $BotToken -notmatch '\.') {
    throw 'Can truyen -BotToken (-t) hop le.'
}
if (-not $ChannelId -or $ChannelId -notmatch '^\d+$') {
    throw 'Can truyen -ChannelId (-c) dang so nguyen.'
}
$NodeName = $NodeName.Trim()
if ($NodeName -notmatch '^[A-Za-z0-9_.-]{1,63}$') {
    throw "NodeName khong hop le: $NodeName"
}

# Dung tien trinh agent cu (neu dang chay) truoc khi cap nhat
if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) {
    Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
}
Stop-RunningAgentProcess

# ---------- 2. Ghi script agent & cau hinh ----------
Step "2. Tao thu muc $InstallDir va ghi script chay nen"
New-Item -ItemType Directory -Path $InstallDir -Force | Out-Null

$agentCode = @'
#Requires -Version 5.1
$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$InstallDir = Join-Path $env:ProgramData 'WinOps'
$ConfigPath = Join-Path $InstallDir 'agent-config.json'
$LogPath    = Join-Path $InstallDir 'agent.log'
$ApiBase    = 'https://discord.com/api/v10'
$MaxSeen    = 500
$MaxMsgLen  = 1950

function Write-AgentLog([string]$Msg) {
    try {
        if ((Test-Path -LiteralPath $LogPath) -and ((Get-Item -LiteralPath $LogPath).Length -gt 1MB)) {
            Move-Item -LiteralPath $LogPath -Destination "$LogPath.old" -Force
        }
        $ts = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')
        Add-Content -LiteralPath $LogPath -Value "[$ts] $Msg" -Encoding UTF8
    } catch { }
}

# Dam bao chi co duy nhat 1 instance chay ngam tren toan he thong
$createdNew = $false
$mutex = New-Object System.Threading.Mutex($true, 'Global\WinOpsDiscordAgentMutex', [ref]$createdNew)
if (-not $createdNew) {
    exit 0
}

try {
    if (-not (Test-Path -LiteralPath $ConfigPath)) {
        Write-AgentLog "Khong tim thay $ConfigPath"
        exit 1
    }

    $cfg = Get-Content -LiteralPath $ConfigPath -Raw -Encoding UTF8 | ConvertFrom-Json
    $NodeName        = [string]$cfg.node_name
    $BotToken        = ([string]$cfg.bot_token).Trim()
    $ChannelId       = ([string]$cfg.channel_id).Trim()
    $PollSec         = [math]::Max(3, [int]$cfg.poll_seconds)
    $HeartbeatSec    = [math]::Max(15, [int]$cfg.heartbeat_seconds)
    $AllowedServices = @($cfg.allowed_services)

    $Headers = @{
        'Authorization' = "Bot $BotToken"
        'User-Agent'    = 'WinOps-Agent/0.3'
    }

    # Cache thong tin phan cung tinh 1 lan de giam tai WMI/CIM khi chay 24/7
    $StaticOs  = Get-CimInstance Win32_OperatingSystem
    $StaticCs  = Get-CimInstance Win32_ComputerSystem
    $StaticCpu = Get-CimInstance Win32_Processor | Select-Object -First 1
    $OsCaption = [string]$StaticOs.Caption
    $OsVersion = [string]$StaticOs.Version
    $CpuName   = [string]$StaticCpu.Name
    $CpuCores  = [int]$StaticCpu.NumberOfLogicalProcessors
    $TotalRamStaticGb = [math]::Round($StaticCs.TotalPhysicalMemory / 1GB, 2)

    function Invoke-DiscordApi {
        param(
            [string]$Uri,
            [string]$Method = 'Get',
            [byte[]]$BodyBytes = $null
        )
        for ($attempt = 0; $attempt -lt 4; $attempt++) {
            try {
                if ($null -ne $BodyBytes) {
                    return Invoke-RestMethod -Uri $Uri -Method $Method -Headers $Headers `
                        -ContentType 'application/json; charset=utf-8' -Body $BodyBytes -TimeoutSec 15
                } else {
                    return Invoke-RestMethod -Uri $Uri -Method $Method -Headers $Headers -TimeoutSec 15
                }
            } catch {
                $resp = $_.Exception.Response
                $code = if ($resp) { [int]$resp.StatusCode } else { 0 }
                if ($code -eq 429 -and $attempt -lt 3) {
                    $waitSec = 2.0
                    try {
                        $ra = $resp.Headers['Retry-After']
                        if ($ra) { $waitSec = [math]::Min([math]::Max([double]$ra, 0.5), 15.0) }
                    } catch { }
                    Start-Sleep -Milliseconds ([int]($waitSec * 1000))
                    continue
                }
                if (($code -ge 500 -or $code -eq 0) -and $attempt -lt 3) {
                    Start-Sleep -Seconds ($attempt + 1)
                    continue
                }
                throw
            }
        }
    }

    function Send-DiscordMessage([string]$Prefix, [hashtable]$Payload) {
        $json = $Payload | ConvertTo-Json -Depth 6 -Compress
        $content = "$Prefix $json"
        if ($content.Length -gt $MaxMsgLen) {
            if ($Payload.ContainsKey('error') -and ([string]$Payload['error']).Length -gt 500) {
                $Payload['error'] = ([string]$Payload['error']).Substring(0, 500) + '...(truncated)'
            }
            if ($Payload.ContainsKey('data') -and $Payload['data'] -is [hashtable] -and $Payload['data'].ContainsKey('processes')) {
                $procs = @($Payload['data']['processes'])
                while ($procs.Count -gt 1) {
                    $procs = $procs[0..($procs.Count - 2)]
                    $Payload['data']['processes'] = $procs
                    $Payload['data']['truncated'] = $true
                    $json = $Payload | ConvertTo-Json -Depth 6 -Compress
                    if ("$Prefix $json".Length -le $MaxMsgLen) { break }
                }
            }
            $json = $Payload | ConvertTo-Json -Depth 6 -Compress
            $content = "$Prefix $json"
            if ($content.Length -gt $MaxMsgLen) {
                $fallback = @{
                    task_id   = $Payload['task_id']
                    node      = $NodeName
                    ok        = $Payload['ok']
                    truncated = $true
                } | ConvertTo-Json -Compress
                $content = "$Prefix $fallback"
            }
        }
        $body = @{ content = $content } | ConvertTo-Json -Compress
        $bytes = [System.Text.Encoding]::UTF8.GetBytes($body)
        Invoke-DiscordApi -Uri "$ApiBase/channels/$ChannelId/messages" -Method 'Post' -BodyBytes $bytes | Out-Null
    }

    function Get-LocalIPv4 {
        try {
            $ip = Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
                Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*' -and $_.PrefixOrigin -ne 'WellKnown' } |
                Select-Object -First 1 -ExpandProperty IPAddress
            if ($ip) { return [string]$ip }
        } catch { }
        return 'N/A'
    }

    function Get-CpuPercent {
        try {
            $avg = (Get-CimInstance Win32_Processor -ErrorAction SilentlyContinue | Measure-Object -Property LoadPercentage -Average).Average
            if ($null -ne $avg) { return [math]::Round([double]$avg, 1) }
        } catch { }
        try {
            $sample = (Get-Counter '\Processor(_Total)\% Processor Time' -ErrorAction SilentlyContinue).CounterSamples
            if ($sample) { return [math]::Round([double]$sample[0].CookedValue, 1) }
        } catch { }
        return 0
    }

    function Get-HealthMetrics {
        $os  = Get-CimInstance Win32_OperatingSystem
        $cpu = Get-CpuPercent

        $totalRam = [math]::Round($os.TotalVisibleMemorySize / 1MB, 2)
        $freeRam  = [math]::Round($os.FreePhysicalMemory / 1MB, 2)
        $usedRam  = [math]::Round($totalRam - $freeRam, 2)
        $ramPct   = if ($totalRam -gt 0) { [math]::Round(($usedRam / $totalRam) * 100, 1) } else { 0 }

        $disk = Get-CimInstance Win32_LogicalDisk -Filter "DeviceID='C:'"
        $diskTotal = if ($disk) { [math]::Round($disk.Size / 1GB, 1) } else { 0 }
        $diskFree  = if ($disk) { [math]::Round($disk.FreeSpace / 1GB, 1) } else { 0 }
        $diskPct   = if ($diskTotal -gt 0) { [math]::Round((($diskTotal - $diskFree) / $diskTotal) * 100, 1) } else { 0 }

        $up = (Get-Date) - $os.LastBootUpTime
        $upStr = "{0}d {1}h {2}m" -f [int]$up.TotalDays, $up.Hours, $up.Minutes

        $rdpDeny = (Get-ItemProperty 'HKLM:\SYSTEM\CurrentControlSet\Control\Terminal Server' -ErrorAction SilentlyContinue).fDenyTSConnections
        $rdpSvc  = Get-Service -Name 'TermService' -ErrorAction SilentlyContinue
        $rdpOn   = ($rdpDeny -eq 0 -and $null -ne $rdpSvc -and $rdpSvc.Status -eq 'Running')

        return @{
            node          = $NodeName
            os            = $OsCaption
            ip            = Get-LocalIPv4
            cpu_pct       = $cpu
            ram_pct       = $ramPct
            ram_used_gb   = $usedRam
            ram_total_gb  = $totalRam
            disk_used_pct = $diskPct
            disk_free_gb  = $diskFree
            disk_total_gb = $diskTotal
            uptime        = $upStr
            rdp_enabled   = $rdpOn
        }
    }

    function Invoke-SafeAction([string]$Action, $Params) {
        switch ($Action) {
            'ping' {
                return @{ pong = $true; node = $NodeName; utc = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ') }
            }
            'health_check' {
                return Get-HealthMetrics
            }
            'system_info' {
                $cs = Get-CimInstance Win32_ComputerSystem
                return @{
                    node        = $NodeName
                    os          = "$OsCaption ($OsVersion)"
                    cpu_name    = $CpuName
                    cores       = $CpuCores
                    ram_gb      = $TotalRamStaticGb
                    logged_user = [string]$cs.UserName
                    ip          = Get-LocalIPv4
                }
            }
            'process_list' {
                $top = 10
                if ($Params -and $Params.top) { $top = [math]::Min([math]::Max([int]$Params.top, 1), 25) }
                $procs = Get-Process | Sort-Object -Property WorkingSet64 -Descending | Select-Object -First $top |
                    ForEach-Object {
                        @{
                            name   = $_.ProcessName
                            pid    = $_.Id
                            ram_mb = [math]::Round($_.WorkingSet64 / 1MB, 1)
                            cpu_s  = if ($_.CPU) { [math]::Round([double]$_.CPU, 1) } else { 0 }
                        }
                    }
                return @{ top = $top; processes = @($procs) }
            }
            'service_status' {
                $svcName = [string]$Params.service_name
                $svc = Get-Service -Name $svcName -ErrorAction Stop
                return @{ name = $svc.Name; display_name = $svc.DisplayName; status = $svc.Status.ToString(); start_type = $svc.StartType.ToString() }
            }
            'service_restart' {
                $svcName = [string]$Params.service_name
                if ($AllowedServices -notcontains $svcName) {
                    throw "Dich vu '$svcName' khong nam trong allowlist cuc bo ($($AllowedServices -join ', '))."
                }
                Restart-Service -Name $svcName -Force -ErrorAction Stop
                $svc = Get-Service -Name $svcName -ErrorAction Stop
                return @{ name = $svc.Name; status = $svc.Status.ToString(); restarted = $true }
            }
            'rdp_info' {
                $rdpDeny = (Get-ItemProperty 'HKLM:\SYSTEM\CurrentControlSet\Control\Terminal Server' -ErrorAction SilentlyContinue).fDenyTSConnections
                $nla     = (Get-ItemProperty 'HKLM:\SYSTEM\CurrentControlSet\Control\Terminal Server\WinStations\RDP-Tcp' -ErrorAction SilentlyContinue).UserAuthentication
                $rdpSvc  = Get-Service -Name 'TermService' -ErrorAction SilentlyContinue
                $ips     = @(Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
                    Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*' -and $_.PrefixOrigin -ne 'WellKnown' } |
                    Select-Object -ExpandProperty IPAddress)
                $primary = if ($ips.Count -gt 0) { [string]$ips[0] } else { 'N/A' }
                return @{
                    node           = $NodeName
                    ip             = $primary
                    all_ips        = $ips
                    rdp_enabled    = ($rdpDeny -eq 0)
                    nla_required   = ($nla -eq 1)
                    service_status = if ($rdpSvc) { $rdpSvc.Status.ToString() } else { 'not-installed' }
                    remmina_cmd    = if ($primary -ne 'N/A') { "remmina -c rdp://$primary" } else { '' }
                }
            }
            default {
                throw "Action '$Action' khong duoc ho tro."
            }
        }
    }

    # Cho mang san sang khi Windows vua khoi dong (khong thoat som khi Wi-Fi/DHCP chua co IP)
    $BotUserId = $null
    $backoff = 2
    while (-not $BotUserId) {
        try {
            $me = Invoke-DiscordApi -Uri "$ApiBase/users/@me"
            $BotUserId = [string]$me.id
            Write-AgentLog "Khoi dong WinOps Agent cho '$NodeName' (Bot ID: $BotUserId)"
        } catch {
            $resp = $_.Exception.Response
            $code = if ($resp) { [int]$resp.StatusCode } else { 0 }
            if ($code -eq 401) {
                Write-AgentLog 'BotToken khong hop le hoac da bi thu hoi (HTTP 401). Dung agent.'
                exit 1
            }
            Write-AgentLog "Dang cho ket noi mang Discord ($($_.Exception.Message)), thu lai sau ${backoff}s..."
            Start-Sleep -Seconds $backoff
            $backoff = [math]::Min($backoff * 2, 30)
        }
    }

    # Ghi nhan tin nhan moi nhat TRƯỚC khi gui HELLO de khong chay lai lenh cu
    $LastMessageId = $null
    try {
        $initMsgs = Invoke-DiscordApi -Uri "$ApiBase/channels/$ChannelId/messages?limit=5"
        if ($initMsgs -and $initMsgs.Count -gt 0) {
            $LastMessageId = [string]$initMsgs[0].id
        }
    } catch { }

    # Gui bao danh HELLO ngay khi san sang
    try {
        Send-DiscordMessage '[WINOPS:HELLO]' (Get-HealthMetrics)
        Write-AgentLog 'Da gui bao danh HELLO len Discord.'
    } catch {
        Write-AgentLog "Loi gui HELLO: $($_.Exception.Message)"
    }

    $LastHeartbeat = Get-Date
    $SeenSet   = New-Object 'System.Collections.Generic.HashSet[string]'
    $SeenQueue = New-Object 'System.Collections.Generic.Queue[string]'

    function Add-SeenTask([string]$TaskId) {
        if ($SeenSet.Add($TaskId)) {
            $SeenQueue.Enqueue($TaskId)
            while ($SeenQueue.Count -gt $MaxSeen) {
                $oldest = $SeenQueue.Dequeue()
                [void]$SeenSet.Remove($oldest)
            }
        }
    }

    while ($true) {
        try {
            if (((Get-Date) - $LastHeartbeat).TotalSeconds -ge $HeartbeatSec) {
                Send-DiscordMessage '[WINOPS:HEARTBEAT]' (Get-HealthMetrics)
                $LastHeartbeat = Get-Date
            }

            $url = "$ApiBase/channels/$ChannelId/messages?limit=20"
            if ($LastMessageId) { $url += "&after=$LastMessageId" }
            $msgs = Invoke-DiscordApi -Uri $url
            if ($msgs -and $msgs.Count -gt 0) {
                $ordered = @($msgs | Sort-Object { [decimal]$_.id })
                $LastMessageId = [string]$ordered[-1].id
                foreach ($m in $ordered) {
                    if ([string]$m.author.id -ne $BotUserId) { continue }
                    $text = [string]$m.content
                    if (-not $text.StartsWith('[WINOPS:CMD]')) { continue }
                    $rawJson = $text.Substring('[WINOPS:CMD]'.Length).Trim()
                    try { $cmd = $rawJson | ConvertFrom-Json } catch { continue }
                    $target = [string]$cmd.target
                    $taskId = [string]$cmd.task_id
                    if (-not $taskId -or $SeenSet.Contains($taskId)) { continue }
                    if ($target.ToLower() -ne $NodeName.ToLower() -and $target.ToLower() -ne 'all') { continue }

                    Add-SeenTask $taskId
                    Write-AgentLog "Nhan lenh $taskId: action=$($cmd.action)"
                    try {
                        $data = Invoke-SafeAction ([string]$cmd.action) $cmd.params
                        Send-DiscordMessage '[WINOPS:RESULT]' @{
                            task_id = $taskId
                            node    = $NodeName
                            ok      = $true
                            data    = $data
                        }
                    } catch {
                        Send-DiscordMessage '[WINOPS:RESULT]' @{
                            task_id = $taskId
                            node    = $NodeName
                            ok      = $false
                            error   = $_.Exception.Message
                        }
                        Write-AgentLog "Loi thuc thi $taskId: $($_.Exception.Message)"
                    }
                }
            }
        } catch {
            Write-AgentLog "Loi vong lap: $($_.Exception.Message)"
        }
        Start-Sleep -Seconds $PollSec
    }
} finally {
    try { $mutex.ReleaseMutex() } catch { }
    $mutex.Dispose()
}
'@

$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::WriteAllText($AgentPath, $agentCode, $utf8NoBom)

$configObj = [ordered]@{
    node_name         = $NodeName
    bot_token         = $BotToken
    channel_id        = $ChannelId
    poll_seconds      = $PollSeconds
    heartbeat_seconds = $HeartbeatSeconds
    allowed_services  = $AllowedServices
}
[System.IO.File]::WriteAllText($ConfigPath, ($configObj | ConvertTo-Json -Depth 4), $utf8NoBom)

# Bao ve thu muc chua BotToken: chi Administrators va SYSTEM duoc doc/ghi
icacls.exe $InstallDir /inheritance:r /grant:r "*S-1-5-32-544:(OI)(CI)F" "*S-1-5-18:(OI)(CI)F" | Out-Null
if ($LASTEXITCODE -ne 0) { throw "icacls dat quyen $InstallDir that bai." }
Info "Da ghi $AgentPath va $ConfigPath (ACL chat)."

# ---------- 3. Bat Remote Desktop (Computer Use) neu truyen -EnableRdp ----------
if ($EnableRdp) {
    Step '3. Bat Remote Desktop (Computer Use - chi mo cong 3389 mang Private/LAN, bat buoc NLA)'
    $edition = (Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion').EditionID
    if ($edition -like 'Core*') {
        Write-Warning "Windows ban Home ($edition) khong ho tro Remote Desktop Server. Bo qua buoc RDP."
    } else {
        $ts = 'HKLM:\SYSTEM\CurrentControlSet\Control\Terminal Server'
        Set-ItemProperty -Path "$ts\WinStations\RDP-Tcp" -Name UserAuthentication -Value 1
        Set-ItemProperty -Path $ts -Name fDenyTSConnections -Value 0
        Set-Service -Name TermService -StartupType Automatic -ErrorAction SilentlyContinue
        Start-Service -Name TermService -ErrorAction SilentlyContinue
        Get-NetFirewallRule -Name 'WinOps-RDP-Private' -ErrorAction SilentlyContinue | Remove-NetFirewallRule
        New-NetFirewallRule -Name 'WinOps-RDP-Private' -DisplayName 'WinOps RDP (Private LAN)' `
            -Direction Inbound -Action Allow -Protocol TCP -LocalPort 3389 -Profile Private | Out-Null
        if ($RdpUser) {
            try {
                Add-LocalGroupMember -SID 'S-1-5-32-555' -Member $RdpUser -ErrorAction SilentlyContinue
                Info "Da them $RdpUser vao nhom Remote Desktop Users."
            } catch {
                Write-Warning "Khong them duoc $RdpUser vao Remote Desktop Users: $($_.Exception.Message)"
            }
        }
        Info 'Da bat RDP (NLA=1, chi cho phep mang Private/LAN).'
    }
}

# ---------- 4. Dang ky Windows Scheduled Task chay an duoi nen ----------
Step "4. Dang ky Scheduled Task '$TaskName' (chay nen Session 0 khong cua so den)"
$action = New-ScheduledTaskAction `
    -Execute "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" `
    -Argument "-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$AgentPath`""

$triggerBoot = New-ScheduledTaskTrigger -AtStartup
$triggerWatchdog = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) `
    -RepetitionInterval (New-TimeSpan -Minutes 5) `
    -RepetitionDuration (New-TimeSpan -Days 3650)

$principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
$settings  = New-ScheduledTaskSettingsSet `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries `
    -StartWhenAvailable `
    -Hidden `
    -ExecutionTimeLimit ([TimeSpan]::Zero) `
    -MultipleInstances IgnoreNew

Register-ScheduledTask `
    -TaskName $TaskName `
    -Description 'WinOps Discord Agent - tu dong bao danh va nhan lenh trong allowlist qua Discord' `
    -Action $action `
    -Trigger @($triggerBoot, $triggerWatchdog) `
    -Principal $principal `
    -Settings $settings | Out-Null

# ---------- 5. Khoi chay ngay va xac nhan ----------
Step '5. Khoi chay Agent chay nen'
Start-ScheduledTask -TaskName $TaskName
Start-Sleep -Seconds 3
if (Test-Path -LiteralPath $LogPath) {
    Info 'Log moi nhat:'
    Get-Content -LiteralPath $LogPath -Tail 5 | ForEach-Object { Info "  $_" }
}
Step "Hoan tat! May '$NodeName' da tu dong bao danh len Discord va dang chay nen (khong cua so)."
Info "Xem log : Get-Content `"$LogPath`" -Tail 20"
Info "Go bo   : .\install-win-agent.ps1 -Uninstall"
