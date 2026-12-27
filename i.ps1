#Requires -RunAsAdministrator
#Requires -Version 5.1
# Wrapper ngan gon goi scripts/install-win-agent.ps1
$p = "$env:TEMP\winops-agent-setup.ps1"
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
Invoke-RestMethod 'https://raw.githubusercontent.com/Love-or-tire/win/main/scripts/install-win-agent.ps1' -OutFile $p
& $p @args
