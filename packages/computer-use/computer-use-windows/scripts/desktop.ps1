# Windows desktop automation engine for the FustAI Harness "computer" mode.
#
# ASCII only: Windows PowerShell 5.1 reads BOM-less files as ANSI.
#
# Two transports (see ../PROTOCOL.md):
#   one-shot: -RequestFile <json> -ResponseFile <json>          (v1 compatible, fallback)
#   daemon:   -Serve                                            (persistent, one request per line)
#             stdin:  <base64 UTF-8 JSON request>\n
#             stdout: ready <version> <pid> <startupMs>   once
#                     done <id> / fail <id>               per request
#             the result JSON is written to request.responseFile (UTF-8, no BOM).
#
# Every action always returns a JSON object: { ok:true, ... } or { ok:false, error, action }.
param(
  [string]$RequestFile,
  [string]$ResponseFile,
  [switch]$Serve
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$script:EngineVersion = 2
$script:UiaLoaded = $false
$script:DrawingLoaded = $false

# ---------------------------------------------------------------------------
# Native C# (P/Invoke). Kept in one string so it can be compiled once and then
# cached as a DLL for every later engine start.
# ---------------------------------------------------------------------------
$script:CsSource = @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public class WinInfo {
    public long Hwnd;
    public string Title;
    public string ClassName;
    public int Pid;
    public string Process;
    public int X;
    public int Y;
    public int W;
    public int H;
    public bool Focused;
}

public static class Native {
    [StructLayout(LayoutKind.Sequential)]
    public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }

    [StructLayout(LayoutKind.Sequential)]
    public struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }

    [StructLayout(LayoutKind.Sequential)]
    public struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }

    [StructLayout(LayoutKind.Sequential)]
    public struct HARDWAREINPUT { public uint uMsg; public ushort wParamL; public ushort wParamH; }

    [StructLayout(LayoutKind.Explicit)]
    public struct InputUnion {
        [FieldOffset(0)] public MOUSEINPUT mi;
        [FieldOffset(0)] public KEYBDINPUT ki;
        [FieldOffset(0)] public HARDWAREINPUT hi;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct INPUT { public uint type; public InputUnion U; }

    public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

    [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc cb, IntPtr lParam);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr h);
    [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder sb, int max);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowTextLength(IntPtr h);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr h, StringBuilder sb, int max);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
    [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr h);
    [DllImport("user32.dll")] public static extern IntPtr SetActiveWindow(IntPtr h);
    [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
    [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] public static extern void mouse_event(uint flags, int dx, int dy, int data, UIntPtr extra);
    [DllImport("user32.dll")] public static extern int GetSystemMetrics(int index);
    [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
    [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);
    [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint msg, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll")] public static extern int SetProcessDpiAwarenessContext(IntPtr value);
    [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] public static extern short VkKeyScan(char ch);
    [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr hdc, uint flags);
    [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
    [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);
    [DllImport("user32.dll")] public static extern uint SendInput(uint count, INPUT[] inputs, int size);

    const uint INPUT_KEYBOARD = 1;
    const uint KEYEVENTF_KEYUP = 0x0002;
    const uint KEYEVENTF_UNICODE = 0x0004;
    const uint MOUSEEVENTF_LEFTDOWN = 0x0002;
    const uint MOUSEEVENTF_LEFTUP = 0x0004;
    const uint MOUSEEVENTF_RIGHTDOWN = 0x0008;
    const uint MOUSEEVENTF_RIGHTUP = 0x0010;
    const uint MOUSEEVENTF_MIDDLEDOWN = 0x0020;
    const uint MOUSEEVENTF_MIDDLEUP = 0x0040;
    const uint MOUSEEVENTF_WHEEL = 0x0800;

    static Dictionary<int, string> _procCache = new Dictionary<int, string>();
    static DateTime _procCacheStamp = DateTime.MinValue;

    public static void ClearProcessCache() { _procCache.Clear(); _procCacheStamp = DateTime.MinValue; }

    // Resolving a process name costs ~1-2 ms each, which dominates a window scan.
    // Names are cached for a few seconds: pid reuse inside that window is not a
    // realistic risk, and callers that do not need names never pay for them.
    static string ProcessNameOf(int pid) {
        if ((DateTime.UtcNow - _procCacheStamp).TotalSeconds > 5.0) {
            _procCache.Clear();
            _procCacheStamp = DateTime.UtcNow;
        }
        string name;
        if (_procCache.TryGetValue(pid, out name)) return name;
        try { name = Process.GetProcessById(pid).ProcessName; } catch { name = ""; }
        _procCache[pid] = name;
        return name;
    }

    public static WinInfo Describe(IntPtr h, IntPtr foreground, bool withProcess) {
        try {
            WinInfo info = new WinInfo();
            info.Hwnd = h.ToInt64();
            StringBuilder sb = new StringBuilder(512);
            GetWindowText(h, sb, sb.Capacity);
            info.Title = sb.ToString();
            StringBuilder cn = new StringBuilder(256);
            GetClassName(h, cn, cn.Capacity);
            info.ClassName = cn.ToString();
            uint pid;
            GetWindowThreadProcessId(h, out pid);
            info.Pid = (int)pid;
            info.Process = withProcess ? ProcessNameOf((int)pid) : "";
            RECT r;
            if (GetWindowRect(h, out r)) {
                info.X = r.Left;
                info.Y = r.Top;
                info.W = r.Right - r.Left;
                info.H = r.Bottom - r.Top;
            }
            info.Focused = (h == foreground);
            return info;
        } catch {
            return null;
        }
    }

    public static WinInfo DescribeHandle(long hwnd) {
        return Describe(new IntPtr(hwnd), GetForegroundWindow(), true);
    }

    public static WinInfo[] AllWindows() { return AllWindows(true); }

    public static WinInfo[] AllWindowsLite() { return AllWindows(false); }

    static WinInfo[] AllWindows(bool withProcess) {
        List<WinInfo> list = new List<WinInfo>();
        IntPtr foreground = GetForegroundWindow();
        EnumWindows(delegate(IntPtr h, IntPtr l) {
            if (!IsWindowVisible(h)) return true;
            int len = GetWindowTextLength(h);
            if (len <= 0) return true;
            WinInfo info = Describe(h, foreground, withProcess);
            if (info != null && info.Title != null && info.Title.Trim().Length > 0) list.Add(info);
            return true;
        }, IntPtr.Zero);
        return list.ToArray();
    }

    public static WinInfo Find(string target) {
        if (target == null || target.Trim().Length == 0) return null;
        WinInfo[] matches = Matches(target);
        if (matches.Length == 0) return null;
        return matches[0];
    }

    // Scoring is public so launch can look for a window that did not exist before the
    // launch: single-instance apps open a new window inside an already running process,
    // so a pid match alone is not enough.
    public static int Score(WinInfo w, string t, bool withProcess) {
        if (t.Length == 0) return 1;
        int score = 0;
        if (string.Equals(w.Title, t, StringComparison.OrdinalIgnoreCase)) score = 100;
        else if (w.Title != null && w.Title.IndexOf(t, StringComparison.OrdinalIgnoreCase) >= 0) {
            score = 60;
            // A title that starts or ends with the target names this very window, while an
            // unrelated window merely mentioning it (an editor tab) only contains it.
            if (w.Title.StartsWith(t, StringComparison.OrdinalIgnoreCase)) score = 85;
            else if (w.Title.EndsWith(t, StringComparison.OrdinalIgnoreCase)) score = 75;
        }
        else if (!string.IsNullOrEmpty(w.ClassName) && w.ClassName.IndexOf(t, StringComparison.OrdinalIgnoreCase) >= 0) score = 20;
        if (score == 0 && withProcess) {
            if (!string.IsNullOrEmpty(w.Process) && string.Equals(w.Process, t, StringComparison.OrdinalIgnoreCase)) score = 50;
            else if (!string.IsNullOrEmpty(w.Process) && w.Process.IndexOf(t, StringComparison.OrdinalIgnoreCase) >= 0) score = 40;
        }
        return score;
    }

    static WinInfo[] Ranked(WinInfo[] all, string t, bool withProcess) {
        List<WinInfo> scored = new List<WinInfo>();
        List<int> scores = new List<int>();
        for (int i = 0; i < all.Length; i++) {
            WinInfo w = all[i];
            int score = Score(w, t, withProcess);
            if (score <= 0) continue;
            // Visibility is only a tie-breaker: a window whose title merely contains the
            // target (a document tab in another app) must not outrank a minimized window
            // whose title ends with it. Focus itself restores a minimized window.
            bool minimized = (w.X <= -30000 || w.Y <= -30000);
            int key = score + (minimized ? 0 : 5);
            // When two windows carry the same title, the focused one is almost always the
            // one the caller means.
            if (w.Focused) key += 2;
            int at = 0;
            while (at < scores.Count && scores[at] >= key) at++;
            scores.Insert(at, key);
            scored.Insert(at, w);
        }
        return scored.ToArray();
    }

    public static WinInfo[] Matches(string target) {
        string t = (target == null ? "" : target.Trim());
        // Title and class matching needs no process names; only pay for those when
        // the cheap pass found nothing.
        WinInfo[] ranked = Ranked(AllWindowsLite(), t, false);
        if (ranked.Length > 0) return ranked;
        return Ranked(AllWindows(), t, true);
    }

    public static bool Alive(long hwnd) { return IsWindow(new IntPtr(hwnd)); }

    public static bool Focus(long hwnd) {
        IntPtr h = new IntPtr(hwnd);
        if (!IsWindow(h)) return false;
        if (IsIconic(h)) ShowWindow(h, 9);
        for (int attempt = 0; attempt < 2; attempt++) {
            IntPtr foreground = GetForegroundWindow();
            if (foreground == h) {
                BringWindowToTop(h);
                return true;
            }
            uint fgPid;
            uint fgThread = GetWindowThreadProcessId(foreground, out fgPid);
            uint myThread = GetCurrentThreadId();
            bool attached = false;
            if (fgThread != myThread) {
                try { attached = AttachThreadInput(fgThread, myThread, true); } catch { attached = false; }
            }
            try {
                BringWindowToTop(h);
                SetForegroundWindow(h);
                SetActiveWindow(h);
            } finally {
                if (attached) { try { AttachThreadInput(fgThread, myThread, false); } catch { } }
            }
            Thread.Sleep(25);
            if (GetForegroundWindow() == h) return true;
            // The foreground lock refuses a background thread; a synthetic ALT tap
            // makes the shell treat this thread as the recent input owner.
            keybd_event(0x12, 0, 0, UIntPtr.Zero);
            Thread.Sleep(15);
            keybd_event(0x12, 0, 0x0002, UIntPtr.Zero);
            Thread.Sleep(20);
        }
        return (GetForegroundWindow() == h);
    }

    public static void SetWindowState(long hwnd, int command) {
        ShowWindow(new IntPtr(hwnd), command);
    }

    public static void CloseWindow(long hwnd) {
        PostMessage(new IntPtr(hwnd), 0x0010, IntPtr.Zero, IntPtr.Zero);
    }

    public static void Click(int x, int y, int button, int count) {
        SetCursorPos(x, y);
        Thread.Sleep(15);
        uint down = MOUSEEVENTF_LEFTDOWN;
        uint up = MOUSEEVENTF_LEFTUP;
        if (button == 2) { down = MOUSEEVENTF_RIGHTDOWN; up = MOUSEEVENTF_RIGHTUP; }
        else if (button == 3) { down = MOUSEEVENTF_MIDDLEDOWN; up = MOUSEEVENTF_MIDDLEUP; }
        int n = count < 1 ? 1 : count;
        for (int i = 0; i < n; i++) {
            mouse_event(down, 0, 0, 0, UIntPtr.Zero);
            Thread.Sleep(15);
            mouse_event(up, 0, 0, 0, UIntPtr.Zero);
            if (i < n - 1) Thread.Sleep(60);
        }
    }

    public static void Scroll(int x, int y, int lines) {
        SetCursorPos(x, y);
        Thread.Sleep(15);
        int data = -lines * 120;
        mouse_event(MOUSEEVENTF_WHEEL, 0, 0, data, UIntPtr.Zero);
    }

    public static void Drag(int x1, int y1, int x2, int y2) {
        SetCursorPos(x1, y1);
        Thread.Sleep(60);
        mouse_event(MOUSEEVENTF_LEFTDOWN, 0, 0, 0, UIntPtr.Zero);
        int steps = 24;
        for (int i = 1; i <= steps; i++) {
            int x = x1 + (x2 - x1) * i / steps;
            int y = y1 + (y2 - y1) * i / steps;
            SetCursorPos(x, y);
            Thread.Sleep(12);
        }
        Thread.Sleep(50);
        mouse_event(MOUSEEVENTF_LEFTUP, 0, 0, 0, UIntPtr.Zero);
    }

    static void Send(INPUT input) {
        INPUT[] batch = new INPUT[] { input };
        SendInput(1, batch, Marshal.SizeOf(typeof(INPUT)));
    }

    public static void KeyEvent(ushort vk, bool down) {
        INPUT input = new INPUT();
        input.type = INPUT_KEYBOARD;
        input.U.ki.wVk = vk;
        input.U.ki.wScan = 0;
        input.U.ki.dwFlags = down ? 0u : KEYEVENTF_KEYUP;
        Send(input);
    }

    public static void Chord(int[] modifiers, int vk) {
        for (int i = 0; i < modifiers.Length; i++) {
            KeyEvent((ushort)modifiers[i], true);
            Thread.Sleep(10);
        }
        KeyEvent((ushort)vk, true);
        Thread.Sleep(12);
        KeyEvent((ushort)vk, false);
        for (int i = modifiers.Length - 1; i >= 0; i--) {
            Thread.Sleep(10);
            KeyEvent((ushort)modifiers[i], false);
        }
    }

    public static void TypeText(string text) {
        if (text == null) return;
        for (int i = 0; i < text.Length; i++) {
            char c = text[i];
            if (c == '\r') continue;
            if (c == '\n') { Chord(new int[0], 0x0D); Thread.Sleep(15); continue; }
            INPUT down = new INPUT();
            down.type = INPUT_KEYBOARD;
            down.U.ki.wVk = 0;
            down.U.ki.wScan = c;
            down.U.ki.dwFlags = KEYEVENTF_UNICODE;
            Send(down);
            INPUT up = new INPUT();
            up.type = INPUT_KEYBOARD;
            up.U.ki.wVk = 0;
            up.U.ki.wScan = c;
            up.U.ki.dwFlags = KEYEVENTF_UNICODE | KEYEVENTF_KEYUP;
            Send(up);
            if (c == ' ' || c == ',' || c == '.') Thread.Sleep(2);
        }
    }

    public static int VkOfChar(char c) {
        short scan = VkKeyScan(c);
        return scan & 0xFF;
    }

    // UIA's flat FindAll result carries no parent links, so the visual nesting depth is
    // derived from the bounding rectangles: a node is one level deeper than every
    // rectangle that strictly contains it. Cheap, deterministic and good enough to
    // indent the tree for the model.
    public static int[] RectDepths(int[] xs, int[] ys, int[] ws, int[] hs) {
        int n = xs.Length;
        int[] depth = new int[n];
        for (int i = 0; i < n; i++) {
            if (ws[i] <= 0 || hs[i] <= 0) { depth[i] = 0; continue; }
            long area = (long)ws[i] * (long)hs[i];
            int count = 0;
            for (int j = 0; j < n; j++) {
                if (i == j || ws[j] <= 0 || hs[j] <= 0) continue;
                long other = (long)ws[j] * (long)hs[j];
                if (other <= area) continue;
                if (xs[j] <= xs[i] && ys[j] <= ys[i] && xs[j] + ws[j] >= xs[i] + ws[i] && ys[j] + hs[j] >= ys[i] + hs[i]) count++;
            }
            depth[i] = count;
        }
        return depth;
    }

    public static string ScreenRect() {
        int x = GetSystemMetrics(76);
        int y = GetSystemMetrics(77);
        int w = GetSystemMetrics(78);
        int h = GetSystemMetrics(79);
        return x + "," + y + "," + w + "," + h;
    }
}
'@

# ---------------------------------------------------------------------------
# engine bootstrap
# ---------------------------------------------------------------------------
function Initialize-Native {
  $cacheDir = Join-Path $env:TEMP 'dsh-computer'
  if (-not (Test-Path -LiteralPath $cacheDir)) {
    New-Item -ItemType Directory -Path $cacheDir -Force | Out-Null
  }
  $hash = ''
  try {
    $md5 = [System.Security.Cryptography.MD5]::Create()
    $bytes = $md5.ComputeHash([System.Text.Encoding]::UTF8.GetBytes($script:CsSource))
    $hash = ([System.BitConverter]::ToString($bytes)).Replace('-', '').Substring(0, 16)
  } catch { $hash = '' }
  $dll = ''
  if ($hash) { $dll = Join-Path $cacheDir ('native-' + $hash + '.dll') }
  $loaded = $false
  if ($dll -and (Test-Path -LiteralPath $dll)) {
    try { Add-Type -Path $dll; $loaded = $true } catch { $loaded = $false }
  }
  if (-not $loaded) {
    $tmp = ''
    if ($dll) { $tmp = $dll + '.' + $PID + '.tmp' }
    if ($tmp) {
      try {
        Add-Type -TypeDefinition $script:CsSource -Language CSharp -OutputAssembly $tmp -OutputType Library
        Add-Type -Path $tmp
        $loaded = $true
        try { Move-Item -LiteralPath $tmp -Destination $dll -Force } catch { try { Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue } catch { } }
      } catch {
        $loaded = $false
        try { Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue } catch { }
      }
    }
    if (-not $loaded) { Add-Type -TypeDefinition $script:CsSource -Language CSharp }
  }
  try { [void][Native]::SetProcessDpiAwarenessContext([IntPtr](-4)) }
  catch { try { [void][Native]::SetProcessDPIAware() } catch { } }
  try {
    Get-ChildItem -LiteralPath $cacheDir -Filter 'native-*.dll*' -ErrorAction SilentlyContinue |
      Where-Object { $_.LastWriteTime -lt (Get-Date).AddDays(-30) } |
      Remove-Item -Force -ErrorAction SilentlyContinue
  } catch { }
}

function Ensure-Uia {
  if ($script:UiaLoaded) { return }
  Add-Type -AssemblyName UIAutomationClient
  Add-Type -AssemblyName UIAutomationTypes
  $script:UiaLoaded = $true
}

function Ensure-Drawing {
  if ($script:DrawingLoaded) { return }
  Add-Type -AssemblyName System.Drawing
  $script:DrawingLoaded = $true
}

function Write-ResultFile([string]$path, $value) {
  $json = ConvertTo-Json -InputObject $value -Depth 14 -Compress
  [System.IO.File]::WriteAllText($path, $json, (New-Object System.Text.UTF8Encoding($false)))
}

function Get-ProcessNameById($id) {
  try { return (Get-Process -Id $id -ErrorAction Stop).ProcessName } catch { return '' }
}

function Get-WinInfoObject($w) {
  if ($null -eq $w) { return $null }
  $procName = $w.Process
  if (-not $procName -and $w.Pid -gt 0) { $procName = Get-ProcessNameById $w.Pid }
  return [ordered]@{
    hwnd    = [string]$w.Hwnd
    title   = $w.Title
    class   = $w.ClassName
    pid     = $w.Pid
    process = $procName
    x       = $w.X
    y       = $w.Y
    width   = $w.W
    height  = $w.H
    focused = $w.Focused
  }
}

function Get-TargetWindow([string]$title, $hwnd) {
  if ($null -ne $hwnd -and "$hwnd" -ne '') {
    $handle = 0
    try { $handle = [long]$hwnd } catch { $handle = 0 }
    if ($handle -gt 0 -and [Native]::Alive($handle)) {
      $w = [Native]::DescribeHandle($handle)
      if ($w) { return $w }
    }
  }
  if ([string]::IsNullOrWhiteSpace($title)) { return $null }
  return [Native]::Find($title)
}

# Launch must return the window that the launch itself created. Matching by pid alone
# breaks for single-instance apps (Notepad opens a new window inside the already running
# process) and matching by title alone can return an older window with the same title, so
# compare the window set before and after the launch and prefer a brand-new window.
function Wait-ForNewWindow([string]$match, [int]$timeoutMs, [int]$targetPid, $before) {
  $deadline = (Get-Date).AddMilliseconds($timeoutMs)
  while ((Get-Date) -lt $deadline) {
    $windows = [Native]::AllWindowsLite()
    foreach ($w in $windows) {
      if ($before.ContainsKey([string]$w.Hwnd)) { continue }
      if ($targetPid -gt 0 -and $w.Pid -eq $targetPid) { return $w }
    }
    if ($match) {
      $best = $null
      $bestScore = 0
      foreach ($w in $windows) {
        if ($before.ContainsKey([string]$w.Hwnd)) { continue }
        $score = [Native]::Score($w, $match, $true)
        if ($w.X -le -30000 -or $w.Y -le -30000) { $score = [int]($score / 2) }
        if ($score -gt $bestScore) { $bestScore = $score; $best = $w }
      }
      if ($best) { return $best }
    }
    Start-Sleep -Milliseconds 80
  }
  return $null
}

# ---------------------------------------------------------------------------
# screenshot
# ---------------------------------------------------------------------------
function Test-BlankBitmap($bmp) {
  $first = $bmp.GetPixel(2, 2)
  $samples = 0
  $same = 0
  for ($gx = 0; $gx -lt 6; $gx++) {
    for ($gy = 0; $gy -lt 6; $gy++) {
      $px = [int](($bmp.Width - 1) * ($gx + 0.5) / 6)
      $py = [int](($bmp.Height - 1) * ($gy + 0.5) / 6)
      $px2 = [math]::Max(0, [math]::Min($bmp.Width - 1, $px))
      $py2 = [math]::Max(0, [math]::Min($bmp.Height - 1, $py))
      $p = $bmp.GetPixel($px2, $py2)
      $samples++
      if ($p.R -eq $first.R -and $p.G -eq $first.G -and $p.B -eq $first.B) { $same++ }
    }
  }
  $nearlyUniform = ($same -ge [int]($samples * 0.97))
  return ($nearlyUniform -and $first.R -lt 12 -and $first.G -lt 12 -and $first.B -lt 12)
}

function Get-JpegEncoder {
  $codec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' } | Select-Object -First 1
  $parameters = New-Object System.Drawing.Imaging.EncoderParameters(1)
  $parameters.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter([System.Drawing.Imaging.Encoder]::Quality, [long]82)
  return @{ codec = $codec; parameters = $parameters }
}

function Invoke-Capture([string]$windowTitle, [string]$path, [int]$maxWidth, [string]$method, [int]$settleMs, [string]$format, $hwnd) {
  Ensure-Drawing
  if ($maxWidth -lt 0) { $maxWidth = 0 }
  if ($null -eq $format -or $format -eq '') { $format = 'png' }
  $sx = [Native]::GetSystemMetrics(76)
  $sy = [Native]::GetSystemMetrics(77)
  $sw = [Native]::GetSystemMetrics(78)
  $sh = [Native]::GetSystemMetrics(79)
  $captureX = $sx
  $captureY = $sy
  $captureW = $sw
  $captureH = $sh
  $winInfo = $null
  $win = $null
  if ($windowTitle -or $hwnd) {
    $win = Get-TargetWindow $windowTitle $hwnd
    if (-not $win) { throw ("no visible window matches '" + $windowTitle + "'") }
    [void][Native]::Focus($win.Hwnd)
    if ($settleMs -gt 0) { Start-Sleep -Milliseconds $settleMs }
    $win = [Native]::DescribeHandle($win.Hwnd)
    $winInfo = $win
    $captureX = $win.X
    $captureY = $win.Y
    $captureW = [math]::Max(1, $win.W)
    $captureH = [math]::Max(1, $win.H)
  }
  $left = [math]::Max($sx, $captureX)
  $top = [math]::Max($sy, $captureY)
  $right = [math]::Min($sx + $sw, $captureX + $captureW)
  $bottom = [math]::Min($sy + $sh, $captureY + $captureH)
  if ($right -le $left -or $bottom -le $top) { throw 'the window is outside the visible desktop area' }
  $captureW = $right - $left
  $captureH = $bottom - $top

  $bmp = $null
  $usedMethod = 'screen'
  if ($winInfo -and $method -ne 'screen' -and $captureW -eq $winInfo.W -and $captureH -eq $winInfo.H) {
    $probe = $null
    try {
      $probe = [System.Drawing.Bitmap]::new($captureW, $captureH)
      $probeGraphics = [System.Drawing.Graphics]::FromImage($probe)
      $hdc = $probeGraphics.GetHdc()
      $printed = $false
      try { $printed = [Native]::PrintWindow([IntPtr]([long]$winInfo.Hwnd), $hdc, 2) } catch { $printed = $false }
      $probeGraphics.ReleaseHdc($hdc)
      $probeGraphics.Dispose()
      if ($printed -and -not (Test-BlankBitmap $probe)) {
        $bmp = $probe
        $usedMethod = 'printwindow'
      }
    } catch { }
    if (-not $bmp -and $probe) { $probe.Dispose() }
  }
  if (-not $bmp) {
    $bmp = [System.Drawing.Bitmap]::new($captureW, $captureH)
    $graphics = [System.Drawing.Graphics]::FromImage($bmp)
    $graphics.CopyFromScreen($left, $top, 0, 0, ([System.Drawing.Size]::new($captureW, $captureH)))
    $graphics.Dispose()
    $usedMethod = 'screen'
  }

  $final = $bmp
  if ($maxWidth -gt 0 -and $captureW -gt $maxWidth) {
    $newW = $maxWidth
    $newH = [int]([math]::Round($captureH * ($maxWidth / $captureW)))
    $scaled = [System.Drawing.Bitmap]::new($newW, $newH)
    $g2 = [System.Drawing.Graphics]::FromImage($scaled)
    $g2.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $g2.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
    $g2.DrawImage($bmp, 0, 0, $newW, $newH)
    $g2.Dispose()
    $bmp.Dispose()
    $final = $scaled
  }

  if ([string]::IsNullOrWhiteSpace($path)) {
    $dir = Join-Path $env:TEMP 'dsh-computer'
    if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
    $ext = 'png'
    if ($format -eq 'jpeg' -or $format -eq 'jpg') { $ext = 'jpg' }
    $path = Join-Path $dir ('screen-' + (Get-Date).ToString('yyyyMMdd-HHmmss-fff') + '.' + $ext)
  } else {
    $parent = Split-Path -Parent $path
    if ($parent -and -not (Test-Path -LiteralPath $parent)) { New-Item -ItemType Directory -Path $parent -Force | Out-Null }
  }

  if ($format -eq 'jpeg' -or $format -eq 'jpg') {
    $enc = Get-JpegEncoder
    $final.Save($path, $enc.codec, $enc.parameters)
    $enc.parameters.Dispose()
  } else {
    $final.Save($path, [System.Drawing.Imaging.ImageFormat]::Png)
  }
  $bytes = 0
  try { $bytes = (Get-Item -LiteralPath $path).Length } catch { }
  $result = [ordered]@{
    ok     = $true
    path   = $path
    method = $usedMethod
    format = $format
    width  = $final.Width
    height = $final.Height
    scaled = ($final.Width -ne $captureW)
    bytes  = $bytes
    screen = [ordered]@{ x = $left; y = $top; width = $captureW; height = $captureH }
    window = (Get-WinInfoObject $win)
  }
  $final.Dispose()
  return $result
}

# ---------------------------------------------------------------------------
# UI Automation tree
# ---------------------------------------------------------------------------
function Get-UiaCacheRequest {
  $cache = New-Object System.Windows.Automation.CacheRequest
  foreach ($p in @(
      [System.Windows.Automation.AutomationElement]::NameProperty,
      [System.Windows.Automation.AutomationElement]::AutomationIdProperty,
      [System.Windows.Automation.AutomationElement]::ClassNameProperty,
      [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
      [System.Windows.Automation.AutomationElement]::BoundingRectangleProperty,
      [System.Windows.Automation.AutomationElement]::IsOffscreenProperty
    )) {
    $cache.Add($p)
  }
  $cache.TreeFilter = [System.Windows.Automation.Automation]::ControlViewCondition
  return $cache
}

# Patterns are a role-based hint, not a live probe: probing every node through
# GetSupportedPatterns costs one cross-process call per node and dominates the
# tree walk. A ref click still tries the real patterns and falls back to a
# coordinate click, so the hint being optimistic is harmless.
function Get-RolePatterns([string]$role) {
  if ($role -eq 'Button') { return @('Invoke') }
  if ($role -eq 'SplitButton') { return @('Invoke', 'ExpandCollapse') }
  if ($role -eq 'Hyperlink') { return @('Invoke') }
  if ($role -eq 'MenuItem') { return @('Invoke') }
  if ($role -eq 'CheckBox') { return @('Toggle') }
  if ($role -eq 'RadioButton') { return @('Toggle') }
  if ($role -eq 'ComboBox') { return @('ExpandCollapse') }
  if ($role -eq 'TabItem') { return @('SelectionItem') }
  if ($role -eq 'ListItem') { return @('SelectionItem') }
  if ($role -eq 'TreeItem') { return @('SelectionItem') }
  if ($role -eq 'DataItem') { return @('SelectionItem') }
  if ($role -eq 'Edit') { return @('Value') }
  if ($role -eq 'Spinner') { return @('Value') }
  if ($role -eq 'Document') { return @('Text') }
  if ($role -eq 'Slider') { return @('RangeValue') }
  return @()
}

function Get-UiTreeData([string]$windowTitle, [int]$maxNodes, [int]$maxDepth, [int]$offset, [string]$filter, [int]$pageNodes, $hwnd) {
  Ensure-Uia
  $target = $windowTitle
  if (-not $target -and -not $hwnd) { throw 'computer_ui requires a window title or hwnd' }
  $w = Get-TargetWindow $target $hwnd
  if (-not $w) { throw ("no visible window matches '" + $target + "'") }
  [void][Native]::Focus($w.Hwnd)
  Start-Sleep -Milliseconds 40
  $w = [Native]::DescribeHandle($w.Hwnd)
  $winEl = $null
  try { $winEl = [System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]([long]$w.Hwnd)) } catch { }
  if (-not $winEl) { throw ("UI Automation cannot see the window '" + $w.Title + "' (elevated or protected window?)") }

  if ($maxNodes -lt 1) { $maxNodes = 1 }
  if ($maxNodes -gt 400) { $maxNodes = 400 }
  # Depth is geometric (see RectDepths), so it runs deeper than the old UIA walk: a
  # Chromium/Electron window nests its content ~13 levels down. Keep the default loose and
  # let the node cap do the guarding, otherwise the useful controls get filtered out.
  if ($maxDepth -lt 1) { $maxDepth = 30 }
  if ($offset -lt 0) { $offset = 0 }
  if (-not $filter) { $filter = 'all' }
  $interactiveRoles = @('Button', 'Edit', 'Document', 'ComboBox', 'CheckBox', 'RadioButton', 'MenuItem', 'ListItem', 'TabItem', 'TreeItem', 'Hyperlink', 'Slider', 'Spinner', 'SplitButton', 'DataItem')

  # Bulk read: with a CacheRequest active, FindAll returns the whole subtree with every
  # requested property already filled in, so the tree costs one cross-process call instead
  # of one call per node per property. (Elements obtained through TreeWalker carry no cached
  # data in this environment, which is why the walk is flat here.)
  # Depth is not part of that flat result, so it is derived geometrically from the bounding
  # rectangles: a node is one level deeper than every rectangle that strictly contains it.
  $nodeLimit = 800
  $truncated = $false
  $roles = New-Object System.Collections.ArrayList
  $names = New-Object System.Collections.ArrayList
  $ids = New-Object System.Collections.ArrayList
  $classes = New-Object System.Collections.ArrayList
  $xs = New-Object System.Collections.ArrayList
  $ys = New-Object System.Collections.ArrayList
  $ws = New-Object System.Collections.ArrayList
  $hs = New-Object System.Collections.ArrayList
  $offs = New-Object System.Collections.ArrayList
  $cache = $null
  $walkMs = 0
  $sw = [System.Diagnostics.Stopwatch]::StartNew()
  try {
    $cache = Get-UiaCacheRequest
    $cache.Push()
    $elements = New-Object System.Collections.ArrayList
    try { $rootInfo = $winEl.Cached } catch { $rootInfo = $null }
    if ($rootInfo) { [void]$elements.Add($rootInfo) }
    $found = $null
    try { $found = $winEl.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Automation]::ControlViewCondition) } catch { $found = $null }
    if ($found) {
      foreach ($el in $found) {
        if ($elements.Count -ge $nodeLimit) { $truncated = $true; break }
        $ci = $null
        try { $ci = $el.Cached } catch { $ci = $null }
        if ($ci) { [void]$elements.Add($ci) }
      }
    }
    foreach ($info in $elements) {
      $role = 'Unknown'
      $name = ''
      $automationId = ''
      $className = ''
      $off = $false
      $nx = 0; $ny = 0; $nw = 0; $nh = 0
      try { $role = ($info.ControlType.ProgrammaticName -replace '^ControlType\.', '') } catch { }
      try { $name = [string]$info.Name; if ($name.Length -gt 160) { $name = $name.Substring(0, 160) } } catch { }
      try { $automationId = [string]$info.AutomationId } catch { }
      try { $className = [string]$info.ClassName } catch { }
      try { $off = [bool]$info.IsOffscreen } catch { }
      try {
        $rect = $info.BoundingRectangle
        if (-not $rect.IsEmpty) {
          $nx = [int]$rect.X
          $ny = [int]$rect.Y
          $nw = [int]$rect.Width
          $nh = [int]$rect.Height
        }
      } catch { }
      [void]$roles.Add($role)
      [void]$names.Add($name)
      [void]$ids.Add($automationId)
      [void]$classes.Add($className)
      [void]$xs.Add($nx)
      [void]$ys.Add($ny)
      [void]$ws.Add($nw)
      [void]$hs.Add($nh)
      [void]$offs.Add($off)
    }
  } finally {
    if ($cache) { try { $cache.Pop() } catch { } }
    $sw.Stop()
    $walkMs = [int]$sw.ElapsedMilliseconds
  }

  $count = $roles.Count
  $depthOf = @()
  if ($count -gt 1) {
    try {
      $depthOf = [Native]::RectDepths([int[]]$xs.ToArray(), [int[]]$ys.ToArray(), [int[]]$ws.ToArray(), [int[]]$hs.ToArray())
    } catch { $depthOf = @() }
  }

  $all = New-Object System.Collections.ArrayList
  for ($i = 0; $i -lt $count; $i++) {
    $depth = 0
    if ($i -gt 0 -and $i -lt $depthOf.Length) { $depth = [int]$depthOf[$i] }
    if ($depth -gt $maxDepth) { continue }
    $role = [string]$roles[$i]
    if ($filter -eq 'interactive' -and -not ($interactiveRoles -contains $role)) { continue }
    [void]$all.Add([ordered]@{
        ref   = ('e' + $all.Count)
        depth = $depth
        role  = $role
        name  = [string]$names[$i]
        id    = [string]$ids[$i]
        class = [string]$classes[$i]
        x     = [int]$xs[$i]
        y     = [int]$ys[$i]
        w     = [int]$ws[$i]
        h     = [int]$hs[$i]
        off   = [bool]$offs[$i]
        pat   = @(Get-RolePatterns $role)
      })
  }

  $total = $all.Count
  $hint = $null
  if ($total -le 4) {
    $hint = 'This window exposes almost no UI Automation data (usually a custom-drawn, Qt, Electron or browser surface). Use computer_screenshot together with computer_input (xPct/yPct window-relative percentages, or keyboard shortcuts via kind=key) instead of refs.'
  }
  $page = $maxNodes
  if ($pageNodes -gt 0) { $page = $pageNodes }
  $selected = New-Object System.Collections.ArrayList
  for ($i = $offset; $i -lt [math]::Min($total, $offset + $page); $i++) { [void]$selected.Add($all[$i]) }
  $nextOffset = $null
  if (($offset + $selected.Count) -lt $total) { $nextOffset = $offset + $selected.Count }

  return [ordered]@{
    ok         = $true
    window     = (Get-WinInfoObject $w)
    filter     = $filter
    total      = $total
    returned   = $selected.Count
    offset     = $offset
    nextOffset = $nextOffset
    nodes      = @($selected)
    hint       = $hint
    walkMs     = $walkMs
    allNodes   = $all
  }
}

function Save-UiState([string]$stateFile, $winInfo, $nodes) {
  if (-not $stateFile) { return }
  $winObject = [ordered]@{ pid = $winInfo.pid; hwnd = [string]$winInfo.hwnd; title = $winInfo.title; x = $winInfo.x; y = $winInfo.y; w = $winInfo.width; h = $winInfo.height }
  $store = [ordered]@{}
  foreach ($node in $nodes) {
    $store[$node.ref] = [ordered]@{
      name         = $node.name
      automationId = $node.id
      controlType  = $node.role
      className    = $node.class
      x            = $node.x
      y            = $node.y
      w            = $node.w
      h            = $node.h
      pat          = @($node.pat)
    }
  }
  $state = [ordered]@{ window = $winObject; nodes = $store }
  $parent = Split-Path -Parent $stateFile
  if ($parent -and -not (Test-Path -LiteralPath $parent)) { New-Item -ItemType Directory -Path $parent -Force | Out-Null }
  [System.IO.File]::WriteAllText($stateFile, (ConvertTo-Json -InputObject $state -Depth 10 -Compress), (New-Object System.Text.UTF8Encoding($false)))
}

# ---------------------------------------------------------------------------
# input
# ---------------------------------------------------------------------------
function New-InputContext($state, [string]$windowTitle, $hwnd) {
  $ctx = @{ state = $state; window = $null; winEl = $null; title = $null }
  $resolved = $null
  if ($windowTitle -or $hwnd) {
    $resolved = Get-TargetWindow $windowTitle $hwnd
  } elseif ($state -and $state.window) {
    $stateHwnd = $state.window.hwnd
    if (-not $stateHwnd) { $stateHwnd = $null }
    $resolved = Get-TargetWindow ([string]$state.window.title) $stateHwnd
  }
  if ($resolved) {
    [void][Native]::Focus($resolved.Hwnd)
    Start-Sleep -Milliseconds 30
    $resolved = [Native]::DescribeHandle($resolved.Hwnd)
    $ctx.window = $resolved
    $ctx.title = $resolved.Title
  }
  return $ctx
}

function Update-InputContext($ctx, [string]$windowTitle, $hwnd) {
  if (-not $windowTitle -and -not $hwnd) { return }
  if ($ctx.title -and $windowTitle -and ($ctx.title -ieq $windowTitle)) { return }
  $w = Get-TargetWindow $windowTitle $hwnd
  if (-not $w) { throw ("no visible window matches '" + $windowTitle + "'") }
  [void][Native]::Focus($w.Hwnd)
  Start-Sleep -Milliseconds 30
  $w = [Native]::DescribeHandle($w.Hwnd)
  $ctx.window = $w
  $ctx.title = $w.Title
  $ctx.winEl = $null
}

function Get-InputWinElement($ctx) {
  if ($ctx.winEl) { return $ctx.winEl }
  if (-not $ctx.window) { return $null }
  Ensure-Uia
  try { $ctx.winEl = [System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]([long]$ctx.window.Hwnd)) } catch { $ctx.winEl = $null }
  return $ctx.winEl
}

function Get-PointForElement($el) {
  try {
    $p = $el.GetClickablePoint()
    return @{ x = [int]$p.X; y = [int]$p.Y }
  } catch { }
  try {
    $r = $el.Current.BoundingRectangle
    if (-not $r.IsEmpty) { return @{ x = [int]($r.X + $r.Width / 2); y = [int]($r.Y + $r.Height / 2) } }
  } catch { }
  return $null
}

function Find-MatchedElement($windowElement, $nodeMatcher) {
  if (-not $windowElement -or -not $nodeMatcher) { return $null }
  Ensure-Uia
  $aid = [string]$nodeMatcher.automationId
  $nm = [string]$nodeMatcher.name
  if (-not $aid -and -not $nm) { return $null }
  $condition = $null
  try {
    if ($aid) {
      $condition = [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::AutomationIdProperty, $aid)
    } elseif ($nm.Length -le 160) {
      $condition = [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::NameProperty, $nm)
    }
  } catch { return $null }
  if (-not $condition) { return $null }
  try {
    $found = $windowElement.FindAll([System.Windows.Automation.TreeScope]::Descendants, $condition)
  } catch { return $null }
  if ($found.Count -eq 0) { return $null }
  if ($found.Count -eq 1) { return $found[0] }
  $wantRole = [string]$nodeMatcher.controlType
  $cx = [double]$nodeMatcher.x + ([double]$nodeMatcher.w / 2)
  $cy = [double]$nodeMatcher.y + ([double]$nodeMatcher.h / 2)
  $best = $null
  $bestDistance = [double]::MaxValue
  foreach ($candidate in $found) {
    $cur = $candidate.Current
    $role = ($cur.ControlType.ProgrammaticName -replace '^ControlType\.', '')
    if ($wantRole -and $role -ne $wantRole) { continue }
    $r = $cur.BoundingRectangle
    $distance = 1000000
    if (-not $r.IsEmpty) { $distance = [math]::Abs(($r.X + $r.Width / 2) - $cx) + [math]::Abs(($r.Y + $r.Height / 2) - $cy) }
    if ($distance -lt $bestDistance) { $bestDistance = $distance; $best = $candidate }
  }
  if (-not $best) { $best = $found[0] }
  return $best
}

function Invoke-DefaultAction($el) {
  if (-not $el) { return $null }
  try { ([System.Windows.Automation.InvokePattern]$el.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern)).Invoke(); return 'invoke' } catch { }
  try { ([System.Windows.Automation.TogglePattern]$el.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern)).Toggle(); return 'toggle' } catch { }
  try { ([System.Windows.Automation.SelectionItemPattern]$el.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern)).Select(); return 'select' } catch { }
  try { ([System.Windows.Automation.ExpandCollapsePattern]$el.GetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern)).Expand(); return 'expand' } catch { }
  return $null
}

function Get-PointFromPercent($pctX, $pctY, $ctx) {
  if ($null -eq $pctX -or $null -eq $pctY) { return $null }
  if (-not $ctx.window) { return $null }
  if ($ctx.window.X -le -30000 -or $ctx.window.Y -le -30000) {
    throw ('window "' + $ctx.window.Title + '" is minimized; restore it with the computer_window tool (operation=restore) before using percentage coordinates')
  }
  return @{
    x = [int]($ctx.window.X + ($ctx.window.W * ([double]$pctX / 100.0)))
    y = [int]($ctx.window.Y + ($ctx.window.H * ([double]$pctY / 100.0)))
  }
}

function Get-PointFromRef($matcher, $ctx) {
  if (-not $matcher) { return $null }
  $x = [double]$matcher.x + ([double]$matcher.w / 2)
  $y = [double]$matcher.y + ([double]$matcher.h / 2)
  $state = $ctx.state
  if ($state -and $state.window -and $ctx.window) {
    if ($null -ne $state.window.x -and $null -ne $state.window.y) {
      $x += ($ctx.window.X - [int]$state.window.x)
      $y += ($ctx.window.Y - [int]$state.window.y)
    }
  }
  return @{ x = [int]$x; y = [int]$y }
}

function Get-VkNames {
  $vk = @{
    'ctrl' = 0x11; 'control' = 0x11; 'shift' = 0x10; 'alt' = 0x12; 'win' = 0x5B;
    'enter' = 0x0D; 'return' = 0x0D; 'tab' = 0x09; 'esc' = 0x1B; 'escape' = 0x1B;
    'backspace' = 0x08; 'back' = 0x08; 'delete' = 0x2E; 'del' = 0x2E; 'space' = 0x20;
    'up' = 0x26; 'down' = 0x28; 'left' = 0x25; 'right' = 0x27;
    'home' = 0x24; 'end' = 0x23; 'pageup' = 0x21; 'pagedown' = 0x22; 'insert' = 0x2D;
  }
  for ($i = 1; $i -le 12; $i++) { $vk['f' + $i] = 0x6F + $i }
  return $vk
}

function Send-KeyChord([string]$keys) {
  if ([string]::IsNullOrWhiteSpace($keys)) { throw 'key needs a keys string such as "ctrl+f" or "enter"' }
  $vkNames = Get-VkNames
  $parts = @($keys -split '\+')
  $modifiers = @()
  $mainKey = $null
  foreach ($rawPart in $parts) {
    $part = $rawPart.Trim().ToLowerInvariant()
    if ([string]::IsNullOrWhiteSpace($part)) { continue }
    if ($vkNames.ContainsKey($part) -and $part -in @('ctrl', 'control', 'shift', 'alt', 'win')) {
      $modifiers += $vkNames[$part]
      continue
    }
    if ($vkNames.ContainsKey($part)) { $mainKey = $vkNames[$part]; continue }
    if ($part.Length -eq 1) { $mainKey = [Native]::VkOfChar([char]$part); continue }
    throw ("unknown key name '" + $part + "'")
  }
  if ($null -eq $mainKey) { throw 'key needs a non-modifier key' }
  [Native]::Chord([int[]]$modifiers, [int]$mainKey)
}

function Invoke-InputStep($step, $ctx) {
  $kind = [string]$step.kind
  if ([string]::IsNullOrWhiteSpace($kind)) { throw 'each input step requires kind' }
  $sw = [System.Diagnostics.Stopwatch]::StartNew()
  $state = $ctx.state
  $element = $null
  $applied = $null
  $point = $null
  $ref = [string]$step.ref
  if ($ref) {
    if (-not $state -or -not $state.nodes -or -not $state.nodes.PSObject.Properties[$ref]) {
      throw ("unknown ref '" + $ref + "': call computer_ui first so refs are captured for this session")
    }
  }
  $matcher = $null
  if ($ref) { $matcher = $state.nodes.$ref }
  $needsElement = $false
  if ($matcher) {
    $patterns = @($matcher.pat)
    $needsElement = ($patterns -contains 'Invoke') -or ($patterns -contains 'Toggle') -or ($patterns -contains 'SelectionItem') -or ($patterns -contains 'ExpandCollapse') -or ($kind -eq 'type')
  }
  if ($needsElement) { $element = Find-MatchedElement (Get-InputWinElement $ctx) $matcher }

  if ($kind -eq 'click') {
    $button = 1
    if ($step.button) {
      $b = [string]$step.button
      if ($b -eq 'right') { $button = 2 } elseif ($b -eq 'middle') { $button = 3 }
    }
    $count = 1
    if ($null -ne $step.count) { $count = [int]$step.count }
    if ($element) { $applied = Invoke-DefaultAction $element }
    if (-not $applied -and $element) { $point = Get-PointForElement $element }
    if (-not $point -and $matcher) { $point = Get-PointFromRef $matcher $ctx }
    if (-not $point) { $point = Get-PointFromPercent $step.xPct $step.yPct $ctx }
    if (-not $point -and $null -ne $step.x -and $null -ne $step.y) { $point = @{ x = [int]$step.x; y = [int]$step.y } }
    if (-not $point) { throw 'click needs a ref, xPct/yPct, or x and y coordinates' }
    if (-not $applied) {
      [Native]::Click($point.x, $point.y, $button, $count)
      $applied = 'mouse'
    }
  }
  elseif ($kind -eq 'type') {
    $text = [string]$step.text
    if ($null -eq $step.text) { $text = '' }
    $useValue = ($step.mode -eq 'value')
    if ($useValue -and $element) {
      try {
        ([System.Windows.Automation.ValuePattern]$element.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)).SetValue($text)
        $applied = 'setValue'
      } catch { $useValue = $false }
    }
    if (-not $useValue) {
      if ($element) {
        try { $element.SetFocus() } catch { }
        $point = Get-PointForElement $element
      }
      if (-not $point -and $matcher) { $point = Get-PointFromRef $matcher $ctx }
      if ($point) { [Native]::Click($point.x, $point.y, 1, 1); Start-Sleep -Milliseconds 30 }
      [Native]::TypeText($text)
      $applied = 'keys'
    }
    if ($step.submit -eq $true) { [Native]::Chord(@(), 0x0D); $applied = $applied + '+enter' }
  }
  elseif ($kind -eq 'key') {
    Send-KeyChord ([string]$step.keys)
    $applied = 'keys'
  }
  elseif ($kind -eq 'scroll') {
    $delta = 3
    if ($null -ne $step.delta) { $delta = [int]$step.delta }
    if (-not $point -and $element) { $point = Get-PointForElement $element }
    if (-not $point -and $matcher) { $point = Get-PointFromRef $matcher $ctx }
    if (-not $point) { $point = Get-PointFromPercent $step.xPct $step.yPct $ctx }
    if (-not $point -and $null -ne $step.x -and $null -ne $step.y) { $point = @{ x = [int]$step.x; y = [int]$step.y } }
    if (-not $point -and $ctx.window) { $point = @{ x = $ctx.window.X + [int]($ctx.window.W / 2); y = $ctx.window.Y + [int]($ctx.window.H / 2) } }
    if (-not $point) { throw 'scroll needs a ref, x/y, or a target window' }
    [Native]::Scroll($point.x, $point.y, $delta)
    $applied = 'scroll'
  }
  elseif ($kind -eq 'drag') {
    $from = $null
    if ($element) { $from = Get-PointForElement $element }
    if (-not $from -and $matcher) { $from = Get-PointFromRef $matcher $ctx }
    if (-not $from) { $from = Get-PointFromPercent $step.xPct $step.yPct $ctx }
    if (-not $from -and $null -ne $step.x -and $null -ne $step.y) { $from = @{ x = [int]$step.x; y = [int]$step.y } }
    if (-not $from) { throw 'drag needs a ref or x/y as the drag origin' }
    if ($null -eq $step.toX -or $null -eq $step.toY) { throw 'drag needs toX and toY' }
    [Native]::Drag($from.x, $from.y, [int]$step.toX, [int]$step.toY)
    $applied = 'drag'
  }
  else {
    throw ("unknown input kind '" + $kind + "'")
  }
  $sw.Stop()
  $chars = 0
  if ($kind -eq 'type') { $chars = ([string]$step.text).Length }
  return [ordered]@{
    ok      = $true
    kind    = $kind
    applied = $applied
    ref     = $(if ($ref) { $ref } else { $null })
    matched = ($null -ne $element)
    point   = $point
    chars   = $chars
    ms      = [int]$sw.ElapsedMilliseconds
  }
}

function Get-Observation($req, $ctx) {
  $mode = [string]$req.observe
  $obs = [ordered]@{}
  if ($mode -eq 'screenshot' -or $mode -eq 'both') {
    $shotSw = [System.Diagnostics.Stopwatch]::StartNew()
    try {
      $maxWidth = 1600
      if ($null -ne $req.observeMaxWidth) { $maxWidth = [int]$req.observeMaxWidth }
      $shotPath = [string]$req.observePath
      $shotHwnd = $null
      if ($ctx.window) { $shotHwnd = $ctx.window.Hwnd }
      # 120 ms rather than 60: an observation taken right after fast typing otherwise shows a
      # frame that is one behind (the status bar / caret has not caught up yet).
      $shot = Invoke-Capture $ctx.title $shotPath $maxWidth 'auto' 120 'png' $shotHwnd
      $shotSw.Stop()
      $shot.ms = [int]$shotSw.ElapsedMilliseconds
      $obs.screenshot = $shot
    } catch {
      $obs.screenshotError = $_.Exception.Message
    }
  }
  if ($mode -eq 'ui' -or $mode -eq 'both') {
    try {
      if (-not $ctx.title) { throw 'no target window to read a UI tree from' }
      $maxNodes = 40
      if ($null -ne $req.observeMaxNodes) { $maxNodes = [int]$req.observeMaxNodes }
      $uiFilter = 'interactive'
      if ($req.observeFilter) { $uiFilter = [string]$req.observeFilter }
      $tree = Get-UiTreeData $ctx.title $maxNodes 30 0 $uiFilter 0 $ctx.window.Hwnd
      if ($req.stateFile) { Save-UiState ([string]$req.stateFile) $tree.window $tree.allNodes }
      $obs.ui = [ordered]@{
        window     = $tree.window
        total      = $tree.total
        returned   = $tree.returned
        offset     = $tree.offset
        nextOffset = $tree.nextOffset
        nodes      = @($tree.nodes)
        hint       = $tree.hint
        walkMs     = $tree.walkMs
      }
    } catch {
      $obs.uiError = $_.Exception.Message
    }
  }
  return $obs
}

# ---------------------------------------------------------------------------
# actions
# ---------------------------------------------------------------------------
function Invoke-WindowsAction($req) {
  $list = New-Object System.Collections.ArrayList
  foreach ($w in [Native]::AllWindows()) { [void]$list.Add((Get-WinInfoObject $w)) }
  return [ordered]@{ ok = $true; count = $list.Count; windows = @($list) }
}

function Invoke-ProbeAction($req) {
  return [ordered]@{
    ok          = $true
    version     = $script:EngineVersion
    user        = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
    session     = (Get-Process -Id $PID).SessionId
    screen      = [Native]::ScreenRect()
    windowCount = ([Native]::AllWindows()).Count
    powershell  = $PSVersionTable.PSVersion.ToString()
  }
}

function Invoke-LaunchAction($req) {
  $target = [string]$req.target
  if ([string]::IsNullOrWhiteSpace($target)) { throw 'launch requires a non-empty target' }
  $waitMs = 8000
  if ($null -ne $req.waitMs) { $waitMs = [int]$req.waitMs }
  $forceNew = ($req.forceNew -eq $true)
  $notes = New-Object System.Collections.ArrayList
  $argList = @()
  if ($req.args) { $argList = @($req.args | ForEach-Object { [string]$_ }) }
  $argSplat = @{}
  if ($argList.Count -gt 0) { $argSplat['ArgumentList'] = $argList }

  if (-not $forceNew) {
    $existing = [Native]::Find($target)
    if ($existing) {
      [void][Native]::Focus($existing.Hwnd)
      return [ordered]@{
        ok       = $true
        launched = $false
        focused  = $true
        note     = 'an existing window already matched the target; focused it instead of launching a new instance'
        window   = (Get-WinInfoObject $existing)
      }
    }
  }

  $procId = 0
  $started = $false
  $resolved = ''
  # Snapshot the visible windows so the window this launch creates can be told apart
  # from an older window that happens to match the same title.
  $before = @{}
  foreach ($w in [Native]::AllWindowsLite()) { $before[[string]$w.Hwnd] = $true }

  if ($target -match '^(https?|mailto|file|ms-settings|ms-clock|ms-|microsoft-edge|bingmaps|shell:)') {
    Start-Process -FilePath $target @argSplat -ErrorAction Stop | Out-Null
    $started = $true
    $resolved = 'url-or-uri'
    [void]$notes.Add('opened through the Windows shell (URL or application URI)')
  }
  elseif (Test-Path -LiteralPath $target) {
    $p = Start-Process -FilePath $target @argSplat -PassThru -ErrorAction Stop
    $procId = $p.Id
    $started = $true
    $resolved = (Resolve-Path -LiteralPath $target).Path
    [void]$notes.Add('launched an existing file or executable path')
  }
  else {
    $aliases = @{
      'notepad'      = 'notepad.exe'
      'calc'         = 'calc.exe'
      'calculator'   = 'calc.exe'
      'mspaint'      = 'mspaint.exe'
      'paint'        = 'mspaint.exe'
      'explorer'     = 'explorer.exe'
      'cmd'          = 'cmd.exe'
      'powershell'   = 'powershell.exe'
      'taskmgr'      = 'taskmgr.exe'
      'control'      = 'control.exe'
      'snippingtool' = 'snippingtool.exe'
      'wt'           = 'wt.exe'
    }
    $key = $target.ToLowerInvariant()
    if ($aliases.ContainsKey($key)) {
      $exe = $aliases[$key]
      $p = Start-Process -FilePath $exe @argSplat -PassThru -ErrorAction SilentlyContinue
      if ($p) { $procId = $p.Id }
      $started = $true
      $resolved = $exe
      [void]$notes.Add("launched a known Windows application alias ($exe)")
    }

    if (-not $started) {
      $shortcutDirs = @(
        (Join-Path $env:ProgramData 'Microsoft\Windows\Start Menu\Programs'),
        (Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs')
      )
      $shortcuts = @()
      foreach ($dir in $shortcutDirs) {
        if (Test-Path -LiteralPath $dir) {
          $shortcuts += Get-ChildItem -LiteralPath $dir -Filter '*.lnk' -Recurse -ErrorAction SilentlyContinue
        }
      }
      $hit = $shortcuts | Where-Object { $_.BaseName -ieq $target } | Select-Object -First 1
      if (-not $hit) {
        $hit = $shortcuts | Where-Object { $_.BaseName -like ('*' + $target + '*') } | Select-Object -First 1
      }
      if ($hit) {
        $p = Start-Process -FilePath $hit.FullName @argSplat -PassThru -ErrorAction SilentlyContinue
        if ($p) { $procId = $p.Id }
        $started = $true
        $resolved = $hit.FullName
        [void]$notes.Add('launched a Start Menu shortcut matching the target name')
      }
    }

    if (-not $started) {
      try {
        $shell = New-Object -ComObject Shell.Application
        $appItems = $shell.NameSpace('shell:AppsFolder').Items()
        $appHit = $null
        foreach ($item in $appItems) {
          if ($item.Name -ieq $target) { $appHit = $item; break }
        }
        if (-not $appHit) {
          foreach ($item in $appItems) {
            if ($item.Name -like ('*' + $target + '*')) { $appHit = $item; break }
          }
        }
        if ($appHit) {
          $appId = $appHit.Path
          Start-Process -FilePath ('shell:AppsFolder\' + $appId) -ErrorAction Stop | Out-Null
          $started = $true
          $resolved = $appId
          [void]$notes.Add('launched a packaged (Microsoft Store / UWP) application')
        }
      } catch {
        [void]$notes.Add('packaged application lookup failed: ' + $_.Exception.Message)
      }
    }

    if (-not $started) {
      try {
        $p = Start-Process -FilePath $target @argSplat -PassThru -ErrorAction Stop
        if ($p) { $procId = $p.Id }
        $started = $true
        $resolved = 'PATH'
        [void]$notes.Add('started the target through the PATH / shell association')
      } catch {
        throw ("could not launch '" + $target + "': not a URL, file path, Start Menu shortcut, packaged app, or PATH command. " + $_.Exception.Message)
      }
    }
  }

  $matchFor = $target
  if ($resolved -and ($resolved -match '\\')) {
    $leaf = [System.IO.Path]::GetFileNameWithoutExtension($resolved)
    if ($leaf) { $matchFor = $leaf }
  }
  $window = Wait-ForNewWindow $matchFor $waitMs $procId $before
  if (-not $window -and $matchFor -ne $target) { $window = Wait-ForNewWindow $target 1200 0 $before }

  return [ordered]@{
    ok       = $true
    launched = [bool]$started
    resolved = $resolved
    pid      = $procId
    process  = (Get-ProcessNameById $procId)
    window   = (Get-WinInfoObject $window)
    notes    = @($notes)
  }
}

function Invoke-WindowAction($req) {
  $how = [string]$req.operation
  if (-not $how) { $how = 'focus' }
  $target = [string]$req.window
  $w = Get-TargetWindow $target $req.hwnd
  if (-not $w) { throw ("no visible window matches '" + $target + "'") }
  $handle = [long]$w.Hwnd
  if ($how -eq 'focus') { [void][Native]::Focus($handle) }
  elseif ($how -eq 'maximize') { [void][Native]::Focus($handle); [Native]::SetWindowState($handle, 3) }
  elseif ($how -eq 'minimize') { [Native]::SetWindowState($handle, 6) }
  elseif ($how -eq 'restore') { [Native]::SetWindowState($handle, 9); [void][Native]::Focus($handle) }
  elseif ($how -eq 'close') { [Native]::CloseWindow($handle) }
  else { throw ("unknown window action '" + $how + "'") }
  Start-Sleep -Milliseconds 80
  $after = $null
  if ([Native]::Alive($handle)) { $after = [Native]::DescribeHandle($handle) }
  if (-not $after -and $target) { $after = [Native]::Find($target) }
  return [ordered]@{
    ok      = $true
    action  = $how
    window  = (Get-WinInfoObject $after)
    closed  = ($null -eq $after)
    applied = (Get-WinInfoObject $w)
  }
}

function Invoke-ScreenshotAction($req) {
  $maxWidth = 1600
  if ($null -ne $req.maxWidth) { $maxWidth = [int]$req.maxWidth }
  $method = 'auto'
  if ($req.method) { $method = [string]$req.method }
  $settle = 80
  if ($null -ne $req.settleMs) { $settle = [int]$req.settleMs }
  $format = 'png'
  if ($req.format) { $format = [string]$req.format }
  $windowTitle = ''
  if ($req.window) { $windowTitle = [string]$req.window }
  $path = ''
  if ($req.path) { $path = [string]$req.path }
  return Invoke-Capture $windowTitle $path $maxWidth $method $settle $format $req.hwnd
}

function Invoke-UiTreeAction($req) {
  $maxNodes = 120
  if ($null -ne $req.maxNodes) { $maxNodes = [int]$req.maxNodes }
  $maxDepth = 30
  if ($null -ne $req.maxDepth) { $maxDepth = [int]$req.maxDepth }
  $offset = 0
  if ($null -ne $req.offset) { $offset = [int]$req.offset }
  $filter = 'all'
  if ($req.filter) { $filter = [string]$req.filter }
  $windowTitle = [string]$req.window
  $tree = Get-UiTreeData $windowTitle $maxNodes $maxDepth $offset $filter 0 $req.hwnd
  if ($req.stateFile) { Save-UiState ([string]$req.stateFile) $tree.window $tree.allNodes }
  $tree.Remove('allNodes')
  $tree.stateFile = [string]$req.stateFile
  return $tree
}

function Invoke-InputAction($req) {
  $stateFile = [string]$req.stateFile
  $state = $null
  if ($stateFile -and (Test-Path -LiteralPath $stateFile)) {
    try { $state = ConvertFrom-Json -InputObject ([System.IO.File]::ReadAllText($stateFile, [System.Text.Encoding]::UTF8)) } catch { $state = $null }
  }
  $steps = @()
  if ($null -ne $req.steps) { $steps = @($req.steps) }
  elseif ($req.kind) { $steps = @($req) }
  else { throw 'input requires kind or steps' }
  if ($steps.Count -eq 0) { throw 'input steps is empty' }

  $windowTitle = ''
  if ($req.window) { $windowTitle = [string]$req.window }
  $ctx = New-InputContext $state $windowTitle $req.hwnd
  $results = New-Object System.Collections.ArrayList
  $failed = -1
  for ($i = 0; $i -lt $steps.Count; $i++) {
    $step = $steps[$i]
    try {
      if ($step.window -or $step.hwnd) { Update-InputContext $ctx ([string]$step.window) $step.hwnd }
      $stepResult = Invoke-InputStep $step $ctx
      [void]$results.Add($stepResult)
    } catch {
      $failed = $i
      $stepKind = [string]$step.kind
      $message = 'step ' + $i + ' (' + $stepKind + ') failed: ' + $_.Exception.Message
      return [ordered]@{
        ok         = $false
        error      = $message
        kind       = 'steps'
        failedStep = $i
        steps      = @($results)
        window     = (Get-WinInfoObject $ctx.window)
      }
    }
    if ($step.settleMs -ne $null -and [int]$step.settleMs -gt 0) {
      Start-Sleep -Milliseconds ([int]$step.settleMs)
    } elseif ($i -lt ($steps.Count - 1)) {
      Start-Sleep -Milliseconds 60
    }
  }

  $finalWindow = $ctx.window
  if (-not $finalWindow) {
    $probe = [Native]::Find($ctx.title)
    if ($probe) { $finalWindow = $probe }
  }
  if ($steps.Count -eq 1) {
    $single = $results[0]
    $result = [ordered]@{
      ok      = $true
      kind    = [string]$single.kind
      applied = $single.applied
      ref     = $single.ref
      matched = $single.matched
      point   = $single.point
      window  = (Get-WinInfoObject $finalWindow)
    }
  } else {
    $kinds = @()
    foreach ($r in $results) { $kinds += [string]$r.kind }
    $result = [ordered]@{
      ok      = $true
      kind    = 'steps'
      applied = '' + $results.Count + ' step(s): ' + ($kinds -join ', ')
      steps   = @($results)
      window  = (Get-WinInfoObject $finalWindow)
    }
  }
  if ($req.observe -and [string]$req.observe -ne 'none') {
    $result.observation = (Get-Observation $req $ctx)
  }
  return $result
}

function Invoke-Action($req) {
  $action = [string]$req.action
  if ($action -eq 'windows') { return Invoke-WindowsAction $req }
  if ($action -eq 'probe') { return Invoke-ProbeAction $req }
  if ($action -eq 'launch') { return Invoke-LaunchAction $req }
  if ($action -eq 'window') { return Invoke-WindowAction $req }
  if ($action -eq 'screenshot') { return Invoke-ScreenshotAction $req }
  if ($action -eq 'uitree') { return Invoke-UiTreeAction $req }
  if ($action -eq 'input') { return Invoke-InputAction $req }
  if ($action -eq 'ping') { return [ordered]@{ ok = $true; version = $script:EngineVersion } }
  throw ("unknown action '" + $action + "'")
}

# ---------------------------------------------------------------------------
# entry points
# ---------------------------------------------------------------------------
if ($Serve) {
  $startupSw = [System.Diagnostics.Stopwatch]::StartNew()
  Initialize-Native
  $startupSw.Stop()
  $readyMs = [int]$startupSw.ElapsedMilliseconds
  [Console]::Out.WriteLine("ready $($script:EngineVersion) $PID $readyMs")
  [Console]::Out.Flush()
  while ($true) {
    $line = $null
    try { $line = [Console]::In.ReadLine() } catch { break }
    if ($null -eq $line) { break }
    $line = $line.Trim()
    if ($line.Length -eq 0) { continue }
    $reqId = ''
    $respFile = ''
    $actionName = ''
    $engineSw = [System.Diagnostics.Stopwatch]::StartNew()
    $result = $null
    try {
      $jsonText = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String($line))
      $req = ConvertFrom-Json -InputObject $jsonText
      $reqId = [string]$req.id
      $respFile = [string]$req.responseFile
      $actionName = [string]$req.action
      if (-not $respFile) { throw 'request is missing responseFile' }
      if ($actionName -eq 'shutdown') {
        $result = [ordered]@{ ok = $true; shutdown = $true }
      } else {
        $actionSw = [System.Diagnostics.Stopwatch]::StartNew()
        $body = Invoke-Action $req
        $actionSw.Stop()
        if ($null -eq $body) { $body = [ordered]@{ ok = $true } }
        $body.actionMs = [int]$actionSw.ElapsedMilliseconds
        $result = $body
      }
      # A body may report a finer-grained action (window focus/maximize/...); keep that so the
      # client renders the operation instead of the generic "window".
      if (-not $result.action) { $result.action = $actionName }
      $result.daemon = $true
      $result.engineMs = [int]$engineSw.ElapsedMilliseconds
    } catch {
      $result = [ordered]@{
        ok       = $false
        error    = $_.Exception.Message
        action   = $actionName
        daemon   = $true
        engineMs = [int]$engineSw.ElapsedMilliseconds
      }
    }
    if (-not $respFile) {
      [Console]::Out.WriteLine("fail $reqId")
      [Console]::Out.Flush()
      continue
    }
    try {
      Write-ResultFile $respFile $result
    } catch {
      [Console]::Out.WriteLine("fail $reqId")
      [Console]::Out.Flush()
      continue
    }
    [Console]::Out.WriteLine("done $reqId")
    [Console]::Out.Flush()
    if ($actionName -eq 'shutdown') { break }
  }
  exit 0
}

# one-shot mode
$engineSw = [System.Diagnostics.Stopwatch]::StartNew()
$actionName = ''
$result = $null
try {
  if (-not $RequestFile -or -not $ResponseFile) { throw 'one-shot mode requires -RequestFile and -ResponseFile' }
  Initialize-Native
  $reqText = [System.IO.File]::ReadAllText($RequestFile, [System.Text.Encoding]::UTF8)
  $req = ConvertFrom-Json -InputObject $reqText
  $actionName = [string]$req.action
  $actionSw = [System.Diagnostics.Stopwatch]::StartNew()
  $body = Invoke-Action $req
  $actionSw.Stop()
  if ($null -eq $body) { $body = [ordered]@{ ok = $true } }
  $body.actionMs = [int]$actionSw.ElapsedMilliseconds
  if (-not $body.action) { $body.action = $actionName }
  $body.daemon = $false
  $result = $body
} catch {
  $result = [ordered]@{
    ok       = $false
    error    = $_.Exception.Message
    action   = $actionName
    daemon   = $false
    engineMs = [int]$engineSw.ElapsedMilliseconds
  }
}
try {
  $result.engineMs = [int]$engineSw.ElapsedMilliseconds
  Write-ResultFile $ResponseFile $result
} catch { }
exit 0