param(
  [Parameter(Mandatory = $true)][string]$OutFile,
  [int]$IntervalMs = 500,
  [Parameter(Mandatory = $true)][string]$ControlFile
)

# 侧耳 · Windows 播放源采集 sidecar
#
# 职责：
#   1. 枚举所有 SMTC 会话，按 PlaybackStatus + 最近变化选出「此刻真正在播」的那一条；
#   2. 采集歌名/歌手/专辑/时长/进度/播放状态/封面；
#   3. 识别来源平台（appId 优先，浏览器用窗口标题推断）；
#   4. 把结果写进 nowplaying-<db>.json，供 Node 服务读取。
#
# 设计约定：
#   - 只读，不控制播放；
#   - 浏览器里的「视频」无法靠 PlaybackType 判断（浏览器一律报 music），
#     所以音乐判定交给服务端用 Artist 是否为空来做；
#   - 客户端没有 SMTC 会话或标题为空时，用窗口标题兜底。

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
[Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType = WindowsRuntime] | Out-Null

# ---------------------------------------------------------------------------
# 封面工具（C# 辅助类）
#
# PowerShell 5.1 读不了 WinRT 的 IRandomAccessStream（Size/GetInputStreamAt 都不可用），
# 所以把「流 -> byte[] -> SHA256 -> LRU(5) -> WPF 解码 <=256px -> 写 JPG」放在 C# 里。
# 注意：这里只用反射桥接 WinRT，不引用 winmd，避免依赖 Windows SDK。
# C# 源码保持纯 ASCII，规避 Add-Type 的编码问题。
# ---------------------------------------------------------------------------
$coverHelperReady = $false
try {
  Add-Type -ReferencedAssemblies 'System.Runtime.WindowsRuntime', 'PresentationCore', 'WindowsBase', 'System.Xaml' -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.IO;
using System.Reflection;
using System.Security.Cryptography;
using System.Windows.Media.Imaging;

public static class EarSideCover
{
    private static readonly object Gate = new object();
    private static readonly List<string> Order = new List<string>();
    private static readonly Dictionary<string, string> Files = new Dictionary<string, string>();

    // Decode a WinRT thumbnail stream into a <= maxPx JPEG and return the file name.
    // Returns null when the stream cannot be read or decoded; callers must degrade.
    public static string Save(object winrtStream, string dir, int maxPx)
    {
        if (winrtStream == null) return null;
        byte[] bytes = ReadAll(winrtStream);
        if (bytes == null || bytes.Length == 0) return null;

        string hash = Sha256Hex(bytes);
        lock (Gate)
        {
            string hit;
            if (Files.TryGetValue(hash, out hit) && File.Exists(hit))
            {
                Touch(hash);
                return Path.GetFileName(hit);
            }
        }

        string file = Path.Combine(dir, hash + ".jpg");
        string tmp = file + ".tmp";
        try
        {
            var image = new BitmapImage();
            image.BeginInit();
            image.CacheOption = BitmapCacheOption.OnLoad;
            image.DecodePixelWidth = maxPx;
            image.StreamSource = new MemoryStream(bytes);
            image.EndInit();
            image.Freeze();

            var encoder = new JpegBitmapEncoder();
            encoder.QualityLevel = 88;
            encoder.Frames.Add(BitmapFrame.Create(image));
            using (var fs = File.Create(tmp)) { encoder.Save(fs); }
            // .NET Framework 的 File.Move 没有覆盖参数，先删再移。
            if (File.Exists(file)) File.Delete(file);
            File.Move(tmp, file);
        }
        catch
        {
            try { if (File.Exists(tmp)) File.Delete(tmp); } catch { }
            return null;
        }

        lock (Gate)
        {
            Files[hash] = file;
            Order.Add(hash);
            while (Order.Count > 5)
            {
                string old = Order[0];
                Order.RemoveAt(0);
                Files.Remove(old);
            }
        }
        return Path.GetFileName(file);
    }

    private static void Touch(string hash)
    {
        Order.Remove(hash);
        Order.Add(hash);
    }

    private static string Sha256Hex(byte[] data)
    {
        using (var sha = SHA256.Create())
        {
            byte[] hash = sha.ComputeHash(data);
            var sb = new System.Text.StringBuilder(hash.Length * 2);
            foreach (byte b in hash) sb.Append(b.ToString("x2"));
            return sb.ToString();
        }
    }

    // Bridge WinRT stream to a .NET Stream via reflection (no winmd reference needed).
    private static byte[] ReadAll(object winrtStream)
    {
        Stream net = ToNetStream(winrtStream);
        if (net == null) return null;
        using (var ms = new MemoryStream())
        {
            net.CopyTo(ms);
            return ms.ToArray();
        }
    }

    private static Stream ToNetStream(object winrtStream)
    {
        var type = typeof(System.IO.WindowsRuntimeStreamExtensions);
        foreach (var m in type.GetMethods(BindingFlags.Public | BindingFlags.Static))
        {
            if (m.Name != "AsStreamForRead") continue;
            var ps = m.GetParameters();
            if (ps.Length != 2) continue;
            try { return (Stream)m.Invoke(null, new object[] { winrtStream, 81920 }); }
            catch { }
        }
        return null;
    }
}
'@
  $coverHelperReady = $true
} catch {
  # 编译失败不影响播放信息，只是没有封面
  $coverHelperReady = $false
}

# ---------------------------------------------------------------------------
# WinRT 异步等待
# ---------------------------------------------------------------------------
$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and
    $_.GetParameters().Count -eq 1 -and
    $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
  })[0]

function Await($WinRtTask, $ResultType) {
  $asTask = $asTaskGeneric.MakeGenericMethod($ResultType)
  $netTask = $asTask.Invoke($null, @($WinRtTask))
  $netTask.Wait(-1) | Out-Null
  $netTask.Result
}

# ---------------------------------------------------------------------------
# 窗口标题（只读，用于两件事）
#   1. 客户端没有 SMTC 会话时兜底拿「歌名 - 歌手」；
#   2. 浏览器来源时推断平台（网易云 / QQ 音乐 / 酷狗）。
# ---------------------------------------------------------------------------
$script:windowCondition = New-Object System.Windows.Automation.PropertyCondition(
  [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
  [System.Windows.Automation.ControlType]::Window)
$script:cloudTitleCache = $null
$script:cloudTitleAt = 0
$script:browserTitleCache = $null
$script:browserTitleAt = 0
$script:browserTitleAppId = $null

function Get-TopWindows {
  try {
    return [System.Windows.Automation.AutomationElement]::RootElement.FindAll(
      [System.Windows.Automation.TreeScope]::Children, $script:windowCondition)
  } catch {
    return @()
  }
}

function Get-CloudMusicTitle {
  $now = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  if ($now - $script:cloudTitleAt -lt 900) { return $script:cloudTitleCache }
  $script:cloudTitleAt = $now
  $script:cloudTitleCache = $null

  try {
    $pids = @(Get-Process cloudmusic -ErrorAction SilentlyContinue | ForEach-Object { $_.Id })
    if ($pids.Count -eq 0) { return $null }
    foreach ($window in (Get-TopWindows)) {
      try {
        if ($pids -notcontains $window.Current.ProcessId) { continue }
        if ($window.Current.ClassName -ne 'OrpheusBrowserHost') { continue }
        $name = $window.Current.Name
        if ($name -and $name.Contains(' - ')) { $script:cloudTitleCache = $name; break }
      } catch { }
    }
  } catch {
    $script:cloudTitleCache = $null
  }
  return $script:cloudTitleCache
}

function Get-BrowserTitle($appId) {
  $now = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  if ($now - $script:browserTitleAt -lt 1500 -and $script:browserTitleAppId -eq $appId) {
    return $script:browserTitleCache
  }
  $script:browserTitleAt = $now
  $script:browserTitleAppId = $appId
  $script:browserTitleCache = $null

  try {
    $name = [System.IO.Path]::GetFileNameWithoutExtension($appId)
    $pids = @(Get-Process -Name $name -ErrorAction SilentlyContinue | ForEach-Object { $_.Id })
    if ($pids.Count -eq 0) { return $null }
    foreach ($window in (Get-TopWindows)) {
      try {
        if ($pids -notcontains $window.Current.ProcessId) { continue }
        $title = $window.Current.Name
        if ($title) { $script:browserTitleCache = $title; break }
      } catch { }
    }
  } catch {
    $script:browserTitleCache = $null
  }
  return $script:browserTitleCache
}

# ---------------------------------------------------------------------------
# 平台识别
# ---------------------------------------------------------------------------
function Get-PlatformFromAppId($appId) {
  if ($appId -match '(?i)cloudmusic|netease|music\.163') { return @{ platform = 'netease'; detected = $true } }
  if ($appId -match '(?i)qqmusic') { return @{ platform = 'qqmusic'; detected = $true } }
  if ($appId -match '(?i)kugou') { return @{ platform = 'kugou'; detected = $true } }
  return $null
}

function Get-PlatformFromTitle($title) {
  if (-not $title) { return $null }
  if ($title -match '网易云音乐') { return @{ platform = 'netease'; detected = $true } }
  if ($title -match 'QQ\s?音乐') { return @{ platform = 'qqmusic'; detected = $true } }
  if ($title -match '酷狗音乐') { return @{ platform = 'kugou'; detected = $true } }
  return $null
}

# ---------------------------------------------------------------------------
# 会话分类（必须在仲裁之前）
#
# 随播区只展示音乐，所以先逐条判断「是不是音乐」，再在音乐会话里仲裁
# 「谁在播」。否则 Chrome/视频会先赢走 winner，后面的音乐判定只能丢弃，
# 无法把机会让给真正在播的音乐。
# ---------------------------------------------------------------------------
$script:browserApps = @(
  'msedge','chrome','chromium','firefox','brave','opera','vivaldi',
  '360se','360se6','360chrome','360chromex','qqbrowser','sogouexplorer',
  'ucbrowser','liebao','2345explorer','baidubrowser','maxthon','theworld',
  'huaweibrowser','quarkpc','quarkbrowser','arc'
)

function Get-AppBaseName([string]$appId) {
  if (-not $appId) { return '' }
  try {
    return ([System.IO.Path]::GetFileName($appId)).ToLowerInvariant() -replace '\.exe$',''
  } catch { return '' }
}

function Test-IsBrowser([string]$appId) {
  $name = Get-AppBaseName $appId
  if ($script:browserApps -contains $name) { return $true }
  # 包名/特殊形式兜底
  return $appId -match '(?i)(msedge|firefox|qqbrowser|sogouexplorer|ucbrowser|liebao|2345explorer|baidubrowser|maxthon|theworld|huaweibrowser|quark)'
}

function Test-IsChrome([string]$appId) {
  $name = Get-AppBaseName $appId
  return ($name -eq 'chrome' -or $name -eq 'google chrome')
}

function Test-IsMusic([string]$appId, [string]$artist, [string]$playbackType) {
  # Chrome 一律丢弃
  if (Test-IsChrome $appId) { return $false }
  # 浏览器：视频页面的 Artist 通常为空
  if (Test-IsBrowser $appId) { return -not [string]::IsNullOrWhiteSpace($artist) }
  # 桌面播放器：PlaybackType 可信；Unknown 按音乐处理，避免误杀
  if ($playbackType -eq 'Video') { return $false }
  return $true
}

# ---------------------------------------------------------------------------
# 状态输出
# ---------------------------------------------------------------------------
$outDir = Split-Path -Parent $OutFile
if ($outDir) { New-Item -ItemType Directory -Force -Path $outDir | Out-Null }
$coverDir = if ($outDir) { Join-Path $outDir 'covers' } else { 'covers' }
New-Item -ItemType Directory -Force -Path $coverDir | Out-Null

# 上一次异常退出可能留下未处理的命令，启动时先清掉。
if (Test-Path -LiteralPath $ControlFile) {
  Remove-Item -LiteralPath $ControlFile -Force -ErrorAction SilentlyContinue
}

# 启动时只保留最近 60 张封面，避免长期堆积
try {
  Get-ChildItem $coverDir -Filter '*.jpg' -ErrorAction SilentlyContinue |
    Sort-Object LastWriteTime -Descending |
    Select-Object -Skip 60 |
    ForEach-Object { Remove-Item $_.FullName -Force -ErrorAction SilentlyContinue }
} catch { }

function Write-State($state) {
  $tmp = "$OutFile.tmp"
  $json = $state | ConvertTo-Json -Compress -Depth 6
  [System.IO.File]::WriteAllText($tmp, $json, (New-Object System.Text.UTF8Encoding($false)))
  Move-Item -LiteralPath $tmp -Destination $OutFile -Force
}

function Get-PlaybackStatus($session) {
  try { return $session.GetPlaybackInfo().PlaybackStatus.ToString() } catch { return 'Unknown' }
}

function Get-Timeline($session) {
  try {
    $timeline = $session.GetTimelineProperties()
    $duration = [Math]::Max(0, [Math]::Round(($timeline.EndTime - $timeline.StartTime).TotalMilliseconds))
    $position = [Math]::Max(0, [Math]::Round(($timeline.Position - $timeline.StartTime).TotalMilliseconds))
    return @{ duration = $duration; position = $position }
  } catch {
    return @{ duration = 0; position = 0 }
  }
}

function Get-CoverFile($thumbnail) {
  if (-not $coverHelperReady -or $null -eq $thumbnail) { return $null }
  try {
    $stream = Await ($thumbnail.OpenReadAsync()) ([Windows.Storage.Streams.IRandomAccessStreamWithContentType])
    if ($null -eq $stream) { return $null }
    return [EarSideCover]::Save($stream, $coverDir, 256)
  } catch {
    return $null
  }
}

# 控制命令由服务端写入，sidecar 每轮最多处理一条；不等待播放器返回结果。
function Invoke-PlaybackControl($winner) {
  if (-not $winner -or -not $winner.Session) { return }
  if (-not (Test-Path -LiteralPath $ControlFile)) { return }

  $raw = $null
  try {
    $raw = Get-Content -LiteralPath $ControlFile -Raw -ErrorAction Stop
    Remove-Item -LiteralPath $ControlFile -Force -ErrorAction SilentlyContinue
    if ([string]::IsNullOrWhiteSpace($raw)) { return }
    $cmd = $raw | ConvertFrom-Json
    if (-not $cmd -or -not $cmd.action) { return }

    $target = $winner.Session
    $controls = $target.GetPlaybackInfo().Controls
    switch ([string]$cmd.action) {
      'play' {
        if ($controls.IsPlayEnabled) { [void](Await ($target.TryPlayAsync()) ([bool])) }
      }
      'pause' {
        if ($controls.IsPauseEnabled) { [void](Await ($target.TryPauseAsync()) ([bool])) }
      }
      'toggle' {
        if ($winner.Status -eq 'Playing') {
          if ($controls.IsPauseEnabled) { [void](Await ($target.TryPauseAsync()) ([bool])) }
        } else {
          if ($controls.IsPlayEnabled) { [void](Await ($target.TryPlayAsync()) ([bool])) }
        }
      }
      'next' {
        if ($controls.IsNextEnabled) { [void](Await ($target.TrySkipNextAsync()) ([bool])) }
      }
      'previous' {
        if ($controls.IsPreviousEnabled) { [void](Await ($target.TrySkipPreviousAsync()) ([bool])) }
      }
    }
  } catch {
    # 命令失败或 JSON 损坏都不影响状态采集；文件已在上面移除，不会反复执行。
  }
}

# ---------------------------------------------------------------------------
# 主循环
# ---------------------------------------------------------------------------
$script:lastKey = @{}
$script:lastChangeAt = @{}
$script:lastWinnerKey = ''
$script:lastSwitchAt = 0

while ($true) {
  $now = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  try {
    $manager = Await ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])
    $sessions = @($manager.GetSessions())
    $current = $manager.GetCurrentSession()

    # --- 采集每条会话，并记录内容变化时间（仲裁用） ---
    $entries = New-Object System.Collections.ArrayList
    foreach ($session in $sessions) {
      try {
        $appId = $session.SourceAppUserModelId
        $props = Await ($session.TryGetMediaPropertiesAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties])
        $status = Get-PlaybackStatus $session
        $key = "$appId|$($props.Title)|$($props.Artist)"
        if ($key -ne $script:lastKey[$appId]) {
          $script:lastKey[$appId] = $key
          $script:lastChangeAt[$appId] = $now
        }
        $timeline = Get-Timeline $session
        # PlaybackType 可能为空，直接 ToString() 会抛异常并把这整条会话跳过
        $playbackType = try { $session.GetPlaybackInfo().PlaybackType.ToString() } catch { 'Unknown' }
        $isBrowser = Test-IsBrowser $appId
        $isMusic = Test-IsMusic $appId $props.Artist $playbackType
        [void]$entries.Add([pscustomobject]@{
            Session   = $session
            AppId     = $appId
            Title     = $props.Title
            Artist    = $props.Artist
            Album     = $props.AlbumTitle
            Status    = $status
            ChangedAt = $script:lastChangeAt[$appId]
            Duration  = $timeline.duration
            Position  = $timeline.position
            Thumbnail = $props.Thumbnail
            PlaybackType = $playbackType
            IsBrowser = $isBrowser
            IsChrome  = (Test-IsChrome $appId)
            IsMusic   = $isMusic
          })
      } catch { }
    }

    # --- 先过滤音乐会话，再仲裁：winner 必须是音乐 ---
    $eligible = @($entries | Where-Object { $_.IsMusic })

    if ($eligible.Count -eq 0) {
      # 完全没有 SMTC 会话时，才用网易云窗口标题兜底
      if ($entries.Count -eq 0) {
        $cloudTitle = Get-CloudMusicTitle
        if ($cloudTitle -and $cloudTitle.Contains(' - ')) {
          $idx = $cloudTitle.LastIndexOf(' - ')
          $title = $cloudTitle.Substring(0, $idx).Trim()
          $artist = $cloudTitle.Substring($idx + 3).Trim()
          Write-State @{
            available        = $true
            reason           = $null
            appId            = 'cloudmusic.exe'
            sessionKind      = 'desktop'
            platform         = 'netease'
            platformDetected = $true
            title            = $title
            artist           = $artist
            album            = ''
            durationMs       = 0
            positionMs       = 0
            playing          = $true
            playbackType     = 'unknown'
            coverFile        = $null
            sessionChangedAt = $now
            source           = 'window-title'
            at               = $now
          }
          Start-Sleep -Milliseconds $IntervalMs
          continue
        }
        Write-State @{
          available = $false
          reason    = 'NO_SESSION'
          apps      = @($sessions | ForEach-Object { $_.SourceAppUserModelId })
          at        = $now
        }
      } else {
        # 有会话但没有音乐：整帧忽略，服务端保持上一首
        Write-State @{
          available = $false
          reason    = 'IGNORED_SOURCE'
          apps      = @($sessions | ForEach-Object { $_.SourceAppUserModelId })
          at        = $now
        }
      }
      Start-Sleep -Milliseconds $IntervalMs
      continue
    }

    # --- 仲裁：只在音乐会话里取「最近变化」；优先 Windows 的 current ---
    $playing = @($eligible | Where-Object { $_.Status -eq 'Playing' })
    $winner = $null
    if ($playing.Count -gt 0) {
      if ($current) {
        $winner = $playing | Where-Object { $_.AppId -eq $current.SourceAppUserModelId } | Select-Object -First 1
      }
      if (-not $winner) {
        $winner = $playing | Sort-Object { $_.ChangedAt } -Descending | Select-Object -First 1
      }
    } else {
      # 全部暂停：保留上一帧的赢家，UI 显示暂停态而不是闪空
      if ($script:lastWinnerKey) {
        $winner = $eligible | Where-Object { "$($_.AppId)|$($_.Title)" -eq $script:lastWinnerKey } | Select-Object -First 1
      }
      if (-not $winner) {
        $winner = $eligible | Sort-Object { $_.ChangedAt } -Descending | Select-Object -First 1
      }
    }

    # --- 粘性：2 秒内不换人，避免两条会话来回抢 ---
    if ($script:lastWinnerKey -and $winner) {
      $winnerKey = "$($winner.AppId)|$($winner.Title)"
      if ($winnerKey -ne $script:lastWinnerKey -and ($now - $script:lastSwitchAt) -lt 2000) {
        $sticky = $eligible | Where-Object { "$($_.AppId)|$($_.Title)" -eq $script:lastWinnerKey } | Select-Object -First 1
        if ($sticky) { $winner = $sticky }
      }
    }

    if (-not $winner) {
      # 理论上不会发生：eligible 非空时必然选出 winner。兜底按「无音乐」静默处理。
      Write-State @{
        available = $false
        reason    = 'IGNORED_SOURCE'
        apps      = @($sessions | ForEach-Object { $_.SourceAppUserModelId })
        at        = $now
      }
      Start-Sleep -Milliseconds $IntervalMs
      continue
    }

    # --- 手动控制：只作用于本轮 winner，命令文件处理一次 ---
    Invoke-PlaybackControl $winner

    # --- 平台：appId 优先；浏览器再用窗口标题推断 ---
    $appId = $winner.AppId
    $isBrowser = [bool]$winner.IsBrowser
    $sessionKind = if ($isBrowser) { 'browser' } else { 'desktop' }
    $detected = Get-PlatformFromAppId $appId
    if (-not $detected -and $isBrowser) {
      $detected = Get-PlatformFromTitle (Get-BrowserTitle $appId)
    }
    if (-not $detected) {
      # 推断不出来：按网易云解析，但标记「推测」
      $detected = @{ platform = 'netease'; detected = $false }
    }

    $winnerKey = "$appId|$($winner.Title)"
    if ($winnerKey -ne $script:lastWinnerKey) {
      $script:lastSwitchAt = $now
      $script:lastWinnerKey = $winnerKey
    }

    $coverFile = Get-CoverFile $winner.Thumbnail

    $controlsState = $null
    try {
      $caps = $winner.Session.GetPlaybackInfo().Controls
      $controlsState = @{
        canPlay     = [bool]$caps.IsPlayEnabled
        canPause    = [bool]$caps.IsPauseEnabled
        canNext     = [bool]$caps.IsNextEnabled
        canPrevious = [bool]$caps.IsPreviousEnabled
      }
    } catch { }

    Write-State @{
      available        = $true
      reason           = $null
      appId            = $appId
      sessionKind      = $sessionKind
      platform         = $detected.platform
      platformDetected = [bool]$detected.detected
      title            = $winner.Title
      artist           = $winner.Artist
      album            = $winner.Album
      durationMs       = $winner.Duration
      positionMs       = $winner.Position
      playing          = ($winner.Status -eq 'Playing')
      status           = $winner.Status
      playbackType     = $winner.PlaybackType.ToLower()
      coverFile        = $coverFile
      sessionChangedAt = $winner.ChangedAt
      source           = 'smtc'
      controls         = $controlsState
      at               = $now
    }
  } catch {
    Write-State @{
      available = $false
      reason    = 'SMTC_ERROR'
      message   = $_.Exception.Message
      at        = $now
    }
  }

  Start-Sleep -Milliseconds $IntervalMs
}
