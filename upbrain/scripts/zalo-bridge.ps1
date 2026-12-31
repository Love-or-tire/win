param(
    [Parameter(Mandatory=$true)][string]$Action,
    [string]$PayloadJson = "{}"
)

[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$ErrorActionPreference = "Stop"

Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Speech

Add-Type @"
using System;
using System.Runtime.InteropServices;
using System.Text;

public class ZaloNative {
    public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
    [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc enumProc, IntPtr lParam);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder strText, int maxCount);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr hWnd, StringBuilder lpClassName, int nMaxCount);
    [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);
    [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern IntPtr GetThreadDesktop(uint dwThreadId);
    [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern bool GetUserObjectInformation(IntPtr hObj, int nIndex, StringBuilder pvInfo, int nLength, out int lpnLengthNeeded);
    [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, uint dx, uint dy, uint dwData, IntPtr dwExtraInfo);
    [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
    [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);

    [StructLayout(LayoutKind.Sequential)]
    public struct RECT {
        public int Left;
        public int Top;
        public int Right;
        public int Bottom;
    }
}
"@

$script:prevForegroundHwnd = [ZaloNative]::GetForegroundWindow()
$script:shouldRestoreFocus = $false

function Restore-PreviousFocus {
    if ($script:shouldRestoreFocus -and $script:prevForegroundHwnd -ne [IntPtr]::Zero) {
        try {
            $cur = [ZaloNative]::GetForegroundWindow()
            if ($cur -ne $script:prevForegroundHwnd) {
                Force-ForegroundWindow $script:prevForegroundHwnd
            }
        } catch {}
    }
}

function Emit-Json($obj) {
    Restore-PreviousFocus
    $json = $obj | ConvertTo-Json -Depth 10 -Compress
    Write-Output "===ZALO_JSON_START==="
    Write-Output $json
    Write-Output "===ZALO_JSON_END==="
    exit 0
}

function Remove-Diacritics([string]$s) {
    if ([string]::IsNullOrEmpty($s)) { return "" }
    $s = $s.Replace([char]0x0111, 'd').Replace([char]0x0110, 'D')
    $norm = $s.Normalize([System.Text.NormalizationForm]::FormD)
    $sb = New-Object System.Text.StringBuilder
    foreach ($c in $norm.ToCharArray()) {
        if ([System.Globalization.CharUnicodeInfo]::GetUnicodeCategory($c) -ne [System.Globalization.UnicodeCategory]::NonSpacingMark) {
            [void]$sb.Append($c)
        }
    }
    return (($sb.ToString().ToLowerInvariant() -replace '\s+', ' ').Trim())
}

function Is-IconGlyph([string]$s) {
    if ([string]::IsNullOrWhiteSpace($s)) { return $true }
    $t = $s.Trim()
    if ($t.Length -eq 1) {
        $code = [int][char]$t[0]
        if ($code -ge 0xE000 -and $code -le 0xF8FF) { return $true }
    }
    return $false
}

function Get-DesktopName {
    $tid = [ZaloNative]::GetCurrentThreadId()
    $hDesk = [ZaloNative]::GetThreadDesktop($tid)
    $sb = New-Object System.Text.StringBuilder 256
    $needed = 0
    [void][ZaloNative]::GetUserObjectInformation($hDesk, 2, $sb, 256, [ref]$needed)
    return $sb.ToString()
}

function Force-ForegroundWindow([IntPtr]$hWnd) {
    if ($hWnd -eq [IntPtr]::Zero) { return }
    $fg = [ZaloNative]::GetForegroundWindow()
    if ($fg -eq $hWnd) { return }

    # Bypass Windows foreground lock using AttachThreadInput + Alt key tap
    $curTid = [ZaloNative]::GetCurrentThreadId()
    $fgPid = [uint32]0
    $fgTid = [ZaloNative]::GetWindowThreadProcessId($fg, [ref]$fgPid)
    $targetPid = [uint32]0
    $targetTid = [ZaloNative]::GetWindowThreadProcessId($hWnd, [ref]$targetPid)

    if ([ZaloNative]::IsIconic($hWnd)) {
        [void][ZaloNative]::ShowWindow($hWnd, 9) # SW_RESTORE
    } else {
        [void][ZaloNative]::ShowWindow($hWnd, 5) # SW_SHOW
    }

    [ZaloNative]::keybd_event(0x12, 0, 0, [UIntPtr]::Zero) # VK_MENU down
    [ZaloNative]::keybd_event(0x12, 0, 2, [UIntPtr]::Zero) # VK_MENU up

    if ($fgTid -ne 0 -and $fgTid -ne $curTid) {
        [void][ZaloNative]::AttachThreadInput($curTid, $fgTid, $true)
    }
    if ($targetTid -ne 0 -and $targetTid -ne $curTid) {
        [void][ZaloNative]::AttachThreadInput($curTid, $targetTid, $true)
    }

    [void][ZaloNative]::BringWindowToTop($hWnd)
    [void][ZaloNative]::SetForegroundWindow($hWnd)

    if ($fgTid -ne 0 -and $fgTid -ne $curTid) {
        [void][ZaloNative]::AttachThreadInput($curTid, $fgTid, $false)
    }
    if ($targetTid -ne 0 -and $targetTid -ne $curTid) {
        [void][ZaloNative]::AttachThreadInput($curTid, $targetTid, $false)
    }
    Start-Sleep -Milliseconds 300
}

function Find-ZaloExePath {
    $launcher = "$env:LOCALAPPDATA\Programs\Zalo\Zalo.exe"
    if (Test-Path $launcher) { return $launcher }
    $verExe = Get-ChildItem "$env:LOCALAPPDATA\Programs\Zalo\Zalo-*\Zalo.exe" -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -First 1
    if ($verExe) { return $verExe.FullName }
    return $null
}

function Ensure-ZaloWindow([bool]$Focus = $true) {
    $exePath = Find-ZaloExePath
    $zaloProcs = Get-Process -Name "Zalo" -ErrorAction SilentlyContinue
    if (-not $zaloProcs -and $exePath) {
        Start-Process -FilePath $exePath
        for ($w = 0; $w -lt 16; $w++) {
            Start-Sleep -Milliseconds 500
            $zaloProcs = Get-Process -Name "Zalo" -ErrorAction SilentlyContinue
            if ($zaloProcs) { break }
        }
        Start-Sleep -Seconds 2
    }
    if (-not $zaloProcs) { return $null }

    $pids = $zaloProcs.Id
    $script:bestHwnd = [IntPtr]::Zero
    $script:bestTitle = ""
    $script:bestPid = 0

    $scanWin = {
        $script:bestHwnd = [IntPtr]::Zero
        $cb = [ZaloNative+EnumWindowsProc]{
            param($hWnd, $lParam)
            $wpid = [uint32]0
            [void][ZaloNative]::GetWindowThreadProcessId($hWnd, [ref]$wpid)
            if ($pids -contains [int]$wpid) {
                $csb = New-Object System.Text.StringBuilder 256
                [void][ZaloNative]::GetClassName($hWnd, $csb, 256)
                $cls = $csb.ToString()
                $tsb = New-Object System.Text.StringBuilder 256
                [void][ZaloNative]::GetWindowText($hWnd, $tsb, 256)
                $title = $tsb.ToString()
                $vis = [ZaloNative]::IsWindowVisible($hWnd)
                $rc = New-Object ZaloNative+RECT
                [void][ZaloNative]::GetWindowRect($hWnd, [ref]$rc)
                $w = $rc.Right - $rc.Left
                if ($cls -eq "Chrome_WidgetWin_1" -and ($title -match "Zalo" -or ($vis -and $w -gt 300))) {
                    if ($script:bestHwnd -eq [IntPtr]::Zero -or ($vis -and $title -eq "Zalo")) {
                        $script:bestHwnd = $hWnd
                        $script:bestTitle = $title
                        $script:bestPid = [int]$wpid
                    }
                }
            }
            return $true
        }
        [void][ZaloNative]::EnumWindows($cb, [IntPtr]::Zero)
    }

    & $scanWin

    # From Zalo main-dist/main.js (`second-instance` handler):
    # Re-launching Zalo.exe triggers Electron's second-instance event which executes:
    # r.show(); r.setAlwaysOnTop(true); r.focus(); — waking Zalo directly from the Windows system tray!
    $isVis = ($script:bestHwnd -ne [IntPtr]::Zero) -and [ZaloNative]::IsWindowVisible($script:bestHwnd)
    if ((-not $isVis) -and $exePath) {
        Start-Process -FilePath $exePath
        for ($retry = 0; $retry -lt 10; $retry++) {
            Start-Sleep -Milliseconds 400
            $zaloProcs = Get-Process -Name "Zalo" -ErrorAction SilentlyContinue
            if ($zaloProcs) { $pids = $zaloProcs.Id }
            & $scanWin
            if ($script:bestHwnd -ne [IntPtr]::Zero -and [ZaloNative]::IsWindowVisible($script:bestHwnd)) {
                break
            }
        }
    }

    if ($script:bestHwnd -eq [IntPtr]::Zero) { return $null }

    if ($Focus) {
        Force-ForegroundWindow $script:bestHwnd
    }

    $el = [System.Windows.Automation.AutomationElement]::FromHandle($script:bestHwnd)
    $probe = $el.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
    if ($probe.Count -le 3) {
        Start-Sleep -Milliseconds 450
    }
    return @{
        hwnd = [int64]$script:bestHwnd
        hwnd_ptr = $script:bestHwnd
        title = $script:bestTitle
        pid = $script:bestPid
        element = $el
    }
}

function Find-ZaloCallWindows {
    $callProcs = Get-Process -Name "ZaloCall" -ErrorAction SilentlyContinue
    if (-not $callProcs) { return ,@() }
    $cpids = $callProcs.Id
    $script:callWins = @()
    $cb = [ZaloNative+EnumWindowsProc]{
        param($hWnd, $lParam)
        $wpid = [uint32]0
        [void][ZaloNative]::GetWindowThreadProcessId($hWnd, [ref]$wpid)
        if ($cpids -contains [int]$wpid) {
            if ([ZaloNative]::IsWindowVisible($hWnd)) {
                $tsb = New-Object System.Text.StringBuilder 256
                [void][ZaloNative]::GetWindowText($hWnd, $tsb, 256)
                $csb = New-Object System.Text.StringBuilder 256
                [void][ZaloNative]::GetClassName($hWnd, $csb, 256)
                $rc = New-Object ZaloNative+RECT
                [void][ZaloNative]::GetWindowRect($hWnd, [ref]$rc)
                if (($rc.Right - $rc.Left) -gt 100 -and ($rc.Bottom - $rc.Top) -gt 80) {
                    $script:callWins += @{
                        hwnd = [int64]$hWnd
                        hwnd_ptr = $hWnd
                        pid = [int]$wpid
                        title = $tsb.ToString()
                        class_name = $csb.ToString()
                        left = $rc.Left; top = $rc.Top
                        width = ($rc.Right - $rc.Left); height = ($rc.Bottom - $rc.Top)
                    }
                }
            }
        }
        return $true
    }
    [void][ZaloNative]::EnumWindows($cb, [IntPtr]::Zero)
    return ,$script:callWins
}

function Find-ById($rootEl, [string]$autoId) {
    if (-not $rootEl) { return $null }
    $cond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::AutomationIdProperty, $autoId)
    return $rootEl.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $cond)
}

function Get-SubtreeNodes($containerEl, $winRect, [int]$maxNodes = 450) {
    if (-not $containerEl) { return ,@() }
    $all = $containerEl.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
    $list = @()
    $limit = [Math]::Min($all.Count, $maxNodes)
    for ($i = 0; $i -lt $limit; $i++) {
        $e = $all[$i]
        try {
            $name = $e.Current.Name
            $ctype = $e.Current.ControlType.ProgrammaticName -replace '^ControlType\.', ''
            $aid = $e.Current.AutomationId
            $cls = $e.Current.ClassName
            $rect = $e.Current.BoundingRectangle
            if (-not $rect.IsEmpty -and $rect.Width -gt 0 -and $rect.Height -gt 0) {
                $cleanName = if ($name) { ($name -replace '\u00A0', ' ').Trim() } else { "" }
                if ($cleanName.Length -gt 0 -or $aid.Length -gt 0 -or $ctype -in @("Button", "Edit")) {
                    $list += @{
                        type = $ctype
                        name = $cleanName
                        id = if ($aid) { $aid } else { "" }
                        cls = if ($cls) { $cls } else { "" }
                        x = [int]($rect.Left - $winRect.Left)
                        y = [int]($rect.Top - $winRect.Top)
                        w = [int]$rect.Width
                        h = [int]$rect.Height
                        cx = [int]($rect.Left + ($rect.Width / 2))
                        cy = [int]($rect.Top + ($rect.Height / 2))
                        element = $e
                    }
                }
            }
        } catch {}
    }
    return ,$list
}

function Click-ScreenCoords([int]$cx, [int]$cy) {
    [void][ZaloNative]::SetCursorPos($cx, $cy)
    Start-Sleep -Milliseconds 65
    [ZaloNative]::mouse_event(0x0002, 0, 0, 0, [IntPtr]::Zero)
    Start-Sleep -Milliseconds 45
    [ZaloNative]::mouse_event(0x0004, 0, 0, 0, [IntPtr]::Zero)
    Start-Sleep -Milliseconds 220
}

function Click-ElementCenter($el) {
    if (-not $el) { return $false }
    $rect = $el.Current.BoundingRectangle
    if ($rect.IsEmpty -or $rect.Width -le 0 -or $rect.Height -le 0) { return $false }
    Click-ScreenCoords ([int]($rect.Left + ($rect.Width / 2))) ([int]($rect.Top + ($rect.Height / 2)))
    return $true
}

function Set-ClipboardUnicode([string]$text) {
    $sta = [powershell]::Create()
    [void]$sta.AddScript({
        param($t)
        Add-Type -AssemblyName System.Windows.Forms
        if ([string]::IsNullOrEmpty($t)) {
            [System.Windows.Forms.Clipboard]::Clear()
        } else {
            [System.Windows.Forms.Clipboard]::SetText($t)
        }
    }).AddArgument($text)
    $runspace = [runspacefactory]::CreateRunspace()
    $runspace.ApartmentState = "STA"
    $runspace.ThreadOptions = "ReuseThread"
    $runspace.Open()
    $sta.Runspace = $runspace
    [void]$sta.Invoke()
    $runspace.Close()
    $sta.Dispose()
}

function Paste-UnicodeText([string]$text) {
    Set-ClipboardUnicode $text
    Start-Sleep -Milliseconds 80
    [System.Windows.Forms.SendKeys]::SendWait("^v")
    Start-Sleep -Milliseconds 220
}

function Get-ElementValue($el) {
    if (-not $el) { return "" }
    try {
        $vp = $null
        if ($el.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$vp)) {
            return ([string]$vp.Current.Value).Trim()
        }
    } catch {}
    return ([string]$el.Current.Name).Trim()
}

function Get-ActiveChatState($winEl) {
    $winRect = $winEl.Current.BoundingRectangle
    $chatView = Find-ById $winEl "chatViewContainer"
    $headerTitle = ""
    $composerTarget = ""
    $draftText = ""
    $richInputEl = $null
    $backButtonNode = $null
    $headerBtnsEl = $null
    $headerBtnNodes = @()

    if ($chatView) {
        $headerEl = Find-ById $chatView "header"
        if ($headerEl) {
            $avaEl = Find-ById $headerEl "ava_chat_box_view"
            $avaRightX = if ($avaEl -and (-not $avaEl.Current.BoundingRectangle.IsEmpty)) {
                [int]($avaEl.Current.BoundingRectangle.Right - $winRect.Left)
            } else { 180 }

            $headerBtnsEl = Find-ById $headerEl "headerBtns"
            $btnsLeftX = if ($headerBtnsEl -and (-not $headerBtnsEl.Current.BoundingRectangle.IsEmpty)) {
                [int]($headerBtnsEl.Current.BoundingRectangle.Left - $winRect.Left)
            } else { [int]($winRect.Width - 180) }

            if ($headerBtnsEl) {
                $headerBtnNodes = Get-SubtreeNodes $headerBtnsEl $winRect 40
            }

            $hNodes = Get-SubtreeNodes $headerEl $winRect 90
            $texts = @()
            foreach ($n in $hNodes) {
                if ($n.x -lt $avaRightX -and ($n.cls -match "conv-back-btn" -or (Is-IconGlyph $n.name) -or $n.type -eq "Button")) {
                    if (-not $backButtonNode) { $backButtonNode = $n }
                } elseif ($n.type -eq "Text" -and $n.name.Length -gt 0 -and (-not (Is-IconGlyph $n.name)) -and $n.x -ge ($avaRightX - 10) -and $n.x -lt $btnsLeftX) {
                    $texts += $n
                }
            }
            # Title in #header sits at y ~ 65..85 with height h >= 29 (e.g. h=30..37), while subtitle "Truy cập 5 phút trước" sits below at y >= 100!
            if ($texts.Count -gt 0) {
                $bigTitle = @($texts | Where-Object { $_.y -le 98 -and $_.name -notmatch "Truy cập|phút trước|giờ trước|Vừa truy cập" } | Sort-Object y, x)
                $chosenSet = if ($bigTitle.Count -gt 0) { $bigTitle } else { @($texts | Sort-Object y, x) }
                $topY = $chosenSet[0].y
                $titleParts = @($chosenSet | Where-Object { [Math]::Abs($_.y - $topY) -le 10 } | ForEach-Object { $_.name })
                $headerTitle = (($titleParts -join " ") -replace '\s+', ' ').Trim()
            }
        }

        $inputContainer = Find-ById $chatView "chat-input-container-id"
        if ($inputContainer) {
            $inNodes = Get-SubtreeNodes $inputContainer $winRect 60
            foreach ($n in $inNodes) {
                if ($n.name -match "tin nhắn tới\s+(.+)$") {
                    $composerTarget = $Matches[1].Trim()
                }
            }
        }
        $richInputEl = Find-ById $chatView "richInput"
        if ($richInputEl) {
            $rNodes = Get-SubtreeNodes $richInputEl $winRect 35
            $draftParts = @($rNodes | Where-Object { $_.type -eq "Text" -and $_.name.Length -gt 0 -and (-not (Is-IconGlyph $_.name)) } | ForEach-Object { $_.name })
            $draftText = ($draftParts -join " ").Trim()
        }
    }

    $sidebarNav = Find-ById $winEl "sidebarNav"
    $navCls = if ($sidebarNav) { [string]$sidebarNav.Current.ClassName } else { "" }
    $isCompactShowChat = ($navCls -match "compact-mode") -and ($navCls -match "show-chat")

    return @{
        has_chat_view = ($null -ne $chatView)
        is_compact_show_chat = $isCompactShowChat
        sidebar_nav_cls = $navCls
        chat_view = $chatView
        header_title = $headerTitle
        composer_target = $composerTarget
        draft_text = $draftText
        rich_input = $richInputEl
        back_button = $backButtonNode
        header_btns_el = $headerBtnsEl
        header_btn_nodes = $headerBtnNodes
    }
}

function Score-ContactMatch([string]$candidate, [string]$query) {
    $cNorm = Remove-Diacritics $candidate
    $qNorm = Remove-Diacritics $query
    if ([string]::IsNullOrEmpty($cNorm) -or [string]::IsNullOrEmpty($qNorm)) { return 0 }
    if ($candidate.Trim() -eq $query.Trim()) { return 100 }
    if ($cNorm -eq $qNorm) { return 96 }
    if ($cNorm.StartsWith($qNorm + " ") -or $cNorm.EndsWith(" " + $qNorm)) { return 86 }
    if ($cNorm.StartsWith($qNorm)) { return 80 }
    if ($cNorm.Contains($qNorm)) { return 70 }
    # Token overlap score
    $qTokens = @($qNorm -split '\s+' | Where-Object { $_.Length -gt 0 })
    $cTokens = @($cNorm -split '\s+' | Where-Object { $_.Length -gt 0 })
    if ($qTokens.Count -gt 0) {
        $hits = 0
        foreach ($qt in $qTokens) {
            if ($cTokens -contains $qt) { $hits++ }
        }
        if ($hits -eq $qTokens.Count) { return 75 }
    }
    return 0
}

function Open-ContactDeterministic($zw, [string]$query, [bool]$openChat = $true) {
    $qNorm = Remove-Diacritics $query
    $winEl = $zw.element
    Force-ForegroundWindow $zw.hwnd_ptr
    $winRect = $winEl.Current.BoundingRectangle
    $state = Get-ActiveChatState $winEl

    # 1. FAST PATH: Check if exact contact is already open AND visible in chatViewContainer!
    # Note: In compact 1-column mode, when #sidebarNav does NOT have `show-chat`, #chatViewContainer is hidden in the background even though its DOM nodes still exist!
    $isCompactHiddenChat = ($state.sidebar_nav_cls -match "compact-mode") -and ($state.sidebar_nav_cls -notmatch "show-chat")
    $preScore = [Math]::Max((Score-ContactMatch $state.header_title $query), (Score-ContactMatch $state.composer_target $query))
    if ((-not $isCompactHiddenChat) -and ($preScore -ge 90)) {
        return @{
            found = $true
            already_open = $true
            opened = $true
            score = $preScore
            matched_contact = if ($state.header_title) { $state.header_title } else { $state.composer_target }
            candidates = @("ActiveChat(score=$preScore): $($state.header_title)")
            state = $state
        }
    }

    # 2. In compact 1-column mode (`#sidebarNav` has class `compact-mode show-chat`), click Back `<` to expose `#conversationList` and `#contact-search-input`!
    if ($state.is_compact_show_chat) {
        if ($state.back_button) {
            Click-ScreenCoords $state.back_button.cx $state.back_button.cy
            Start-Sleep -Milliseconds 480
        } else {
            [System.Windows.Forms.SendKeys]::SendWait("%1")
            Start-Sleep -Milliseconds 400
        }
    }

    # 2B. Close any open search overlay ("Đóng") first
    $winRect = $winEl.Current.BoundingRectangle
    $preTopNodes = Get-SubtreeNodes $winEl $winRect 90
    $closeSearchBtn = $preTopNodes | Where-Object { $_.y -ge 60 -and $_.y -le 125 -and $_.name -eq "Đóng" } | Select-Object -First 1
    if ($closeSearchBtn) {
        Click-ScreenCoords $closeSearchBtn.cx $closeSearchBtn.cy
        Start-Sleep -Milliseconds 350
    }

    # 2C. ULTRA-RELIABLE DIRECT LIST CHECK: Before even typing into search, check if target contact is already visible right in `#conversationList` (title nodes at x <= 340, h >= 30)!
    $convListPre = Find-ById $winEl "conversationList"
    if ($convListPre) {
        $clNodes = Get-SubtreeNodes $convListPre $winRect 180
        $directTitles = @($clNodes | Where-Object { $_.type -eq "Text" -and $_.h -ge 30 -and $_.x -le 340 -and $_.y -ge 190 -and $_.y -le ($winRect.Height - 50) })
        $bestDirect = $null
        foreach ($dt in $directTitles) {
            $dsc = Score-ContactMatch $dt.name $query
            if ($dsc -ge 90 -and ((-not $bestDirect) -or ($dsc -gt $bestDirect.score))) {
                $bestDirect = @{ text = $dt.name; score = $dsc; cx = $dt.cx; cy = ($dt.cy + 12) }
            }
        }
        if ($bestDirect) {
            $opened = $false
            if ($openChat) {
                Force-ForegroundWindow $zw.hwnd_ptr
                Click-ScreenCoords $bestDirect.cx $bestDirect.cy
                $opened = $true
                Start-Sleep -Milliseconds 700
            }
            $directAfterState = Get-ActiveChatState $winEl
            return @{
                found = $true
                already_open = $false
                opened = $opened
                score = $bestDirect.score
                matched_contact = $bestDirect.text
                candidates = @("DirectConversationList($($bestDirect.score) pts): $($bestDirect.text)")
                state = $directAfterState
            }
        }
    }

    # 3. Focus #contact-search-input deterministically (use Ctrl+F directly first, which Zalo binds to SearchController.focusSearchBox() regardless of scroll position!)
    for ($attempt = 1; $attempt -le 2; $attempt++) {
        Force-ForegroundWindow $zw.hwnd_ptr
        [System.Windows.Forms.SendKeys]::SendWait("^f")
        Start-Sleep -Milliseconds 320
        $searchInput = Find-ById $winEl "contact-search-input"
        if ($attempt -eq 2 -and $searchInput -and (-not $searchInput.Current.BoundingRectangle.IsEmpty)) {
            $sr = $searchInput.Current.BoundingRectangle
            Click-ScreenCoords ([int]($sr.Left + 95)) ([int]($sr.Top + ($sr.Height / 2)))
            Start-Sleep -Milliseconds 220
        }
        [System.Windows.Forms.SendKeys]::SendWait("^a")
        Start-Sleep -Milliseconds 70
        [System.Windows.Forms.SendKeys]::SendWait("{BACKSPACE}")
        Start-Sleep -Milliseconds 100
        Paste-UnicodeText $query
        Start-Sleep -Milliseconds 950

        $srCheck = Find-ById $winEl "searchResultList"
        if ($null -ne $srCheck) {
            break
        }
    }

    # 4. Click "Liên hệ" filter tab inside #searchResultList so message snippets NEVER pollute contact search!
    $winRect = $winEl.Current.BoundingRectangle
    $searchRoot = Find-ById $winEl "searchResultList"
    $tabSearchSource = if ($searchRoot) { Get-SubtreeNodes $searchRoot $winRect 60 } else { Get-SubtreeNodes $winEl $winRect 200 }
    $contactTab = $tabSearchSource | Where-Object {
        $_.y -ge 120 -and $_.y -le 195 -and (Remove-Diacritics $_.name) -eq "lien he"
    } | Select-Object -First 1
    if ($contactTab) {
        Click-ScreenCoords $contactTab.cx $contactTab.cy
        Start-Sleep -Milliseconds 550
    }

    # 5. Query #global_search_list (inside #searchResultList) directly — discovered from live DOM audit!
    $searchContainer = Find-ById $winEl "global_search_list"
    if (-not $searchContainer) {
        $searchContainer = Find-ById $winEl "searchResultList"
    }
    if (-not $searchContainer) {
        $searchContainer = Find-ById $winEl "recent-search-list"
    }

    $sNodes = Get-SubtreeNodes $searchContainer $winRect 260
    $msgCutoffY = 99999
    foreach ($sn in $sNodes) {
        if ((Remove-Diacritics $sn.name) -match "^tin nhan\s*\(") {
            $msgCutoffY = $sn.y
            break
        }
    }

    $ignoreLabels = @("lien he", "tat ca", "tin nhan", "file", "ca nhan", "nhom", "tim gan day", "tim kiem gan day", "chinh sua", "grid", "(", ")")
    $validNodes = @($sNodes | Where-Object {
        $_.type -eq "Text" -and $_.y -lt $msgCutoffY -and $_.name.Length -gt 0 -and (-not (Is-IconGlyph $_.name)) -and ($ignoreLabels -notcontains (Remove-Diacritics $_.name)) -and ($_.name -notmatch '^\d+$')
    } | Sort-Object y, x)

    # Group split highlighted spans on the same horizontal row (tolerance +/- 10px)
    $rows = @()
    foreach ($vn in $validNodes) {
        $added = $false
        for ($r = 0; $r -lt $rows.Count; $r++) {
            if ([Math]::Abs($rows[$r].y - $vn.y) -le 10) {
                $rows[$r].nodes += $vn
                $added = $true
                break
            }
        }
        if (-not $added) {
            $rows += @{ y = $vn.y; nodes = @($vn) }
        }
    }

    $candidates = @()
    $bestMatch = $null

    # First check explicit friend-item-* / recent-item-* Group cards inside #global_search_list / #recent-search-list (exact clickable row boxes!)
    $itemCards = @($sNodes | Where-Object { $_.type -eq "Group" -and ($_.id -match "^(friend-item-|recent-item-|group-item-)" -or $_.cls -match "conv-item") } | Sort-Object y)
    foreach ($card in $itemCards) {
        if ($card.y -ge $msgCutoffY) { continue }
        $cardBottom = $card.y + $card.h
        $innerTexts = @($sNodes | Where-Object {
            $_.type -eq "Text" -and $_.y -ge $card.y -and $_.y -le $cardBottom -and $_.name.Length -gt 0 -and (-not (Is-IconGlyph $_.name)) -and ($_.name -notmatch '^\d{1,2}/\d{1,2}(/\d{2,4})?$')
        } | Sort-Object y, x)
        if ($innerTexts.Count -gt 0) {
            $firstRowY = $innerTexts[0].y
            $titleSpans = @($innerTexts | Where-Object { [Math]::Abs($_.y - $firstRowY) -le 10 } | Sort-Object x | ForEach-Object { $_.name })
            $joined = (($titleSpans -join " ") -replace '\s+', ' ').Trim()
            $sc = Score-ContactMatch $joined $query
            if ($sc -gt 0) {
                $candidates += "[$sc pts Card=$($card.id) @y=$($card.y)] $joined"
                if ((-not $bestMatch) -or ($sc -gt $bestMatch.score)) {
                    # Click safe left-middle of card (x = card.left + 160, y = card.cy) well away from right-side hover call/more buttons!
                    $cardLeftScreen = [int]($winRect.Left + $card.x + 150)
                    $bestMatch = @{
                        text = $joined
                        score = $sc
                        cx = $cardLeftScreen
                        cy = $card.cy
                    }
                }
            }
        }
    }

    # Fallback row grouping if no friend-item-* cards matched
    if (-not $bestMatch) {
        foreach ($row in $rows) {
            $ordered = @($row.nodes | Sort-Object x)
            $nameParts = @($ordered | Where-Object { $_.name -notmatch '^\d{1,2}/\d{1,2}(/\d{2,4})?$' } | ForEach-Object { $_.name })
            $joined = (($nameParts -join " ") -replace '\s+', ' ').Trim()
            $sc = Score-ContactMatch $joined $query
            if ($sc -gt 0) {
                $candidates += "[$sc pts @y=$($row.y)] $joined"
                if ((-not $bestMatch) -or ($sc -gt $bestMatch.score)) {
                    $bestMatch = @{
                        text = $joined
                        score = $sc
                        cx = $ordered[0].cx
                        cy = $ordered[0].cy
                    }
                }
            }
        }
    }

    $opened = $false
    if ($openChat -and $bestMatch -and $bestMatch.score -ge 70) {
        Force-ForegroundWindow $zw.hwnd_ptr
        Click-ScreenCoords $bestMatch.cx $bestMatch.cy
        $opened = $true
        Start-Sleep -Milliseconds 850

        $afterState = Get-ActiveChatState $winEl
        $verifyScore = [Math]::Max((Score-ContactMatch $afterState.header_title $query), (Score-ContactMatch $afterState.composer_target $query))
        if ($verifyScore -lt 70) {
            # Fallback: click avatar area of the card (card.left + 55)
            Click-ScreenCoords ($bestMatch.cx - 95) $bestMatch.cy
            Start-Sleep -Milliseconds 750
            $afterState = Get-ActiveChatState $winEl
        }
    } else {
        $afterState = Get-ActiveChatState $winEl
    }

    return @{
        found = (($null -ne $bestMatch) -and ($bestMatch.score -ge 70))
        already_open = $false
        opened = $opened
        score = if ($bestMatch) { $bestMatch.score } else { 0 }
        matched_contact = if ($bestMatch) { $bestMatch.text } else { "" }
        candidates = $candidates
        state = $afterState
    }
}

try {
    $params = $PayloadJson | ConvertFrom-Json
    if ($null -ne $params.restore_focus) {
        $script:shouldRestoreFocus = [bool]$params.restore_focus
    }
    $deskName = Get-DesktopName

    if ($Action -eq "status") {
        $focus = if ($null -ne $params.focus_window) { [bool]$params.focus_window } else { $true }
        $zw = Ensure-ZaloWindow -Focus $focus
        if (-not $zw) {
            Emit-Json @{
                ok = $false
                desktop_name = $deskName
                error = "Không tìm thấy hoặc không thể tự mở Zalo Desktop trên '$deskName'."
            }
        }
        $rect = $zw.element.Current.BoundingRectangle
        $state = Get-ActiveChatState $zw.element
        $callWins = Find-ZaloCallWindows
        Emit-Json @{
            ok = $true
            desktop_name = $deskName
            hwnd = $zw.hwnd
            pid = $zw.pid
            window_title = $zw.title
            active_chat_header = $state.header_title
            active_composer_target = $state.composer_target
            current_draft = $state.draft_text
            active_call_windows = $callWins.Count
            bounds = @{ left = [int]$rect.Left; top = [int]$rect.Top; width = [int]$rect.Width; height = [int]$rect.Height }
        }
    }

    if ($Action -eq "scan_unread") {
        $zw = Ensure-ZaloWindow -Focus $true
        if (-not $zw) {
            Emit-Json @{ ok = $false; error = "Không thể mở Zalo Desktop." }
        }
        $winEl = $zw.element
        $winRect = $winEl.Current.BoundingRectangle
        $state = Get-ActiveChatState $winEl

        # If in compact 1-column chat view (`compact-mode show-chat`), click Back `<` so `#conversationList` is actually on top, then restore chat if needed
        if ($state.is_compact_show_chat -and $state.back_button) {
            Click-ScreenCoords $state.back_button.cx $state.back_button.cy
            Start-Sleep -Milliseconds 480
        }
        $convList = Find-ById $winEl "conversationList"

        # Close search box if active ("Đóng") so full recent conversationList is visible
        $topNodes = Get-SubtreeNodes $winEl $winRect 120
        $closeSearchBtn = $topNodes | Where-Object { $_.y -ge 60 -and $_.y -le 125 -and $_.name -eq "Đóng" } | Select-Object -First 1
        if ($closeSearchBtn) {
            Click-ScreenCoords $closeSearchBtn.cx $closeSearchBtn.cy
            Start-Sleep -Milliseconds 400
            $convList = Find-ById $winEl "conversationList"
        }

        $cNodes = Get-SubtreeNodes $convList $winRect 400
        # From UIA tree inspection of Zalo ReactVirtualized conversationList:
        # Every conversation title Text node sits at x ~ 225..240 with height h >= 31 (h=32), while timestamps have h=25 and message previews have h=29!
        $textNodes = @($cNodes | Where-Object { $_.type -eq "Text" -and $_.name.Length -gt 0 -and (-not (Is-IconGlyph $_.name)) -and $_.y -ge 190 } | Sort-Object y, x)
        $titleAnchors = @($textNodes | Where-Object { $_.h -ge 31 -and $_.x -le 320 -and $_.name -notin @("Ưu tiên", "Khác", "Phân loại", "grid") } | Sort-Object y)

        $summaries = @()
        $maxThreads = if ($params.max_threads) { [int]$params.max_threads } else { 15 }
        for ($idx = 0; $idx -lt [Math]::Min($titleAnchors.Count, $maxThreads); $idx++) {
            $anchor = $titleAnchors[$idx]
            $nextY = if (($idx + 1) -lt $titleAnchors.Count) { $titleAnchors[$idx + 1].y - 6 } else { $anchor.y + 95 }
            $rowNodes = @($textNodes | Where-Object { $_.y -ge ($anchor.y - 4) -and $_.y -lt $nextY })
            $previewNodes = @($rowNodes | Where-Object { $_.y -gt ($anchor.y + 12) -and $_.x -lt 860 } | Sort-Object x)
            $timeNodes = @($rowNodes | Where-Object { [Math]::Abs($_.y - $anchor.y) -le 10 -and $_.x -gt 700 } | Sort-Object x)
            $badgeNodes = @($rowNodes | Where-Object { $_.y -gt ($anchor.y + 12) -and $_.x -ge 860 -and ($_.name -match '^[1-9]\d*\+?$' -or $_.name -eq "N") })

            $timeStr = (($timeNodes | ForEach-Object { $_.name }) -join " ").Trim()
            $prevStr = (($previewNodes | ForEach-Object { $_.name }) -join " " -replace '\s+', ' ').Trim()
            $summaries += @{
                contact_or_group = $anchor.name
                last_time = $timeStr
                preview = $prevStr
                has_unread_indicator = ($badgeNodes.Count -gt 0)
            }
        }

        Emit-Json @{
            ok = $true
            active_header = $state.header_title
            thread_count = $summaries.Count
            threads = $summaries
        }
    }

    if ($Action -eq "inspect_ui") {
        $maxEl = if ($params.max_elements) { [int]$params.max_elements } else { 160 }
        $zw = Ensure-ZaloWindow -Focus $true
        if (-not $zw) {
            Emit-Json @{ ok = $false; desktop_name = $deskName; error = "Không tìm thấy cửa sổ Zalo Desktop." }
        }
        $rect = $zw.element.Current.BoundingRectangle
        $nodes = Get-SubtreeNodes $zw.element $rect $maxEl
        $clean = @($nodes | ForEach-Object {
            @{ type = $_.type; name = $_.name; id = $_.id; cls = $_.cls; x = $_.x; y = $_.y; w = $_.w; h = $_.h }
        })
        Emit-Json @{
            ok = $true
            desktop_name = $deskName
            window_title = $zw.title
            element_count = $clean.Count
            elements = $clean
        }
    }

    if ($Action -eq "find_contact") {
        $query = [string]$params.query
        $openChat = if ($null -ne $params.open_chat) { [bool]$params.open_chat } else { $true }
        $zw = Ensure-ZaloWindow -Focus $true
        if (-not $zw) {
            Emit-Json @{ ok = $false; error = "Không thể mở Zalo Desktop." }
        }
        $res = Open-ContactDeterministic $zw $query $openChat
        Emit-Json @{
            ok = $res.found
            query = $query
            match_score = $res.score
            already_open = $res.already_open
            opened_chat = $res.opened
            matched_contact = $res.matched_contact
            candidates = $res.candidates
            active_header = $res.state.header_title
            composer_target = $res.state.composer_target
        }
    }

    if ($Action -eq "read_messages") {
        $contact = [string]$params.contact
        $limit = if ($params.limit) { [int]$params.limit } else { 25 }
        $zw = Ensure-ZaloWindow -Focus $true
        if (-not $zw) {
            Emit-Json @{ ok = $false; error = "Không thể mở Zalo Desktop." }
        }

        if (-not [string]::IsNullOrWhiteSpace($contact)) {
            $sel = Open-ContactDeterministic $zw $contact $true
            if (-not $sel.found) {
                Emit-Json @{ ok = $false; error = "Không tìm thấy liên hệ '$contact'."; candidates = $sel.candidates }
            }
            $state = $sel.state
        } else {
            $state = Get-ActiveChatState $zw.element
        }

        $winRect = $zw.element.Current.BoundingRectangle
        $msgView = if ($state.chat_view) { Find-ById $state.chat_view "messageView" } else { Find-ById $zw.element "messageView" }
        $msgNodes = Get-SubtreeNodes $msgView $winRect 550

        $reactionTokens = @("/-strong", "/-heart", ":>", ":o", ":-(", ":-((", ":-h", "Jump to 0 newest messages")
        $messages = @()
        if ($msgView) {
            $mvRect = $msgView.Current.BoundingRectangle
            $midX = [int](($mvRect.Left - $winRect.Left) + ($mvRect.Width * 0.35))
            foreach ($mn in $msgNodes) {
                if ($mn.type -eq "Text" -and $mn.name.Length -gt 0 -and (-not (Is-IconGlyph $mn.name)) -and ($reactionTokens -notcontains $mn.name)) {
                    $side = if ($mn.x -ge $midX) { "Bạn/Nhãn" } else { "Đối phương" }
                    $messages += "[$side @y=$($mn.y)] $($mn.name)"
                }
            }
        }
        if ($messages.Count -gt $limit) {
            $messages = $messages[($messages.Count - $limit)..($messages.Count - 1)]
        }

        Emit-Json @{
            ok = $true
            active_header = $state.header_title
            composer_target = $state.composer_target
            current_draft = $state.draft_text
            messages = $messages
        }
    }

    if ($Action -eq "send_message") {
        $recipient = [string]$params.recipient
        $message = [string]$params.message
        $zw = Ensure-ZaloWindow -Focus $true
        if (-not $zw) {
            Emit-Json @{ ok = $false; error = "Không thể tự mở Zalo Desktop." }
        }

        $sel = Open-ContactDeterministic $zw $recipient $true
        if (-not $sel.found) {
            Emit-Json @{
                ok = $false
                candidates = $sel.candidates
                error = "Không tìm thấy liên hệ '$recipient' trong danh bạ Zalo Desktop. Đã hủy thao tác để không gửi nhầm."
            }
        }

        $state = $sel.state
        $hScore = Score-ContactMatch $state.header_title $recipient
        $cScore = Score-ContactMatch $state.composer_target $recipient
        $bestVerifyScore = [Math]::Max($hScore, $cScore)

        if ($bestVerifyScore -lt 70) {
            Emit-Json @{
                ok = $false
                verified_header = $state.header_title
                composer_target = $state.composer_target
                error = "CHỐT CHẶN AN TOÀN KÉP: Khung chat hiện tại (Header='$($state.header_title)', Ô nhập='$($state.composer_target)') KHÔNG khớp với '$recipient' (score=$bestVerifyScore). Đã khóa gửi tin!"
            }
        }
        if ($state.header_title.Length -gt 0 -and $hScore -lt 70) {
            Emit-Json @{
                ok = $false
                verified_header = $state.header_title
                composer_target = $state.composer_target
                error = "CHỐT CHẶN HEADER: Header ghi '$($state.header_title)', không khớp '$recipient'. Đã khóa gửi tin!"
            }
        }
        if ($state.composer_target.Length -gt 0 -and $cScore -lt 70) {
            Emit-Json @{
                ok = $false
                verified_header = $state.header_title
                composer_target = $state.composer_target
                error = "CHỐT CHẶN Ô NHẬP TIN: Ô nhập ghi 'tin nhắn tới $($state.composer_target)', không khớp '$recipient'. Đã khóa gửi tin!"
            }
        }
        if (-not $state.rich_input) {
            Emit-Json @{
                ok = $false
                verified_header = $state.header_title
                error = "Không tìm thấy ô nhập #richInput trong khung chat '$($state.header_title)'."
            }
        }

        # Clear any leftover draft in #richInput, paste cleanly preserving Shift+Enter line breaks, and send Enter!
        Force-ForegroundWindow $zw.hwnd_ptr
        [void](Click-ElementCenter $state.rich_input)
        Start-Sleep -Milliseconds 120
        [System.Windows.Forms.SendKeys]::SendWait("^a")
        Start-Sleep -Milliseconds 60
        [System.Windows.Forms.SendKeys]::SendWait("{BACKSPACE}")
        Start-Sleep -Milliseconds 100

        $linesToPaste = @($message -split "\r?\n")
        if ($linesToPaste.Count -gt 1) {
            for ($li = 0; $li -lt $linesToPaste.Count; $li++) {
                $lnText = $linesToPaste[$li]
                if ($lnText.Length -gt 0) {
                    Set-ClipboardUnicode $lnText
                    Start-Sleep -Milliseconds 45
                    [System.Windows.Forms.SendKeys]::SendWait("^v")
                    Start-Sleep -Milliseconds 85
                }
                if ($li -lt ($linesToPaste.Count - 1)) {
                    [System.Windows.Forms.SendKeys]::SendWait("+{ENTER}")
                    Start-Sleep -Milliseconds 55
                }
            }
        } else {
            Paste-UnicodeText $message
        }
        Start-Sleep -Milliseconds 180
        [System.Windows.Forms.SendKeys]::SendWait("{ENTER}")
        Start-Sleep -Milliseconds 550

        # Post-send verification: confirm #richInput is now empty (meaning Zalo dispatched the message)
        $postState = Get-ActiveChatState $zw.element
        $sentClean = ($postState.draft_text.Length -eq 0) -or ($postState.draft_text -match "^Nhập @")

        Emit-Json @{
            ok = $true
            verified_dispatched = $sentClean
            match_score = $sel.score
            already_open = $sel.already_open
            recipient = $recipient
            matched_contact = $sel.matched_contact
            verified_header = $state.header_title
            verified_composer_target = $state.composer_target
            sent_message = $message
            timestamp = (Get-Date).ToString("o")
        }
    }

    if ($Action -eq "start_call") {
        $recipient = [string]$params.recipient
        $callMode = if ($params.mode -eq "video") { "video" } else { "audio" }
        $zw = Ensure-ZaloWindow -Focus $true
        if (-not $zw) {
            Emit-Json @{ ok = $false; error = "Không thể mở Zalo Desktop." }
        }

        $sel = Open-ContactDeterministic $zw $recipient $true
        if (-not $sel.found) {
            Emit-Json @{ ok = $false; error = "Không tìm thấy liên hệ '$recipient' để gọi." }
        }

        $state = $sel.state
        $hScore = Score-ContactMatch $state.header_title $recipient
        $cScore = Score-ContactMatch $state.composer_target $recipient
        $bestCallVerify = [Math]::Max($hScore, $cScore)
        if ($bestCallVerify -lt 75) {
            Emit-Json @{
                ok = $false
                verified_header = $state.header_title
                composer_target = $state.composer_target
                error = "Khung chat hiện tại (Header='$($state.header_title)', Ô nhập='$($state.composer_target)') không khớp '$recipient'. Hủy gọi!"
            }
        }

        $headerEl = if ($state.chat_view) { Find-ById $state.chat_view "header" } else { Find-ById $zw.element "header" }
        $btnRoot = if ($state.header_btns_el) { $state.header_btns_el } else { $headerEl }
        if (-not $btnRoot) {
            Emit-Json @{ ok = $false; error = "Không tìm thấy thanh #header trên khung chat." }
        }

        # From live UIA inspection of Phân Thân chat header:
        # Right-side action icons inside #header sit at x >= (winW - 280), y ~ 65..110, ordered left-to-right:
        #   [\uEC90] = Audio Call (Gọi thoại)
        #   [\uEBF1] = Video Call (Gọi video)
        #   [\uECAE] = Search in chat
        #   [\uECAC] = Conversation info sidebar
        $winRect = $zw.element.Current.BoundingRectangle
        $btnNodes = Get-SubtreeNodes $btnRoot $winRect 80

        $targetBtn = $null
        foreach ($bn in $btnNodes) {
            $nNorm = Remove-Diacritics $bn.name
            if ($callMode -eq "video" -and ($bn.name -eq [string][char]0xEBF1 -or $nNorm -match "video")) {
                $targetBtn = $bn; break
            }
            if ($callMode -eq "audio" -and ($bn.name -eq [string][char]0xEC90 -or ($nNorm -match "thoai|voice|goi" -and $nNorm -notmatch "video"))) {
                $targetBtn = $bn; break
            }
        }

        # Fallback by right-aligned header icon slots (x > winRect.Width * 0.55)
        if (-not $targetBtn) {
            $iconSlots = @($btnNodes | Where-Object { $_.x -gt ($winRect.Width * 0.55) -and $_.w -ge 20 -and $_.w -le 52 -and $_.h -ge 20 -and $_.h -le 52 } | Sort-Object x)
            $uniqueSlots = @()
            foreach ($sl in $iconSlots) {
                if ($uniqueSlots.Count -eq 0 -or ([Math]::Abs($uniqueSlots[$uniqueSlots.Count - 1].x - $sl.x) -gt 14)) {
                    $uniqueSlots += $sl
                }
            }
            if ($uniqueSlots.Count -ge 4) {
                $offset = if ($uniqueSlots.Count -ge 5) { 1 } else { 0 }
                $slotIdx = if ($callMode -eq "video") { $offset + 1 } else { $offset }
                $targetBtn = $uniqueSlots[$slotIdx]
            }
        }

        if (-not $targetBtn) {
            Emit-Json @{
                ok = $false
                verified_header = $state.header_title
                error = "Không tìm thấy nút gọi '$callMode' trong #headerBtns (Liên hệ này có thể chưa kết bạn hoặc là tài khoản OA/Cloud)."
            }
        }

        Click-ScreenCoords $targetBtn.cx $targetBtn.cy
        Start-Sleep -Seconds 2
        $callWins = Find-ZaloCallWindows

        Emit-Json @{
            ok = $true
            call_mode = $callMode
            recipient = $recipient
            verified_header = $state.header_title
            clicked_coords = @{ x = $targetBtn.cx; y = $targetBtn.cy }
            zalo_call_windows = $callWins
        }
    }

    if ($Action -eq "call_control") {
        $subCmd = [string]$params.command # status | speak | capture_frame | hangup
        $callWins = Find-ZaloCallWindows

        if ($subCmd -eq "status") {
            Emit-Json @{
                ok = $true
                in_call = ($callWins.Count -gt 0)
                zalo_call_windows = $callWins
            }
        }

        if ($subCmd -eq "answer") {
            if ($callWins.Count -eq 0) {
                Emit-Json @{ ok = $false; in_call = $false; error = "Không thấy cửa sổ cuộc gọi đến ZaloCall." }
            }
            $cw = $callWins[0]
            Force-ForegroundWindow $cw.hwnd_ptr
            $cEl = [System.Windows.Automation.AutomationElement]::FromHandle($cw.hwnd_ptr)
            $cRect = $cEl.Current.BoundingRectangle
            $cNodes = Get-SubtreeNodes $cEl $cRect 80
            $acceptBtn = $cNodes | Where-Object {
                $n = Remove-Diacritics $_.name
                $n -match "tra loi|chap nhan|nghe may|answer|accept"
            } | Select-Object -First 1
            if ($acceptBtn) {
                Click-ScreenCoords $acceptBtn.cx $acceptBtn.cy
            } else {
                # Fallback: green answer button on right half of incoming call popup (per Zalo-dich-nguoc incoming.js geometry)
                Click-ScreenCoords ([int]($cw.left + $cw.width * 0.68)) ([int]($cw.top + $cw.height * 0.72))
            }
            Start-Sleep -Milliseconds 600
            Emit-Json @{
                ok = $true
                answered = $true
                window = $cw.title
                zalo_call_windows = (Find-ZaloCallWindows)
            }
        }

        if ($subCmd -eq "speak") {
            $textToSpeak = [string]$params.text
            $synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
            $synth.Rate = if ($params.rate) { [int]$params.rate } else { 0 }
            $synth.SetOutputToDefaultAudioDevice()
            $synth.Speak($textToSpeak)
            $synth.Dispose()
            Emit-Json @{
                ok = $true
                spoken_text = $textToSpeak
                in_call = ($callWins.Count -gt 0)
            }
        }

        if ($subCmd -eq "capture_frame") {
            $outPath = [string]$params.output_path
            if ([string]::IsNullOrWhiteSpace($outPath)) {
                $outPath = Join-Path $env:TEMP "zalo_call_frame.jpg"
            }
            if ($callWins.Count -gt 0) {
                $cw = $callWins[0]
                Force-ForegroundWindow $cw.hwnd_ptr
                $bmp = New-Object System.Drawing.Bitmap $cw.width, $cw.height
                $g = [System.Drawing.Graphics]::FromImage($bmp)
                $g.CopyFromScreen($cw.left, $cw.top, 0, 0, $bmp.Size)
                $bmp.Save($outPath, [System.Drawing.Imaging.ImageFormat]::Jpeg)
                $g.Dispose()
                $bmp.Dispose()
                Emit-Json @{ ok = $true; source = "ZaloCallWindow"; path = $outPath; width = $cw.width; height = $cw.height }
            } else {
                $zw = Ensure-ZaloWindow -Focus $true
                if (-not $zw) { Emit-Json @{ ok = $false; error = "Không có cửa sổ ZaloCall hay Zalo." } }
                $r = $zw.element.Current.BoundingRectangle
                $bmp = New-Object System.Drawing.Bitmap ([int]$r.Width), ([int]$r.Height)
                $g = [System.Drawing.Graphics]::FromImage($bmp)
                $g.CopyFromScreen([int]$r.Left, [int]$r.Top, 0, 0, $bmp.Size)
                $bmp.Save($outPath, [System.Drawing.Imaging.ImageFormat]::Jpeg)
                $g.Dispose()
                $bmp.Dispose()
                Emit-Json @{ ok = $true; source = "ZaloMainWindow"; path = $outPath; width = [int]$r.Width; height = [int]$r.Height }
            }
        }

        if ($subCmd -eq "hangup") {
            if ($callWins.Count -gt 0) {
                foreach ($cw in $callWins) {
                    # Close ZaloCall Qt5 active call window cleanly
                    $proc = Get-Process -Id $cw.pid -ErrorAction SilentlyContinue
                    if ($proc) { [void]$proc.CloseMainWindow() }
                }
                Start-Sleep -Milliseconds 600
            }
            Emit-Json @{ ok = $true; ended_windows = $callWins.Count }
        }
    }

    Emit-Json @{ ok = $false; error = "Unknown helper action: $Action" }
} catch {
    Emit-Json @{
        ok = $false
        error = $_.Exception.Message
        stack = $_.ScriptStackTrace
    }
}
