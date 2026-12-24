$ErrorActionPreference = 'SilentlyContinue'
[Console]::InputEncoding = [System.Text.Encoding]::UTF8
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

Add-Type -AssemblyName System.Runtime.WindowsRuntime
[Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType = WindowsRuntime] | Out-Null
[Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties, Windows.Media.Control, ContentType = WindowsRuntime] | Out-Null
[Windows.Storage.Streams.IRandomAccessStreamWithContentType, Windows.Storage.Streams, ContentType = WindowsRuntime] | Out-Null
[Windows.Storage.Streams.IContentTypeProvider, Windows.Storage.Streams, ContentType = WindowsRuntime] | Out-Null

Add-Type -TypeDefinition @"
using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public sealed class WindAiStdinReader {
    public readonly ConcurrentQueue<string> Lines = new ConcurrentQueue<string>();
    public readonly AutoResetEvent Signal = new AutoResetEvent(false);
    public volatile bool IsClosed = false;

    public WindAiStdinReader() {
        var thread = new Thread(() => {
            try {
                using (var raw = Console.OpenStandardInput())
                using (var reader = new StreamReader(raw, Encoding.UTF8)) {
                    string line;
                    while ((line = reader.ReadLine()) != null) {
                        Lines.Enqueue(line);
                        Signal.Set();
                    }
                }
            } catch {
            } finally {
                IsClosed = true;
                Signal.Set();
            }
        });
        thread.IsBackground = true;
        thread.Start();
    }
}

public static class WindAiWin32Media {
    [DllImport("user32.dll")]
    public static extern IntPtr SendMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);

    private const uint WM_APPCOMMAND = 0x0319;

    public static void SendAppCommand(IntPtr hWnd, int appCommand) {
        if (hWnd == IntPtr.Zero) return;
        SendMessage(hWnd, WM_APPCOMMAND, hWnd, (IntPtr)(appCommand << 16));
    }

    [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
    private class MMDeviceEnumerator {}

    [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IMMDeviceEnumerator {
        int NotImpl1();
        [PreserveSig] int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice ppDevice);
    }

    [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IMMDevice {
        [PreserveSig] int Activate(ref Guid iid, int dwClsCtx, IntPtr pActivationParams, [MarshalAs(UnmanagedType.IUnknown)] out object ppInterface);
    }

    [ComImport, Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IAudioSessionManager2 {
        int NotImpl1();
        int NotImpl2();
        [PreserveSig] int GetSessionEnumerator(out IAudioSessionEnumerator SessionEnum);
    }

    [ComImport, Guid("E2F5BB11-0570-40CA-ACDD-3AA01277DEE8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IAudioSessionEnumerator {
        [PreserveSig] int GetCount(out int SessionCount);
        [PreserveSig] int GetSession(int SessionCount, out IAudioSessionControl Session);
    }

    [ComImport, Guid("F4B1A599-7266-4319-A8CA-E70ACB11E8CD"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IAudioSessionControl {
        [PreserveSig] int GetState(out int pRetVal);
    }

    [ComImport, Guid("bfb7ff88-7239-4fc9-8fa2-07c950be9c6d"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IAudioSessionControl2 {
        [PreserveSig] int GetState(out int pRetVal);
        int NotImpl1(); int NotImpl2(); int NotImpl3(); int NotImpl4();
        int NotImpl5(); int NotImpl6(); int NotImpl7(); int NotImpl8();
        [PreserveSig] int GetSessionIdentifier([MarshalAs(UnmanagedType.LPWStr)] out string pRetVal);
        [PreserveSig] int GetSessionInstanceIdentifier([MarshalAs(UnmanagedType.LPWStr)] out string pRetVal);
        [PreserveSig] int GetProcessId(out uint pRetVal);
    }

    [ComImport, Guid("C02216F6-8C67-4B5B-9D00-D008E73E0064"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IAudioMeterInformation {
        [PreserveSig] int GetPeakValue(out float pfPeak);
    }

    // Returns Dictionary<uint pid, int status>: 2 = active & peak/state active, 1 = inactive audio session exists
    public static Dictionary<uint, int> GetAudioPidStates() {
        var map = new Dictionary<uint, int>();
        try {
            var enumObj = (IMMDeviceEnumerator)(new MMDeviceEnumerator());
            IMMDevice dev;
            if (enumObj.GetDefaultAudioEndpoint(0, 1, out dev) != 0 || dev == null) return map;
            var iid = new Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F");
            object mgrObj;
            if (dev.Activate(ref iid, 23, IntPtr.Zero, out mgrObj) != 0 || mgrObj == null) return map;
            var mgr = (IAudioSessionManager2)mgrObj;
            IAudioSessionEnumerator sesEnum;
            if (mgr.GetSessionEnumerator(out sesEnum) != 0 || sesEnum == null) return map;
            int count;
            sesEnum.GetCount(out count);
            for (int i = 0; i < count; i++) {
                IAudioSessionControl ctl;
                if (sesEnum.GetSession(i, out ctl) != 0 || ctl == null) continue;
                var ctl2 = ctl as IAudioSessionControl2;
                if (ctl2 == null) continue;
                uint pid;
                ctl2.GetProcessId(out pid);
                if (pid == 0) continue;
                int st = 0;
                ctl.GetState(out st);
                float peak = 0;
                var meter = ctl as IAudioMeterInformation;
                if (meter != null) meter.GetPeakValue(out peak);
                int level = (st == 1 || peak > 0.0005f) ? 2 : 1;
                int prev;
                if (!map.TryGetValue(pid, out prev) || level > prev) {
                    map[pid] = level;
                }
            }
        } catch {}
        return map;
    }
}
"@

$asTask1 = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and
  $_.IsGenericMethodDefinition -and
  $_.GetGenericArguments().Count -eq 1 -and
  $_.GetParameters().Count -eq 1 -and
  $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
})[0]

$asStreamForRead = ([System.IO.WindowsRuntimeStreamExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsStreamForRead' -and
  $_.GetParameters().Count -eq 1
})[0]

$script:contentTypeProp = [Windows.Storage.Streams.IContentTypeProvider].GetProperty('ContentType')

$script:win32Players = @{
  'vlc'            = @{ label = 'VLC'; idleTitles = @('VLC media player'); strip = ' - VLC media player$' }
  'wmplayer'       = @{ label = 'Media Player'; idleTitles = @('Windows Media Player', 'Windows Media Player Legacy'); strip = ' - Windows Media Player$' }
  'mpc-hc'         = @{ label = 'MPC-HC'; idleTitles = @('Media Player Classic Home Cinema'); strip = ' - Media Player Classic Home Cinema$' }
  'mpc-hc64'       = @{ label = 'MPC-HC'; idleTitles = @('Media Player Classic Home Cinema'); strip = ' - Media Player Classic Home Cinema$' }
  'mpc-be'         = @{ label = 'MPC-BE'; idleTitles = @('MPC-BE'); strip = ' - MPC-BE.*$' }
  'mpc-be64'       = @{ label = 'MPC-BE'; idleTitles = @('MPC-BE'); strip = ' - MPC-BE.*$' }
  'potplayer'      = @{ label = 'PotPlayer'; idleTitles = @('PotPlayer'); strip = ' - PotPlayer$' }
  'potplayermini'  = @{ label = 'PotPlayer'; idleTitles = @('PotPlayer'); strip = ' - PotPlayer$' }
  'potplayermini64'= @{ label = 'PotPlayer'; idleTitles = @('PotPlayer'); strip = ' - PotPlayer$' }
  'mpv'            = @{ label = 'mpv'; idleTitles = @('mpv'); strip = ' - mpv$' }
  'foobar2000'     = @{ label = 'foobar2000'; idleTitles = @('foobar2000'); strip = '\s+\[foobar2000.*\]$' }
  'musicbee'       = @{ label = 'MusicBee'; idleTitles = @('MusicBee'); strip = ' - MusicBee$' }
  'aimp'           = @{ label = 'AIMP'; idleTitles = @('AIMP'); strip = ' - AIMP$' }
  'winamp'         = @{ label = 'Winamp'; idleTitles = @('Winamp'); strip = ' - Winamp.*$' }
}

function Await-WinRtOp {
  param($Op, [Type]$ResultType)
  if ($null -eq $Op -or $null -eq $asTask1) { return $null }
  $task = $asTask1.MakeGenericMethod($ResultType).Invoke($null, @($Op))
  return $task.GetAwaiter().GetResult()
}

function Get-ImageMimeType {
  param([byte[]]$Bytes)
  if ($null -eq $Bytes -or $Bytes.Length -lt 4) { return 'image/png' }
  if ($Bytes[0] -eq 0xFF -and $Bytes[1] -eq 0xD8 -and $Bytes[2] -eq 0xFF) { return 'image/jpeg' }
  if ($Bytes[0] -eq 0x89 -and $Bytes[1] -eq 0x50 -and $Bytes[2] -eq 0x4E -and $Bytes[3] -eq 0x47) { return 'image/png' }
  if ($Bytes[0] -eq 0x47 -and $Bytes[1] -eq 0x49 -and $Bytes[2] -eq 0x46) { return 'image/gif' }
  if ($Bytes.Length -ge 12 -and $Bytes[0] -eq 0x52 -and $Bytes[1] -eq 0x49 -and $Bytes[2] -eq 0x46 -and $Bytes[3] -eq 0x46) { return 'image/webp' }
  return 'image/png'
}

function Read-ThumbnailDataUrl {
  param($ThumbRef)
  if ($null -eq $ThumbRef -or $null -eq $asStreamForRead) { return $null }
  $stream = $null
  $netStream = $null
  $ms = $null
  try {
    $stream = Await-WinRtOp ($ThumbRef.OpenReadAsync()) ([Windows.Storage.Streams.IRandomAccessStreamWithContentType])
    if ($null -eq $stream) { return $null }
    $winrtContentType = $null
    try {
      if ($null -ne $script:contentTypeProp) {
        $winrtContentType = [string]$script:contentTypeProp.GetValue($stream)
      }
    } catch {}
    $netStream = $asStreamForRead.Invoke($null, @($stream))
    if ($null -eq $netStream) { return $null }
    $ms = New-Object System.IO.MemoryStream
    $netStream.CopyTo($ms)
    $bytes = $ms.ToArray()
    if ($bytes.Length -eq 0 -or $bytes.Length -gt 4194304) { return $null }
    $mime = if ($winrtContentType -and $winrtContentType.StartsWith('image/')) {
      $winrtContentType
    } else {
      Get-ImageMimeType $bytes
    }
    return "data:$mime;base64," + [Convert]::ToBase64String($bytes)
  } catch {
    return $null
  } finally {
    try { if ($null -ne $ms) { $ms.Dispose() } } catch {}
    try { if ($null -ne $netStream) { $netStream.Dispose() } } catch {}
    try {
      if ($null -ne $stream) {
        if ($stream -is [System.IDisposable]) {
          ([System.IDisposable]$stream).Dispose()
        }
        if ([System.Runtime.InteropServices.Marshal]::IsComObject($stream)) {
          [void][System.Runtime.InteropServices.Marshal]::ReleaseComObject($stream)
        }
      }
    } catch {}
  }
}

function Format-SourceAppName {
  param([string]$RawId)
  if ([string]::IsNullOrWhiteSpace($RawId)) { return 'Media' }
  $lower = $RawId.ToLowerInvariant()
  if ($lower -match 'chrome') { return 'Chrome' }
  if ($lower -match 'msedge|edge') { return 'Edge' }
  if ($lower -match 'firefox') { return 'Firefox' }
  if ($lower -match 'spotify') { return 'Spotify' }
  if ($lower -match 'vlc') { return 'VLC' }
  if ($lower -match 'applemusic|itunes') { return 'Apple Music' }
  if ($lower -match 'zunemusic|microsoft\.media|mediaplayer') { return 'Media Player' }
  if ($lower -match 'brave') { return 'Brave' }
  if ($lower -match 'arc') { return 'Arc' }
  if ($lower -match 'tidal') { return 'TIDAL' }

  $clean = $RawId
  if ($clean.Contains('!')) { $clean = $clean.Split('!')[0] }
  if ($clean.Contains('_')) { $clean = $clean.Split('_')[0] }
  if ($clean.Contains('\') -or $clean.Contains('/')) {
    $clean = [System.IO.Path]::GetFileNameWithoutExtension($clean)
  } elseif ($clean.Contains('.')) {
    $parts = $clean.Split('.')
    $last = $parts[$parts.Length - 1]
    if ($last -ieq 'exe' -and $parts.Length -ge 2) {
      $clean = $parts[$parts.Length - 2]
    } else {
      $clean = $last
    }
  }
  if ([string]::IsNullOrWhiteSpace($clean)) { return 'Media' }
  return $clean.Substring(0, 1).ToUpper() + $clean.Substring(1)
}

$script:thumbCache = @{}
$script:lastTrackedSessions = @{}
$script:lastSnapshotSignature = ''
$script:win32SessionStates = @{}
$script:vlcHost = if ($env:WINDAI_VLC_HOST) { $env:WINDAI_VLC_HOST } else { '127.0.0.1' }
$script:vlcPort = if ($env:WINDAI_VLC_PORT) { $env:WINDAI_VLC_PORT } else { '48924' }
$script:vlcPass = if ($env:WINDAI_VLC_PASS) { $env:WINDAI_VLC_PASS } else { '' }
$script:vlcAuthHeader = if ($script:vlcPass) {
  'Basic ' + [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes(':' + $script:vlcPass))
} else { '' }

function Invoke-VlcHttpRequest {
  param([string]$Query = '')
  if ([string]::IsNullOrEmpty($script:vlcAuthHeader)) { return $null }
  $url = "http://$($script:vlcHost):$($script:vlcPort)/requests/status.json$Query"
  $resp = $null
  $stream = $null
  $reader = $null
  try {
    $req = [System.Net.WebRequest]::Create($url)
    $req.Method = 'GET'
    $req.Timeout = 350
    $req.Headers['Authorization'] = $script:vlcAuthHeader
    $resp = $req.GetResponse()
    $stream = $resp.GetResponseStream()
    $reader = New-Object System.IO.StreamReader($stream, [System.Text.Encoding]::UTF8)
    $body = $reader.ReadToEnd()
    if ([string]::IsNullOrWhiteSpace($body)) { return $null }
    return ($body | ConvertFrom-Json)
  } catch {
    return $null
  } finally {
    try { if ($null -ne $reader) { $reader.Dispose() } } catch {}
    try { if ($null -ne $stream) { $stream.Dispose() } } catch {}
    try { if ($null -ne $resp) { $resp.Close() } } catch {}
  }
}

function Read-VlcArtDataUrl {
  if ([string]::IsNullOrEmpty($script:vlcAuthHeader)) { return $null }
  $url = "http://$($script:vlcHost):$($script:vlcPort)/art"
  $resp = $null
  $stream = $null
  $ms = $null
  try {
    $req = [System.Net.WebRequest]::Create($url)
    $req.Method = 'GET'
    $req.Timeout = 450
    $req.Headers['Authorization'] = $script:vlcAuthHeader
    $resp = $req.GetResponse()
    $stream = $resp.GetResponseStream()
    $ms = New-Object System.IO.MemoryStream
    $stream.CopyTo($ms)
    $bytes = $ms.ToArray()
    if ($bytes.Length -eq 0 -or $bytes.Length -gt 4194304) { return $null }
    $ct = $resp.ContentType
    $mime = if ($ct -and $ct.StartsWith('image/')) { $ct.Split(';')[0].Trim() } else { Get-ImageMimeType $bytes }
    return "data:$mime;base64," + [Convert]::ToBase64String($bytes)
  } catch {
    return $null
  } finally {
    try { if ($null -ne $ms) { $ms.Dispose() } } catch {}
    try { if ($null -ne $stream) { $stream.Dispose() } } catch {}
    try { if ($null -ne $resp) { $resp.Close() } } catch {}
  }
}

$manager = Await-WinRtOp ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])

function Read-AllSessionSnapshots {
  param($Manager)

  $resultList = New-Object System.Collections.ArrayList
  $activeIds = New-Object System.Collections.Generic.HashSet[string]
  $seenSessionIds = New-Object System.Collections.Generic.HashSet[string]
  $coveredLabels = New-Object System.Collections.Generic.HashSet[string]
  $nowMs = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()

  # 1. Windows GSMTC Sessions
  if ($null -ne $Manager) {
    $sessions = $Manager.GetSessions()
    if ($null -ne $sessions) {
      foreach ($session in $sessions) {
        try {
          $rawAumid = [string]$session.SourceAppUserModelId
          if ([string]::IsNullOrWhiteSpace($rawAumid)) { continue }
          $sessionId = "gsmtc:$rawAumid"
          if (-not $seenSessionIds.Add($sessionId)) { continue }

          $playbackInfo = $session.GetPlaybackInfo()
          $rawStatus = if ($null -ne $playbackInfo) { $playbackInfo.PlaybackStatus.ToString() } else { 'Closed' }
          if ($rawStatus -ne 'Playing' -and $rawStatus -ne 'Paused') {
            continue
          }
          $status = if ($rawStatus -eq 'Playing') { 'playing' } else { 'paused' }

          $props = $null
          try {
            $props = Await-WinRtOp ($session.TryGetMediaPropertiesAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties])
          } catch {}

          $title = if ($null -ne $props -and $props.Title) { [string]$props.Title } else { '' }
          $artist = if ($null -ne $props -and $props.Artist) { [string]$props.Artist } else { '' }

          if ([string]::IsNullOrWhiteSpace($title)) {
            continue
          }

          # Drop stale GSMTC ghost if a known desktop player process is no longer running
          $lowerAumid = $rawAumid.ToLowerInvariant()
          $checkProc = if ($lowerAumid -match 'vlc') { 'vlc' }
            elseif ($lowerAumid -match 'spotify') { 'Spotify' }
            elseif ($lowerAumid -match 'chrome') { 'chrome' }
            elseif ($lowerAumid -match 'msedge') { 'msedge' }
            elseif ($lowerAumid -match 'firefox') { 'firefox' }
            elseif ($lowerAumid -match 'brave') { 'brave' }
            else { $null }
          if ($null -ne $checkProc) {
            $alive = Get-Process -Name $checkProc -ErrorAction SilentlyContinue
            if ($null -eq $alive) { continue }
          }

          [void]$activeIds.Add($sessionId)
          $sourceLabel = Format-SourceAppName $rawAumid
          [void]$coveredLabels.Add($sourceLabel.ToLowerInvariant())

          $canNext = $true
          $canPrev = $true
          $canSeek = $true
          if ($null -ne $playbackInfo -and $null -ne $playbackInfo.Controls) {
            $canNext = [bool]$playbackInfo.Controls.IsNextEnabled
            $canPrev = [bool]$playbackInfo.Controls.IsPreviousEnabled
            $canSeek = [bool]$playbackInfo.Controls.IsPlaybackPositionEnabled
          }

          $timeline = $session.GetTimelineProperties()
          $durationSec = 0.0
          $positionSec = 0.0
          $lastUpdatedMs = $nowMs

          if ($null -ne $timeline) {
            $start = $timeline.StartTime
            $end = $timeline.EndTime
            $pos = $timeline.Position
            $durationSec = [Math]::Max(0.0, [Math]::Round(($end - $start).TotalSeconds, 2))
            $rawPosSec = [Math]::Max(0.0, ($pos - $start).TotalSeconds)

            $updated = $timeline.LastUpdatedTime
            if ($null -ne $updated -and $updated.Year -gt 1970) {
              $lastUpdatedMs = $updated.ToUnixTimeMilliseconds()
              if ($status -eq 'playing') {
                $elapsedSinceUpdate = [Math]::Max(0.0, ($nowMs - $lastUpdatedMs) / 1000.0)
                $positionSec = $rawPosSec + $elapsedSinceUpdate
              } else {
                $positionSec = $rawPosSec
              }
            } else {
              $positionSec = $rawPosSec
            }

            if ($durationSec -gt 0) {
              $positionSec = [Math]::Min($durationSec, $positionSec)
            }
            $positionSec = [Math]::Round($positionSec, 2)
          }

          $trackKey = "$sessionId|$title|$artist"
          $entry = $script:thumbCache[$sessionId]
          if ($null -eq $entry -or $entry.key -ne $trackKey) {
            $prevUrl = if ($null -ne $entry) { $entry.dataUrl } else { $null }
            $entry = @{
              key = $trackKey
              dataUrl = $null
              prevDataUrl = $prevUrl
              retries = 0
            }
            $script:thumbCache[$sessionId] = $entry
          }

          if ([string]::IsNullOrEmpty($entry.dataUrl) -and $entry.retries -lt 8) {
            $entry.retries = [int]$entry.retries + 1
            if ($null -ne $props -and $null -ne $props.Thumbnail) {
              $readThumb = Read-ThumbnailDataUrl $props.Thumbnail
              if (-not [string]::IsNullOrEmpty($readThumb)) {
                $isStaleSame = ($null -ne $entry.prevDataUrl) -and ($readThumb -eq $entry.prevDataUrl) -and ($entry.retries -lt 3)
                if (-not $isStaleSame) {
                  $entry.dataUrl = $readThumb
                  $entry.prevDataUrl = $null
                }
              }
            }
          }

          $item = [ordered]@{
            id = $sessionId
            sourceLabel = $sourceLabel
            title = if ($title) { $title } else { $sourceLabel }
            artist = if ($artist) { $artist } else { $sourceLabel }
            status = $status
            positionSec = $positionSec
            durationSec = $durationSec
            lastUpdatedMs = $nowMs
            thumbnailUrl = $entry.dataUrl
            canNext = $canNext
            canPrev = $canPrev
            canSeek = $canSeek
          }
          [void]$resultList.Add($item)
        } catch {}
      }
    }
  }

  # 2. Classic Win32 Media Players (VLC, Legacy WMP, MPC-HC, PotPlayer, mpv, foobar2000, etc.) via CoreAudio + Window Title
  $nextWin32States = @{}
  try {
    $audioMap = [WindAiWin32Media]::GetAudioPidStates()
    $procs = [System.Diagnostics.Process]::GetProcesses()
    foreach ($proc in $procs) {
      try {
        $pName = $proc.ProcessName.ToLowerInvariant()
        $cfg = $script:win32Players[$pName]
        if ($null -eq $cfg) { continue }

        $sourceLabel = [string]$cfg.label
        if ($coveredLabels.Contains($sourceLabel.ToLowerInvariant())) { continue }

        $sessionId = "win32:$pName"
        if (-not $seenSessionIds.Add($sessionId)) { continue }

        $hwnd = $proc.MainWindowHandle
        $rawTitle = [string]$proc.MainWindowTitle
        $isIdleTitle = $false
        if (-not [string]::IsNullOrWhiteSpace($rawTitle)) {
          foreach ($idle in $cfg.idleTitles) {
            if ($rawTitle.Trim() -ieq $idle) {
              $isIdleTitle = $true
              break
            }
          }
        }

        $audioLevel = 0
        $null = $audioMap.TryGetValue([uint32]$proc.Id, [ref]$audioLevel)

        $vlcStatus = if ($pName -eq 'vlc') { Invoke-VlcHttpRequest '' } else { $null }
        if ($null -eq $vlcStatus) {
          if ($hwnd -eq [IntPtr]::Zero) { continue }
          if ([string]::IsNullOrWhiteSpace($rawTitle)) { continue }
          if ($isIdleTitle -and $audioLevel -lt 2) { continue }
        }

        $cleanTitle = ($rawTitle -replace $cfg.strip, '').Trim()
        if ([string]::IsNullOrWhiteSpace($cleanTitle)) {
          $cleanTitle = $sourceLabel
        }

        $status = if ($audioLevel -ge 2) { 'playing' } else { 'paused' }
        $positionSec = 0.0
        $durationSec = 0.0
        $canSeek = $false
        $artist = $sourceLabel
        $thumbUrl = $null
        $httpActive = $false
        $statusNote = $null

        if ($pName -eq 'vlc') {
          if ($null -ne $vlcStatus) {
            $httpActive = $true
            $vlcStateStr = [string]$vlcStatus.state
            if ($vlcStateStr -eq 'stopped' -and $audioLevel -lt 2) {
              continue
            }

            $meta = $null
            try { $meta = $vlcStatus.information.category.meta } catch {}
            if ($null -ne $meta) {
              if ($meta.title -and -not [string]::IsNullOrWhiteSpace([string]$meta.title)) {
                $cleanTitle = [string]$meta.title
              } elseif ($meta.filename -and -not [string]::IsNullOrWhiteSpace([string]$meta.filename) -and ($isIdleTitle -or [string]::IsNullOrWhiteSpace($rawTitle))) {
                $cleanTitle = [string]$meta.filename
              }
              if ($meta.artist -and -not [string]::IsNullOrWhiteSpace([string]$meta.artist)) {
                $artist = [string]$meta.artist
              } elseif ($meta.album -and -not [string]::IsNullOrWhiteSpace([string]$meta.album)) {
                $artist = [string]$meta.album
              }
            }

            $status = if ($vlcStateStr -eq 'playing' -or $audioLevel -ge 2) { 'playing' } else { 'paused' }
            $rawLen = 0.0
            try { $rawLen = [double]$vlcStatus.length } catch {}
            $durationSec = [Math]::Max(0.0, [Math]::Round($rawLen, 2))

            $rawFrac = -1.0
            try { $rawFrac = [double]$vlcStatus.position } catch {}
            $rawTime = 0.0
            try { $rawTime = [double]$vlcStatus.time } catch {}
            if ($durationSec -gt 0 -and $rawFrac -ge 0) {
              $positionSec = [Math]::Min($durationSec, [Math]::Round($rawFrac * $durationSec, 2))
            } else {
              $positionSec = [Math]::Max(0.0, [Math]::Round($rawTime, 2))
              if ($durationSec -gt 0) {
                $positionSec = [Math]::Min($durationSec, $positionSec)
              }
            }
            $canSeek = ($durationSec -gt 0)

            $vlcTrackKey = "$sessionId|$cleanTitle|$artist"
            $entry = $script:thumbCache[$sessionId]
            if ($null -eq $entry -or $entry.key -ne $vlcTrackKey) {
              $entry = @{
                key = $vlcTrackKey
                dataUrl = $null
                retries = 0
              }
              $script:thumbCache[$sessionId] = $entry
            }
            if ([string]::IsNullOrEmpty($entry.dataUrl) -and $entry.retries -lt 3) {
              $entry.retries = [int]$entry.retries + 1
              $artUrl = Read-VlcArtDataUrl
              if (-not [string]::IsNullOrEmpty($artUrl)) {
                $entry.dataUrl = $artUrl
              }
            }
            $thumbUrl = $entry.dataUrl
          } else {
            $statusNote = 'Reopen VLC to seek'
          }
        }

        $nextWin32States[$sessionId] = @{
          hwnd = $hwnd
          status = $status
          httpActive = $httpActive
        }

        [void]$activeIds.Add($sessionId)
        $item = [ordered]@{
          id = $sessionId
          sourceLabel = $sourceLabel
          title = $cleanTitle
          artist = $artist
          status = $status
          positionSec = $positionSec
          durationSec = $durationSec
          lastUpdatedMs = $nowMs
          thumbnailUrl = $thumbUrl
          canNext = $true
          canPrev = $true
          canSeek = $canSeek
          statusNote = $statusNote
        }
        [void]$resultList.Add($item)
      } catch {}
    }
  } catch {}
  $script:win32SessionStates = $nextWin32States

  # Prune stale thumbnail entries for closed sessions
  $staleKeys = @()
  foreach ($k in $script:thumbCache.Keys) {
    if (-not $activeIds.Contains([string]$k)) {
      $staleKeys += $k
    }
  }
  foreach ($sk in $staleKeys) {
    $script:thumbCache.Remove($sk)
  }

  return ,([object[]]$resultList.ToArray())
}

function Find-TargetSession {
  param($Manager, [string]$SessionId)
  if ($null -eq $Manager -or [string]::IsNullOrWhiteSpace($SessionId)) { return $null }
  if (-not $SessionId.StartsWith('gsmtc:')) { return $null }
  $targetAumid = $SessionId.Substring(6)
  $sessions = $Manager.GetSessions()
  if ($null -eq $sessions) { return $null }
  foreach ($s in $sessions) {
    try {
      if ([string]$s.SourceAppUserModelId -eq $targetAumid) {
        return $s
      }
    } catch {}
  }
  return $null
}

function Invoke-Win32Command {
  param([string]$SessionId, [string]$Action, [double]$SeekSec = -1)
  $info = $script:win32SessionStates[$SessionId]
  if ($null -eq $info) { return $false }

  if ($SessionId -eq 'win32:vlc' -and $info.httpActive) {
    $query = switch ($Action) {
      'toggle' { '?command=pl_pause' }
      'play' { '?command=pl_forceresume' }
      'pause' { '?command=pl_forcepause' }
      'next' { '?command=pl_next' }
      'previous' { '?command=pl_previous' }
      'seek' {
        if ($SeekSec -ge 0) {
          $secInt = [int][Math]::Round($SeekSec)
          "?command=seek&val=$secInt"
        } else { $null }
      }
      default { $null }
    }
    if (-not [string]::IsNullOrEmpty($query)) {
      $res = Invoke-VlcHttpRequest $query
      if ($null -ne $res) { return $true }
    }
  }

  if ($info.hwnd -eq [IntPtr]::Zero) { return $false }
  $hwnd = $info.hwnd
  $curStatus = [string]$info.status
  switch ($Action) {
    'toggle' {
      [WindAiWin32Media]::SendAppCommand($hwnd, 14)
      return $true
    }
    'pause' {
      if ($curStatus -eq 'playing') {
        [WindAiWin32Media]::SendAppCommand($hwnd, 14)
        return $true
      }
      return $false
    }
    'play' {
      if ($curStatus -ne 'playing') {
        [WindAiWin32Media]::SendAppCommand($hwnd, 14)
        return $true
      }
      return $false
    }
    'next' {
      [WindAiWin32Media]::SendAppCommand($hwnd, 11)
      return $true
    }
    'previous' {
      [WindAiWin32Media]::SendAppCommand($hwnd, 12)
      return $true
    }
  }
  return $false
}

function Emit-PruneSession {
  param([string]$SessionId)
  if ([string]::IsNullOrWhiteSpace($SessionId)) { return }
  $script:thumbCache.Remove($SessionId)
  $script:win32SessionStates.Remove($SessionId)
  $payload = [ordered]@{
    type = 'prune'
    sessionId = $SessionId
  }
  $json = $payload | ConvertTo-Json -Compress
  [Console]::Out.WriteLine($json)
  [Console]::Out.Flush()
}

function Invoke-MediaCommand {
  param($Manager, [string]$JsonLine)
  if ([string]::IsNullOrWhiteSpace($JsonLine)) { return $false }
  try {
    $cmd = $JsonLine | ConvertFrom-Json

    if ($cmd.action -eq 'pauseOthers') {
      $keepId = if ($cmd.keepSessionId) { [string]$cmd.keepSessionId } else { '' }
      $keepAumid = if ($keepId.StartsWith('gsmtc:')) { $keepId.Substring(6) } else { '' }
      $pausedAny = $false

      if ($null -ne $Manager) {
        $sessions = $Manager.GetSessions()
        if ($null -ne $sessions) {
          foreach ($s in $sessions) {
            try {
              $aumid = [string]$s.SourceAppUserModelId
              if ($aumid -ne $keepAumid) {
                $info = $s.GetPlaybackInfo()
                if ($null -ne $info -and $info.PlaybackStatus.ToString() -eq 'Playing') {
                  Await-WinRtOp ($s.TryPauseAsync()) ([bool]) | Out-Null
                  $pausedAny = $true
                }
              }
            } catch {}
          }
        }
      }

      foreach ($winId in @($script:win32SessionStates.Keys)) {
        if ([string]$winId -ne $keepId) {
          if (Invoke-Win32Command ([string]$winId) 'pause') {
            $pausedAny = $true
          }
        }
      }

      return $pausedAny
    }

    if (-not $cmd.sessionId) { return $false }
    $sid = [string]$cmd.sessionId

    if ($sid.StartsWith('win32:')) {
      $rawSeek = if ($null -ne $cmd.seekSec) { [double]$cmd.seekSec } elseif ($null -ne $cmd.positionSec) { [double]$cmd.positionSec } else { -1 }
      $winOk = Invoke-Win32Command $sid ([string]$cmd.action) $rawSeek
      if (-not $winOk) {
        Emit-PruneSession $sid
        return $true
      }
      return $true
    }

    if ($null -eq $Manager) {
      Emit-PruneSession $sid
      return $true
    }
    $targetSession = Find-TargetSession $Manager $sid
    if ($null -eq $targetSession) {
      Emit-PruneSession $sid
      return $true
    }

    $ok = $false
    try {
      switch ($cmd.action) {
        'toggle' {
          $ok = [bool](Await-WinRtOp ($targetSession.TryTogglePlayPauseAsync()) ([bool]))
        }
        'pause' {
          $ok = [bool](Await-WinRtOp ($targetSession.TryPauseAsync()) ([bool]))
        }
        'play' {
          $ok = [bool](Await-WinRtOp ($targetSession.TryPlayAsync()) ([bool]))
        }
        'next' {
          $ok = [bool](Await-WinRtOp ($targetSession.TrySkipNextAsync()) ([bool]))
        }
        'previous' {
          $ok = [bool](Await-WinRtOp ($targetSession.TrySkipPreviousAsync()) ([bool]))
        }
        'seek' {
          $timeline = $targetSession.GetTimelineProperties()
          $startTicks = if ($null -ne $timeline) { $timeline.StartTime.Ticks } else { [int64]0 }
          $rawSeek = if ($null -ne $cmd.seekSec) { [double]$cmd.seekSec } else { [double]$cmd.positionSec }
          if ($rawSeek -lt 0) { $rawSeek = 0 }
          $targetTicks = $startTicks + [int64]([Math]::Round($rawSeek * 10000000.0))
          $ok = [bool](Await-WinRtOp ($targetSession.TryChangePlaybackPositionAsync($targetTicks)) ([bool]))
        }
      }
    } catch {
      $ok = $false
    }

    if (-not $ok) {
      # Verify if session is gone/stopped/closed or its desktop app exited; prune dead sessions immediately
      $stillAlive = $false
      try {
        $recheck = Find-TargetSession $Manager $sid
        if ($null -ne $recheck) {
          $info = $recheck.GetPlaybackInfo()
          $st = if ($null -ne $info) { $info.PlaybackStatus.ToString() } else { 'Closed' }
          if ($st -eq 'Playing' -or $st -eq 'Paused') {
            $la = $sid.Substring(6).ToLowerInvariant()
            $procName = if ($la -match 'vlc') { 'vlc' }
              elseif ($la -match 'spotify') { 'Spotify' }
              elseif ($la -match 'chrome') { 'chrome' }
              elseif ($la -match 'msedge') { 'msedge' }
              elseif ($la -match 'firefox') { 'firefox' }
              elseif ($la -match 'brave') { 'brave' }
              else { $null }
            if ($null -eq $procName -or $null -ne (Get-Process -Name $procName -ErrorAction SilentlyContinue)) {
              $stillAlive = $true
            }
          }
        }
      } catch {
        $stillAlive = $false
      }
      if (-not $stillAlive) {
        Emit-PruneSession $sid
      }
    }
    return $true
  } catch {}
  return $false
}

function Build-Signature {
  param([object[]]$Sessions)
  $nowMs = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  $parts = New-Object System.Collections.ArrayList
  $nextTracked = @{}

  foreach ($s in $Sessions) {
    $id = [string]$s.id
    $prev = $script:lastTrackedSessions[$id]
    $posJumped = $false
    if ($null -ne $prev) {
      $expected = if ($prev.status -eq 'playing' -and $s.status -eq 'playing') {
        $prev.pos + (($nowMs - $prev.ms) / 1000.0)
      } else {
        $prev.pos
      }
      if ([Math]::Abs([double]$s.positionSec - $expected) -gt 1.8) {
        $posJumped = $true
      }
    } else {
      $posJumped = $true
    }

    $nextTracked[$id] = @{
      pos = [double]$s.positionSec
      ms = [double]$s.lastUpdatedMs
      status = [string]$s.status
      lastJumpFlag = if ($posJumped) { [Math]::Round([double]$s.positionSec) } else { $prev.lastJumpFlag }
    }

    $jumpToken = if ($posJumped) { [Math]::Round([double]$s.positionSec) } else { $prev.lastJumpFlag }
    $hasThumb = -not [string]::IsNullOrEmpty($s.thumbnailUrl)
    [void]$parts.Add("$id|$($s.title)|$($s.artist)|$($s.status)|$($s.durationSec)|$($s.canSeek)|$($s.statusNote)|$hasThumb|$jumpToken")
  }

  $script:lastTrackedSessions = $nextTracked
  return ($parts -join ';;')
}

$stdinReader = [WindAiStdinReader]::new()
$forceEmit = $true

while ($true) {
  if ($null -eq $manager) {
    try {
      $manager = Await-WinRtOp ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])
    } catch {}
  }

  $sessions = Read-AllSessionSnapshots $manager
  $sig = Build-Signature $sessions

  if ($forceEmit -or $sig -ne $script:lastSnapshotSignature) {
    $script:lastSnapshotSignature = $sig
    $forceEmit = $false
    $payload = [ordered]@{
      type = 'sessions'
      sessions = $sessions
    }
    $json = $payload | ConvertTo-Json -Depth 4 -Compress
    [Console]::Out.WriteLine($json)
    [Console]::Out.Flush()
  }

  $null = $stdinReader.Signal.WaitOne(750)

  $line = $null
  $hadCmd = $false
  while ($stdinReader.Lines.TryDequeue([ref]$line)) {
    if (Invoke-MediaCommand $manager $line) {
      $hadCmd = $true
    }
  }

  if ($stdinReader.IsClosed -and $stdinReader.Lines.IsEmpty) {
    break
  }

  if ($hadCmd) {
    Start-Sleep -Milliseconds 120
    $forceEmit = $true
  }
}
