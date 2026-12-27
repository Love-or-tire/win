#Requires -RunAsAdministrator
#Requires -Version 5.1
<#
.SYNOPSIS
  Chuan bi may Windows de quan tri qua Tailscale + OpenSSH Server chinh chu.
.EXAMPLE
  .\setup-win-openssh.ps1 -PubKeyFile .\winops.pub
.EXAMPLE
  .\setup-win-openssh.ps1 -PubKey 'ssh-ed25519 AAAA... admin@linux' -DisableSleep -AllowedSubnet 192.168.1.0/24
#>
[CmdletBinding()]
param(
    [string]$PubKey,
    [string]$PubKeyFile,
    [string]$TargetUser = "$env:USERDOMAIN\$env:USERNAME",
    [string[]]$AllowedSubnet = @(),
    [string]$Tag = 'tag:win-node',
    [switch]$DisableSleep,
    [switch]$EnableRemoteDesktop,
    [string]$RdpUser,
    [string]$LoginServer
)

$ErrorActionPreference = 'Stop'
function Step([string]$m) { Write-Host "`n==> $m" -ForegroundColor Cyan }
function Info([string]$m) { Write-Host "    $m" }
function Assert-Native([string]$what) {
    if ($LASTEXITCODE -ne 0) { throw "$what thất bại (mã $LASTEXITCODE)." }
}

# ---------- 0. Kiểm tra tham số TRƯỚC khi thay đổi bất cứ thứ gì ----------
Step '0. Kiểm tra tham số'
if ($PubKey -and $PubKeyFile) { throw 'Chỉ dùng một trong -PubKey hoặc -PubKeyFile.' }
if ($PubKeyFile) { $PubKey = Get-Content -LiteralPath $PubKeyFile -Raw }
if (-not $PubKey) { throw 'Cần -PubKey hoặc -PubKeyFile (script sẽ tắt đăng nhập bằng mật khẩu).' }
$PubKey = $PubKey.Trim()
$keyPattern = '^(ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp(256|384|521)|sk-ssh-ed25519@openssh\.com|sk-ecdsa-sha2-nistp256@openssh\.com) [A-Za-z0-9+/=]+( [^\r\n]*)?$'
if ($PubKey -notmatch $keyPattern) { throw 'Đây không phải một dòng SSH PUBLIC key hợp lệ (đừng đưa private key).' }

# -AllowedSubnet chỉ nhận dải mạng riêng RFC1918, để không thể mở cổng 22 ra Internet.
foreach ($net in $AllowedSubnet) {
    if ($net -notmatch '^(\d{1,3}(\.\d{1,3}){3})/(\d{1,2})$') { throw "AllowedSubnet sai định dạng CIDR: $net" }
    $prefix = [int]$Matches[3]
    $b = ([System.Net.IPAddress]::Parse($Matches[1])).GetAddressBytes()
    $private = ($b[0] -eq 10 -and $prefix -ge 8) -or
               ($b[0] -eq 172 -and $b[1] -ge 16 -and $b[1] -le 31 -and $prefix -ge 12) -or
               ($b[0] -eq 192 -and $b[1] -eq 168 -and $prefix -ge 16)
    if (-not $private -or $prefix -gt 32) { throw "AllowedSubnet phải là mạng riêng RFC1918: $net" }
}

$sid = (New-Object System.Security.Principal.NTAccount($TargetUser)).Translate(
    [System.Security.Principal.SecurityIdentifier]).Value
$me = [System.Security.Principal.WindowsIdentity]::GetCurrent()
if ($sid -eq $me.User.Value) {
    $isAdmin = $me.Groups.Value -contains 'S-1-5-32-544'
} else {
    $isAdmin = @(Get-LocalGroupMember -SID 'S-1-5-32-544' | Where-Object { $_.SID.Value -eq $sid }).Count -gt 0
}
Info "Tài khoản SSH: $TargetUser (Administrators: $isAdmin)"

if ($LoginServer -and $LoginServer -notmatch '^https://[A-Za-z0-9.-]+(:\d+)?/?$') {
    throw '-LoginServer phải có dạng https://ten-mien'
}

if ($RdpUser -and -not $EnableRemoteDesktop) { throw '-RdpUser chỉ dùng cùng -EnableRemoteDesktop.' }
if ($EnableRemoteDesktop) {
    $edition = (Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion').EditionID
    if ($edition -like 'Core*') {
        throw "Windows bản Home ($edition) không nhận Remote Desktop. Chạy lại không có -EnableRemoteDesktop."
    }
    if ($RdpUser) {
        $rdpSid = (New-Object System.Security.Principal.NTAccount($RdpUser)).Translate(
            [System.Security.Principal.SecurityIdentifier])
    }
}

# ---------- 1. Tailscale ----------
Step '1. Tailscale (mạng riêng mesh)'
$tsExe = Join-Path $env:ProgramFiles 'Tailscale\tailscale.exe'
if (-not (Test-Path $tsExe)) {
    if (-not (Get-Command winget -ErrorAction SilentlyContinue)) {
        throw 'Không có winget. Cài bộ cài chính thức (có chữ ký số) từ https://tailscale.com/download/windows rồi chạy lại.'
    }
    Info 'Đang cài bằng winget...'
    winget install --id Tailscale.Tailscale -e --source winget
    Assert-Native 'winget install Tailscale'
}
$sig = Get-AuthenticodeSignature -FilePath $tsExe
if ($sig.Status -ne 'Valid' -or $sig.SignerCertificate.Subject -notmatch 'Tailscale') {
    throw "Chữ ký số của $tsExe không hợp lệ hoặc không phải của Tailscale."
}
Info 'Chữ ký số Tailscale hợp lệ.'
Set-Service -Name Tailscale -StartupType Automatic
Start-Service -Name Tailscale
Info 'Kết nối Tailnet ở chế độ unattended. Nếu hiện URL đăng nhập, hãy mở và đăng nhập.'
$upArgs = @('up', '--unattended', "--advertise-tags=$Tag")
if ($LoginServer) {
    $upArgs += "--login-server=$LoginServer"
    Info 'Máy chủ Headscale riêng: mở URL hiện ra, lấy Auth ID, rồi trên máy Linux chạy:'
    Info '  sudo headscale auth register --user admin --auth-id <AUTH_ID>'
}
& $tsExe @upArgs
Assert-Native 'tailscale up (kiểm tra tagOwners trong ACL; nếu máy đã đăng nhập, làm theo gợi ý tailscale in ở trên)'

# ---------- 2. OpenSSH Server ----------
Step '2. OpenSSH Server (tính năng tích hợp của Windows)'
$cap = Get-WindowsCapability -Online -Name 'OpenSSH.Server*' | Select-Object -First 1
if (-not $cap) { throw 'Phiên bản Windows này không có OpenSSH.Server.' }
if ($cap.State -ne 'Installed') {
    Info "Đang cài $($cap.Name)..."
    Add-WindowsCapability -Online -Name $cap.Name | Out-Null
}

# Cấu hình firewall NGAY, trước khi sshd chạy: luật mặc định của Windows mở cổng 22 cho mọi nguồn.
Step '3. Windows Firewall: chỉ cho Tailscale (và subnet nội bộ nếu chỉ định)'
Get-NetFirewallRule -Direction Inbound -Action Allow -Enabled True |
    Where-Object { $_.Name -notlike 'WinOps-SSH-*' } |
    Where-Object { ($_ | Get-NetFirewallPortFilter).LocalPort -contains '22' } |
    ForEach-Object {
        Info "Tắt luật mở cổng 22 quá rộng: $($_.Name)"
        Disable-NetFirewallRule -Name $_.Name
    }
Get-NetFirewallRule -Name 'WinOps-SSH-*' -ErrorAction SilentlyContinue | Remove-NetFirewallRule
New-NetFirewallRule -Name 'WinOps-SSH-Tailscale' -DisplayName 'WinOps SSH (Tailscale)' `
    -Direction Inbound -Action Allow -Protocol TCP -LocalPort 22 `
    -RemoteAddress '100.64.0.0/10' -InterfaceAlias 'Tailscale' | Out-Null
if ($AllowedSubnet.Count -gt 0) {
    New-NetFirewallRule -Name 'WinOps-SSH-LAN' -DisplayName 'WinOps SSH (LAN)' `
        -Direction Inbound -Action Allow -Protocol TCP -LocalPort 22 `
        -RemoteAddress $AllowedSubnet | Out-Null
}
Get-NetFirewallProfile | Where-Object { -not $_.Enabled -or $_.DefaultInboundAction -eq 'Allow' } |
    ForEach-Object { Write-Warning "Profile firewall '$($_.Name)' đang tắt hoặc mặc định Allow: cổng 22 chưa được bảo vệ!" }

Step '4. Dịch vụ sshd: tự khởi động và tự khôi phục'
Set-Service -Name sshd -StartupType Automatic
Start-Service -Name sshd   # lần chạy đầu sinh sshd_config và host key
sc.exe failure sshd reset= 86400 actions= restart/5000/restart/10000/restart/30000 | Out-Null
Assert-Native 'sc.exe failure sshd'
if (-not (Test-Path 'HKLM:\SOFTWARE\OpenSSH')) { New-Item -Path 'HKLM:\SOFTWARE\OpenSSH' -Force | Out-Null }
New-ItemProperty -Path 'HKLM:\SOFTWARE\OpenSSH' -Name DefaultShell -PropertyType String -Force `
    -Value "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" | Out-Null
Info 'DefaultShell = Windows PowerShell (khớp ansible_shell_type: powershell).'

# ---------- 5. SSH public key ----------
Step '5. Nạp SSH public key và đặt ACL'
$sshData = Join-Path $env:ProgramData 'ssh'
if ($isAdmin) {
    $keyFile = Join-Path $sshData 'administrators_authorized_keys'
    $grants = @('*S-1-5-32-544:F', '*S-1-5-18:F')
} else {
    $profileKey = "HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\ProfileList\$sid"
    if (-not (Test-Path $profileKey)) { throw "$TargetUser chưa có hồ sơ: đăng nhập tài khoản đó một lần rồi chạy lại." }
    $userDir = Join-Path (Get-ItemProperty $profileKey).ProfileImagePath '.ssh'
    New-Item -ItemType Directory -Path $userDir -Force | Out-Null
    $keyFile = Join-Path $userDir 'authorized_keys'
    $grants = @("*${sid}:F", '*S-1-5-32-544:F', '*S-1-5-18:F')
}
$existing = @()
if (Test-Path -LiteralPath $keyFile) { $existing = @(Get-Content -LiteralPath $keyFile | Where-Object { $_.Trim() }) }
if ($existing -notcontains $PubKey) { $existing += $PubKey }
[System.IO.File]::WriteAllLines($keyFile, [string[]]$existing, (New-Object System.Text.UTF8Encoding($false)))
icacls.exe $keyFile /reset | Out-Null
Assert-Native 'icacls /reset'
icacls.exe $keyFile /inheritance:r /grant:r $grants | Out-Null
Assert-Native 'icacls /grant'
Info "Key đã nằm ở $keyFile"

# ---------- 6. sshd_config ----------
Step '6. Tắt đăng nhập bằng mật khẩu'
$config = Join-Path $sshData 'sshd_config'
$backup = "$config.winops-backup"
if (-not (Test-Path $backup)) { Copy-Item $config $backup }
$previous = Get-Content -LiteralPath $config
$managed = '^\s*#?\s*(PubkeyAuthentication|PasswordAuthentication|KbdInteractiveAuthentication)\s'
# sshd lấy giá trị ĐẦU TIÊN, nên đặt cấu hình ở đầu file và bỏ mọi dòng trùng (kể cả trong khối Match).
$new = @('PubkeyAuthentication yes', 'PasswordAuthentication no', 'KbdInteractiveAuthentication no') +
       @($previous | Where-Object { $_ -notmatch $managed })
[System.IO.File]::WriteAllLines($config, [string[]]$new, (New-Object System.Text.UTF8Encoding($false)))
& "$env:SystemRoot\System32\OpenSSH\sshd.exe" -t
if ($LASTEXITCODE -ne 0) {
    [System.IO.File]::WriteAllLines($config, [string[]]$previous, (New-Object System.Text.UTF8Encoding($false)))
    throw 'sshd_config không hợp lệ, đã khôi phục bản cũ.'
}

# ---------- 7. Logging, nguồn điện ----------
Step '7. Bật PowerShell Script Block Logging'
$sbl = 'HKLM:\SOFTWARE\Policies\Microsoft\Windows\PowerShell\ScriptBlockLogging'
if (-not (Test-Path $sbl)) { New-Item -Path $sbl -Force | Out-Null }
New-ItemProperty -Path $sbl -Name EnableScriptBlockLogging -PropertyType DWord -Value 1 -Force | Out-Null

if ($DisableSleep) {
    Step '8. Tắt tự ngủ khi cắm điện'
    powercfg.exe /change standby-timeout-ac 0; Assert-Native 'powercfg standby'
    powercfg.exe /change hibernate-timeout-ac 0; Assert-Native 'powercfg hibernate'
}

Restart-Service -Name sshd

if ($EnableRemoteDesktop) {
    Step '9. Remote Desktop: chỉ cho Tailscale, bắt buộc xác thực trước (NLA)'
    # Siết firewall và NLA TRƯỚC, bật dịch vụ sau.
    Get-NetFirewallRule -Direction Inbound -Action Allow -Enabled True |
        Where-Object { $_.Name -notlike 'WinOps-RDP-*' } |
        Where-Object { ($_ | Get-NetFirewallPortFilter).LocalPort -contains '3389' } |
        ForEach-Object {
            Info "Tắt luật mở cổng 3389 quá rộng: $($_.Name)"
            Disable-NetFirewallRule -Name $_.Name
        }
    Get-NetFirewallRule -Name 'WinOps-RDP-*' -ErrorAction SilentlyContinue | Remove-NetFirewallRule
    New-NetFirewallRule -Name 'WinOps-RDP-Tailscale' -DisplayName 'WinOps RDP (Tailscale)' `
        -Direction Inbound -Action Allow -Protocol TCP -LocalPort 3389 `
        -RemoteAddress '100.64.0.0/10' -InterfaceAlias 'Tailscale' | Out-Null
    $ts = 'HKLM:\SYSTEM\CurrentControlSet\Control\Terminal Server'
    Set-ItemProperty -Path "$ts\WinStations\RDP-Tcp" -Name UserAuthentication -Value 1
    Set-ItemProperty -Path $ts -Name fDenyTSConnections -Value 0
    if ($RdpUser -and @(Get-LocalGroupMember -SID 'S-1-5-32-555' | Where-Object { $_.SID -eq $rdpSid }).Count -eq 0) {
        Add-LocalGroupMember -SID 'S-1-5-32-555' -Member $RdpUser
        Info "Đã thêm $RdpUser vào nhóm Remote Desktop Users."
    }
}

Step 'Hoàn tất. Ghi lại thông tin sau để đối chiếu trên máy Linux:'
$self = (& $tsExe status --json | ConvertFrom-Json).Self
Info "MagicDNS : $($self.DNSName.TrimEnd('.'))"
Info "IP       : $($self.TailscaleIPs -join ', ')"
Info "User SSH : $TargetUser"
Info 'Fingerprint host key (so sánh khi kết nối lần đầu):'
& "$env:SystemRoot\System32\OpenSSH\ssh-keygen.exe" -lf (Join-Path $sshData 'ssh_host_ed25519_key.pub')
