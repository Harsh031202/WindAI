using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Forms;
using System.Windows.Interop;
using System.Windows.Media;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.Wpf;
using Microsoft.Win32;

[assembly: AssemblyTitle("WindAI Setup")]
[assembly: AssemblyProduct("WindAI")]
[assembly: AssemblyCompany("WindAI")]

namespace WindAISetup
{
    internal static class NativeMethods
    {
        public const int WM_NCLBUTTONDOWN = 0x00A1;
        public const int HTCAPTION = 0x0002;
        public const int VK_LBUTTON = 0x01;
        public const int MOVEFILE_DELAY_UNTIL_REBOOT = 0x00000004;

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        public static extern bool SetDllDirectory(string lpPathName);

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        public static extern bool MoveFileExW(string lpExistingFileName, string lpNewFileName, int dwFlags);

        [DllImport("user32.dll")]
        public static extern bool ReleaseCapture();

        [StructLayout(LayoutKind.Sequential)]
        public struct Margins
        {
            public int Left, Right, Top, Bottom;
        }

        [DllImport("dwmapi.dll")]
        public static extern int DwmExtendFrameIntoClientArea(IntPtr hWnd, ref Margins margins);

        public const uint PF_AVX2 = 40;

        [DllImport("kernel32.dll")]
        public static extern bool IsProcessorFeaturePresent(uint feature);

        [DllImport("gdi32.dll")]
        public static extern IntPtr CreateRectRgn(int left, int top, int right, int bottom);

        [DllImport("user32.dll")]
        public static extern int SetWindowRgn(IntPtr hWnd, IntPtr region, bool redraw);

        [DllImport("user32.dll")]
        public static extern IntPtr SendMessage(IntPtr hWnd, int Msg, IntPtr wParam, IntPtr lParam);

        [DllImport("user32.dll")]
        public static extern short GetAsyncKeyState(int vKey);
    }

    internal sealed class Win32WindowOwner : System.Windows.Forms.IWin32Window
    {
        private readonly IntPtr _handle;

        public Win32WindowOwner(IntPtr handle)
        {
            _handle = handle;
        }

        public IntPtr Handle
        {
            get { return _handle; }
        }
    }

    internal static class SimpleJsonFormatter
    {
        public static string PrettyPrint(string json)
        {
            if (string.IsNullOrEmpty(json))
            {
                return "{}";
            }

            StringBuilder sb = new StringBuilder(json.Length * 2);
            int indent = 0;
            bool inString = false;
            bool escape = false;

            for (int i = 0; i < json.Length; i++)
            {
                char ch = json[i];
                if (inString)
                {
                    sb.Append(ch);
                    if (escape)
                    {
                        escape = false;
                    }
                    else if (ch == '\\')
                    {
                        escape = true;
                    }
                    else if (ch == '"')
                    {
                        inString = false;
                    }
                    continue;
                }

                switch (ch)
                {
                    case '"':
                        inString = true;
                        sb.Append(ch);
                        break;
                    case '{':
                    case '[':
                        sb.Append(ch);
                        if (NextNonWhitespace(json, i + 1) == (ch == '{' ? '}' : ']'))
                        {
                            // Keep empty objects/arrays compact
                        }
                        else
                        {
                            indent++;
                            sb.Append("\r\n");
                            AppendIndent(sb, indent);
                        }
                        break;
                    case '}':
                    case ']':
                        char prev = PrevNonWhitespace(json, i - 1);
                        if (prev != (ch == '}' ? '{' : '['))
                        {
                            indent = Math.Max(0, indent - 1);
                            sb.Append("\r\n");
                            AppendIndent(sb, indent);
                        }
                        sb.Append(ch);
                        break;
                    case ',':
                        sb.Append(ch);
                        sb.Append("\r\n");
                        AppendIndent(sb, indent);
                        break;
                    case ':':
                        sb.Append(": ");
                        break;
                    default:
                        if (!char.IsWhiteSpace(ch))
                        {
                            sb.Append(ch);
                        }
                        break;
                }
            }

            sb.Append("\r\n");
            return sb.ToString();
        }

        private static void AppendIndent(StringBuilder sb, int level)
        {
            for (int i = 0; i < level; i++)
            {
                sb.Append("  ");
            }
        }

        private static char NextNonWhitespace(string s, int start)
        {
            for (int i = start; i < s.Length; i++)
            {
                if (!char.IsWhiteSpace(s[i]))
                {
                    return s[i];
                }
            }
            return '\0';
        }

        private static char PrevNonWhitespace(string s, int start)
        {
            for (int i = start; i >= 0; i--)
            {
                if (!char.IsWhiteSpace(s[i]))
                {
                    return s[i];
                }
            }
            return '\0';
        }
    }

    internal sealed class ChromeExtensionDetector : IDisposable
    {
        private const int BridgePort = 48923;
        private const string WsMagicGuid = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
        private const int MaxFrameBytes = 256 * 1024;
        private const int PrefsPollIntervalMs = 1500;

        private readonly string _extDirNormalized;
        private readonly string _extDirLower;
        private readonly string _extFolderLeafLower;
        private readonly string _expectedToken;
        private readonly Action _onDetected;
        private readonly JavaScriptSerializer _json = new JavaScriptSerializer();
        private readonly object _clientsLock = new object();
        private readonly List<TcpClient> _activeClients = new List<TcpClient>();

        private CancellationTokenSource _cts;
        private TcpListener _listener;
        private Thread _wsThread;
        private Thread _prefsThread;
        private int _detectedFlag;
        private int _stoppedFlag;

        public ChromeExtensionDetector(string extDir, string expectedToken, Action onDetected)
        {
            _extDirNormalized = NormalizeDirPath(extDir);
            _extDirLower = _extDirNormalized.ToLowerInvariant();
            string leaf = Path.GetFileName(_extDirNormalized);
            _extFolderLeafLower = string.IsNullOrEmpty(leaf) ? "chrome-island-bridge" : leaf.ToLowerInvariant();
            _expectedToken = expectedToken ?? string.Empty;
            _onDetected = onDetected;
        }

        public void Start()
        {
            _cts = new CancellationTokenSource();
            CancellationToken token = _cts.Token;

            try
            {
                _listener = new TcpListener(IPAddress.Loopback, BridgePort);
                _listener.Start();
            }
            catch
            {
                _listener = null;
            }

            if (_listener != null)
            {
                _wsThread = new Thread(delegate() { RunAcceptLoop(token); });
                _wsThread.IsBackground = true;
                _wsThread.Start();
            }

            _prefsThread = new Thread(delegate() { RunPreferencesPollLoop(token); });
            _prefsThread.IsBackground = true;
            _prefsThread.Start();
        }

        public void Stop()
        {
            if (Interlocked.Exchange(ref _stoppedFlag, 1) != 0)
            {
                return;
            }

            try
            {
                if (_cts != null)
                {
                    _cts.Cancel();
                }
            }
            catch
            {
            }

            TcpListener listener = _listener;
            _listener = null;
            if (listener != null)
            {
                try
                {
                    listener.Stop();
                }
                catch
                {
                }
            }

            lock (_clientsLock)
            {
                for (int i = 0; i < _activeClients.Count; i++)
                {
                    CloseClientQuietly(_activeClients[i]);
                }
                _activeClients.Clear();
            }

            try
            {
                if (_wsThread != null && _wsThread.IsAlive && Thread.CurrentThread != _wsThread)
                {
                    _wsThread.Join(500);
                }
            }
            catch
            {
            }

            try
            {
                if (_prefsThread != null && _prefsThread.IsAlive && Thread.CurrentThread != _prefsThread)
                {
                    _prefsThread.Join(350);
                }
            }
            catch
            {
            }

            try
            {
                if (_cts != null)
                {
                    _cts.Dispose();
                    _cts = null;
                }
            }
            catch
            {
            }
        }

        public void Dispose()
        {
            Stop();
        }

        private void TriggerDetected()
        {
            if (Interlocked.CompareExchange(ref _detectedFlag, 1, 0) != 0)
            {
                return;
            }

            // Release port 48923 immediately before notifying UI
            ThreadPool.QueueUserWorkItem(delegate(object state)
            {
                Stop();
                if (_onDetected != null)
                {
                    _onDetected();
                }
            });
        }

        private void RunAcceptLoop(CancellationToken token)
        {
            while (!token.IsCancellationRequested)
            {
                TcpListener listener = _listener;
                if (listener == null)
                {
                    break;
                }

                TcpClient client = null;
                try
                {
                    client = listener.AcceptTcpClient();
                }
                catch
                {
                    break;
                }

                if (token.IsCancellationRequested)
                {
                    CloseClientQuietly(client);
                    break;
                }

                lock (_clientsLock)
                {
                    _activeClients.Add(client);
                }

                TcpClient captured = client;
                ThreadPool.QueueUserWorkItem(delegate(object state)
                {
                    HandleWebSocketClient(captured, token);
                });
            }
        }

        private void HandleWebSocketClient(TcpClient client, CancellationToken token)
        {
            try
            {
                client.ReceiveTimeout = 2000;
                client.SendTimeout = 2000;
                NetworkStream stream = client.GetStream();

                string requestHeaders = ReadHttpHeaders(stream, token);
                if (string.IsNullOrEmpty(requestHeaders))
                {
                    return;
                }

                string wsKey = ExtractHeaderValue(requestHeaders, "Sec-WebSocket-Key");
                if (string.IsNullOrEmpty(wsKey))
                {
                    return;
                }

                string acceptKey = ComputeWebSocketAccept(wsKey);
                string handshake =
                    "HTTP/1.1 101 Switching Protocols\r\n" +
                    "Upgrade: websocket\r\n" +
                    "Connection: Upgrade\r\n" +
                    "Sec-WebSocket-Accept: " + acceptKey + "\r\n\r\n";
                byte[] handshakeBytes = Encoding.ASCII.GetBytes(handshake);
                stream.Write(handshakeBytes, 0, handshakeBytes.Length);
                stream.Flush();

                MemoryStream textBuffer = new MemoryStream();
                while (!token.IsCancellationRequested && Volatile.Read(ref _detectedFlag) == 0)
                {
                    byte[] header = ReadExactWithTimeout(stream, 2, token);
                    if (header == null)
                    {
                        break;
                    }

                    bool fin = (header[0] & 0x80) != 0;
                    int opcode = header[0] & 0x0F;
                    bool masked = (header[1] & 0x80) != 0;
                    long payloadLen = header[1] & 0x7F;

                    if (payloadLen == 126)
                    {
                        byte[] ext = ReadExactWithTimeout(stream, 2, token);
                        if (ext == null) break;
                        payloadLen = (ext[0] << 8) | ext[1];
                    }
                    else if (payloadLen == 127)
                    {
                        byte[] ext = ReadExactWithTimeout(stream, 8, token);
                        if (ext == null) break;
                        long len64 = 0;
                        for (int i = 0; i < 8; i++)
                        {
                            len64 = (len64 << 8) | ext[i];
                        }
                        if (len64 < 0 || len64 > MaxFrameBytes) break;
                        payloadLen = len64;
                    }

                    if (payloadLen > MaxFrameBytes)
                    {
                        break;
                    }

                    byte[] maskKey = null;
                    if (masked)
                    {
                        maskKey = ReadExactWithTimeout(stream, 4, token);
                        if (maskKey == null) break;
                    }

                    byte[] payload = payloadLen > 0
                        ? ReadExactWithTimeout(stream, (int)payloadLen, token)
                        : new byte[0];
                    if (payload == null) break;

                    if (masked && maskKey != null)
                    {
                        for (int i = 0; i < payload.Length; i++)
                        {
                            payload[i] = (byte)(payload[i] ^ maskKey[i & 3]);
                        }
                    }

                    if (opcode == 0x8)
                    {
                        // Close frame
                        break;
                    }
                    if (opcode == 0x9)
                    {
                        // Ping -> reply Pong
                        byte[] pong = new byte[2];
                        pong[0] = 0x8A;
                        pong[1] = 0x00;
                        try
                        {
                            stream.Write(pong, 0, pong.Length);
                            stream.Flush();
                        }
                        catch
                        {
                            break;
                        }
                        continue;
                    }
                    if (opcode == 0x1 || opcode == 0x0)
                    {
                        if (opcode == 0x1)
                        {
                            textBuffer.SetLength(0);
                        }
                        if (textBuffer.Length + payload.Length <= MaxFrameBytes)
                        {
                            textBuffer.Write(payload, 0, payload.Length);
                        }
                        if (fin)
                        {
                            string message = Encoding.UTF8.GetString(textBuffer.ToArray());
                            textBuffer.SetLength(0);
                            if (IsMatchingBridgeHello(message))
                            {
                                TriggerDetected();
                                break;
                            }
                        }
                    }
                }
            }
            catch
            {
            }
            finally
            {
                lock (_clientsLock)
                {
                    _activeClients.Remove(client);
                }
                CloseClientQuietly(client);
            }
        }

        private bool IsMatchingBridgeHello(string jsonText)
        {
            if (string.IsNullOrEmpty(jsonText) || string.IsNullOrEmpty(_expectedToken))
            {
                return false;
            }
            try
            {
                Dictionary<string, object> msg = _json.Deserialize<Dictionary<string, object>>(jsonText);
                if (msg == null) return false;
                object typeObj;
                object tokenObj;
                if (!msg.TryGetValue("type", out typeObj) || typeObj == null) return false;
                if (!string.Equals(typeObj.ToString(), "bridge-hello", StringComparison.Ordinal)) return false;
                if (!msg.TryGetValue("installToken", out tokenObj) || tokenObj == null) return false;
                return string.Equals(tokenObj.ToString().Trim(), _expectedToken, StringComparison.Ordinal);
            }
            catch
            {
                return false;
            }
        }

        private static string ReadHttpHeaders(NetworkStream stream, CancellationToken token)
        {
            MemoryStream ms = new MemoryStream();
            byte[] single = new byte[1];
            int matchState = 0;

            while (!token.IsCancellationRequested && ms.Length < 16384)
            {
                int read;
                try
                {
                    read = stream.Read(single, 0, 1);
                }
                catch (IOException)
                {
                    if (token.IsCancellationRequested) return null;
                    continue;
                }
                catch
                {
                    return null;
                }

                if (read <= 0) return null;
                byte b = single[0];
                ms.WriteByte(b);

                if ((matchState == 0 || matchState == 2) && b == '\r') matchState++;
                else if ((matchState == 1 || matchState == 3) && b == '\n') matchState++;
                else if (b == '\r') matchState = 1;
                else matchState = 0;

                if (matchState == 4)
                {
                    return Encoding.ASCII.GetString(ms.ToArray());
                }
            }

            return null;
        }

        private static byte[] ReadExactWithTimeout(NetworkStream stream, int count, CancellationToken token)
        {
            byte[] buffer = new byte[count];
            int offset = 0;

            while (offset < count)
            {
                if (token.IsCancellationRequested) return null;
                int read;
                try
                {
                    read = stream.Read(buffer, offset, count - offset);
                }
                catch (IOException)
                {
                    if (token.IsCancellationRequested) return null;
                    continue;
                }
                catch
                {
                    return null;
                }

                if (read <= 0) return null;
                offset += read;
            }

            return buffer;
        }

        private static string ExtractHeaderValue(string headers, string name)
        {
            string[] lines = headers.Split(new string[] { "\r\n" }, StringSplitOptions.RemoveEmptyEntries);
            string prefix = name + ":";
            for (int i = 0; i < lines.Length; i++)
            {
                if (lines[i].StartsWith(prefix, StringComparison.OrdinalIgnoreCase))
                {
                    return lines[i].Substring(prefix.Length).Trim();
                }
            }
            return string.Empty;
        }

        private static string ComputeWebSocketAccept(string key)
        {
            using (SHA1 sha1 = SHA1.Create())
            {
                byte[] hash = sha1.ComputeHash(Encoding.ASCII.GetBytes(key + WsMagicGuid));
                return Convert.ToBase64String(hash);
            }
        }

        private void RunPreferencesPollLoop(CancellationToken token)
        {
            while (!token.IsCancellationRequested && Volatile.Read(ref _detectedFlag) == 0)
            {
                if (token.WaitHandle.WaitOne(PrefsPollIntervalMs))
                {
                    break;
                }

                if (IsExtensionEnabledInChromeProfiles())
                {
                    TriggerDetected();
                    break;
                }
            }
        }

        private bool IsExtensionEnabledInChromeProfiles()
        {
            try
            {
                string localAppData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
                string userDataDir = Path.Combine(localAppData, "Google", "Chrome", "User Data");
                if (!Directory.Exists(userDataDir))
                {
                    return false;
                }

                string[] profileDirs = Directory.GetDirectories(userDataDir);
                string[] prefFiles = new string[] { "Preferences", "Secure Preferences" };

                for (int i = 0; i < profileDirs.Length; i++)
                {
                    for (int j = 0; j < prefFiles.Length; j++)
                    {
                        string prefPath = Path.Combine(profileDirs[i], prefFiles[j]);
                        if (!File.Exists(prefPath)) continue;

                        string raw = ReadSharedText(prefPath);
                        if (string.IsNullOrEmpty(raw)) continue;

                        if (raw.IndexOf(_extFolderLeafLower, StringComparison.OrdinalIgnoreCase) < 0)
                        {
                            continue;
                        }

                        if (CheckPreferenceJsonForUnpackedExt(raw))
                        {
                            return true;
                        }
                    }
                }
            }
            catch
            {
            }

            return false;
        }

        private bool CheckPreferenceJsonForUnpackedExt(string rawJson)
        {
            try
            {
                JavaScriptSerializer serializer = new JavaScriptSerializer();
                serializer.MaxJsonLength = 32 * 1024 * 1024;
                Dictionary<string, object> root = serializer.Deserialize<Dictionary<string, object>>(rawJson);
                if (root == null) return false;

                object extObj;
                if (!root.TryGetValue("extensions", out extObj)) return false;
                Dictionary<string, object> extDict = extObj as Dictionary<string, object>;
                if (extDict == null) return false;

                object settingsObj;
                if (!extDict.TryGetValue("settings", out settingsObj)) return false;
                Dictionary<string, object> settingsDict = settingsObj as Dictionary<string, object>;
                if (settingsDict == null) return false;

                foreach (KeyValuePair<string, object> kv in settingsDict)
                {
                    Dictionary<string, object> entry = kv.Value as Dictionary<string, object>;
                    if (entry == null) continue;

                    object pathObj;
                    if (!entry.TryGetValue("path", out pathObj) || pathObj == null) continue;
                    string entryPath = NormalizeDirPath(pathObj.ToString()).ToLowerInvariant();
                    if (entryPath != _extDirLower) continue;

                    // Ignore explicitly disabled extensions (state == 0)
                    object stateObj;
                    if (entry.TryGetValue("state", out stateObj) && stateObj != null)
                    {
                        int stateVal;
                        if (int.TryParse(stateObj.ToString(), out stateVal) && stateVal == 0)
                        {
                            continue;
                        }
                    }
                    return true;
                }
            }
            catch
            {
            }

            return false;
        }

        private static string ReadSharedText(string filePath)
        {
            try
            {
                using (FileStream fs = new FileStream(
                    filePath,
                    FileMode.Open,
                    FileAccess.Read,
                    FileShare.ReadWrite | FileShare.Delete
                ))
                using (StreamReader reader = new StreamReader(fs, Encoding.UTF8))
                {
                    return reader.ReadToEnd();
                }
            }
            catch
            {
                return string.Empty;
            }
        }

        private static string NormalizeDirPath(string rawPath)
        {
            if (string.IsNullOrEmpty(rawPath)) return string.Empty;
            try
            {
                return Path.GetFullPath(rawPath.Trim()).TrimEnd('\\', '/');
            }
            catch
            {
                return rawPath.Trim().Replace('/', '\\').TrimEnd('\\');
            }
        }

        private static void CloseClientQuietly(TcpClient client)
        {
            if (client == null) return;
            try
            {
                if (client.Client != null)
                {
                    client.Client.Shutdown(SocketShutdown.Both);
                }
            }
            catch
            {
            }
            try
            {
                client.Close();
            }
            catch
            {
            }
        }
    }

    internal static class Program
    {
        private const string TrailerMagic = "WINDAI7Z";
        private const int TrailerSize = 24;
        private const string UninstallRegPath = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\WindAI";
        private const string SetupRuntimePrefix = "WindAI-Setup-Runtime";
        private const string RelocatedUninstallerPrefix = "WindAI-Uninstaller-";

        private static readonly string[] RuntimeResources = new string[]
        {
            "WebView2Loader.dll",
            "Microsoft.Web.WebView2.Core.dll",
            "Microsoft.Web.WebView2.Wpf.dll",
            "index.html"
        };

        private static string _runtimeDir = string.Empty;
        private static string _relocatedDir = string.Empty;

        private static string GetAppVersion()
        {
            object[] attrs = Assembly.GetExecutingAssembly().GetCustomAttributes(typeof(AssemblyInformationalVersionAttribute), false);
            if (attrs != null && attrs.Length > 0)
            {
                AssemblyInformationalVersionAttribute info = attrs[0] as AssemblyInformationalVersionAttribute;
                if (info != null && !string.IsNullOrEmpty(info.InformationalVersion))
                {
                    // Shown as 1.1 for 1.1.0, but 1.1.4 in full
                    string v = info.InformationalVersion;
                    return v.EndsWith(".0", StringComparison.Ordinal) ? v.Substring(0, v.Length - 2) : v;
                }
            }
            return "1.0";
        }

        [STAThread]
        private static int Main(string[] args)
        {
            bool isUninstallMode = false;
            try
            {
                bool hasUninstallFlag = false;
                bool isRelocated = false;
                bool isUpdate = false;
                string targetArg = string.Empty;
                int parentPid = 0;

                if (args != null)
                {
                    for (int i = 0; i < args.Length; i++)
                    {
                        string a = args[i] ?? string.Empty;
                        if (string.Equals(a, "--uninstall", StringComparison.OrdinalIgnoreCase))
                        {
                            hasUninstallFlag = true;
                        }
                        else if (string.Equals(a, "--relocated", StringComparison.OrdinalIgnoreCase))
                        {
                            isRelocated = true;
                        }
                        else if (string.Equals(a, "/UPDATE", StringComparison.OrdinalIgnoreCase))
                        {
                            // Passed by WindAI's own updater, together with --target
                            isUpdate = true;
                        }
                        else if (string.Equals(a, "--target", StringComparison.OrdinalIgnoreCase) && i + 1 < args.Length)
                        {
                            targetArg = args[++i] ?? string.Empty;
                        }
                        else if (string.Equals(a, "--parent-pid", StringComparison.OrdinalIgnoreCase) && i + 1 < args.Length)
                        {
                            int parsedPid;
                            if (int.TryParse(args[++i], out parsedPid) && parsedPid > 0)
                            {
                                parentPid = parsedPid;
                            }
                        }
                    }
                }

                string selfExePath = Process.GetCurrentProcess().MainModule.FileName;
                isUninstallMode = hasUninstallFlag || !HasValidPayloadTrailer(selfExePath);
                string targetInstallDir = string.Empty;

                if (isUninstallMode)
                {
                    targetInstallDir = ResolveUninstallTargetDir(selfExePath, targetArg);

                    if (!isRelocated && !string.IsNullOrEmpty(targetInstallDir) && IsPathInsideOrEqual(selfExePath, targetInstallDir))
                    {
                        if (SpawnRelocatedUninstaller(selfExePath, targetInstallDir))
                        {
                            return 0;
                        }
                    }

                    if (isRelocated)
                    {
                        if (parentPid > 0)
                        {
                            WaitForParentExit(parentPid, 1500);
                        }
                        string selfDir = Path.GetDirectoryName(selfExePath) ?? string.Empty;
                        if (IsSafeTempDir(selfDir, RelocatedUninstallerPrefix))
                        {
                            _relocatedDir = selfDir;
                        }
                    }
                }

                _runtimeDir = !string.IsNullOrEmpty(_relocatedDir)
                    ? PrepareScopedRuntimeDirectory(Path.Combine(_relocatedDir, "runtime"))
                    : PrepareRuntimeDirectory();

                ExtractRuntimeAssets(_runtimeDir);
                NativeMethods.SetDllDirectory(_runtimeDir);
                AppDomain.CurrentDomain.AssemblyResolve += ResolveBundledAssembly;

                int exitCode = isUpdate && !isUninstallMode
                    ? RunQuietUpdate(_runtimeDir, GetAppVersion(), targetArg)
                    : RunWpfApplication(_runtimeDir, GetAppVersion(), isUninstallMode, targetInstallDir);
                if (!string.IsNullOrEmpty(_relocatedDir))
                {
                    ScheduleRelocatedCleanup(_relocatedDir);
                }
                else
                {
                    ScheduleRuntimeCleanup(_runtimeDir);
                }
                return exitCode;
            }
            catch (Exception ex)
            {
                try
                {
                    if (!string.IsNullOrEmpty(_relocatedDir))
                    {
                        ScheduleRelocatedCleanup(_relocatedDir);
                    }
                    else
                    {
                        ScheduleRuntimeCleanup(_runtimeDir);
                    }
                }
                catch
                {
                }

                string title = isUninstallMode ? "Uninstall WindAI" : "WindAI Setup";
                System.Windows.Forms.MessageBox.Show(
                    "Unable to start " + title + ":\n\n" + ex.Message,
                    title,
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error
                );
                return 1;
            }
        }

        public static bool HasValidPayloadTrailer(string exePath)
        {
            try
            {
                long offset;
                long length;
                return TryReadPayloadTrailer(exePath, out offset, out length);
            }
            catch
            {
                return false;
            }
        }

        public static bool TryReadPayloadTrailer(string exePath, out long payloadOffset, out long payloadLength)
        {
            payloadOffset = 0;
            payloadLength = 0;
            if (string.IsNullOrEmpty(exePath) || !File.Exists(exePath))
            {
                return false;
            }
            using (FileStream fs = new FileStream(exePath, FileMode.Open, FileAccess.Read, FileShare.Read))
            {
                if (fs.Length <= TrailerSize)
                {
                    return false;
                }
                fs.Seek(-TrailerSize, SeekOrigin.End);
                byte[] trailer = new byte[TrailerSize];
                int totalRead = 0;
                while (totalRead < TrailerSize)
                {
                    int read = fs.Read(trailer, totalRead, TrailerSize - totalRead);
                    if (read <= 0)
                    {
                        return false;
                    }
                    totalRead += read;
                }
                string magic = Encoding.ASCII.GetString(trailer, 0, 8);
                if (magic != TrailerMagic)
                {
                    return false;
                }
                payloadOffset = BitConverter.ToInt64(trailer, 8);
                payloadLength = BitConverter.ToInt64(trailer, 16);
                return payloadOffset > 0 && payloadLength > 0 && payloadOffset + payloadLength + TrailerSize == fs.Length;
            }
        }

        private static string ResolveUninstallTargetDir(string selfExePath, string targetArg)
        {
            if (!string.IsNullOrEmpty(targetArg))
            {
                try
                {
                    return Path.GetFullPath(targetArg.Trim().Trim('"')).TrimEnd('\\');
                }
                catch
                {
                }
            }

            string selfDir = string.Empty;
            try
            {
                selfDir = Path.GetFullPath(Path.GetDirectoryName(selfExePath) ?? string.Empty).TrimEnd('\\');
            }
            catch
            {
            }

            string selfName = Path.GetFileName(selfExePath) ?? string.Empty;
            if (!string.IsNullOrEmpty(selfDir) &&
                (File.Exists(Path.Combine(selfDir, "install-manifest.json")) ||
                 File.Exists(Path.Combine(selfDir, "windai.exe")) ||
                 string.Equals(selfName, "Uninstall-WindAI.exe", StringComparison.OrdinalIgnoreCase)))
            {
                return selfDir;
            }

            try
            {
                using (RegistryKey key = Registry.CurrentUser.OpenSubKey(UninstallRegPath))
                {
                    if (key != null)
                    {
                        object loc = key.GetValue("InstallLocation");
                        if (loc != null)
                        {
                            string locStr = loc.ToString().Trim().Trim('"');
                            if (!string.IsNullOrEmpty(locStr))
                            {
                                return Path.GetFullPath(locStr).TrimEnd('\\');
                            }
                        }
                    }
                }
            }
            catch
            {
            }

            return selfDir;
        }

        private static bool IsPathInsideOrEqual(string candidatePath, string dirPath)
        {
            if (string.IsNullOrEmpty(candidatePath) || string.IsNullOrEmpty(dirPath))
            {
                return false;
            }
            try
            {
                string normFile = Path.GetFullPath(candidatePath).TrimEnd('\\');
                string normDir = Path.GetFullPath(dirPath).TrimEnd('\\');
                return string.Equals(normFile, normDir, StringComparison.OrdinalIgnoreCase) ||
                    normFile.StartsWith(normDir + "\\", StringComparison.OrdinalIgnoreCase);
            }
            catch
            {
                return false;
            }
        }

        private static bool SpawnRelocatedUninstaller(string selfExePath, string targetInstallDir)
        {
            try
            {
                string tempRoot = Path.GetTempPath();
                string relocatedDir = Path.Combine(tempRoot, RelocatedUninstallerPrefix + Guid.NewGuid().ToString("N"));
                Directory.CreateDirectory(relocatedDir);

                string tempExe = Path.Combine(relocatedDir, "Uninstall-WindAI.exe");
                File.Copy(selfExePath, tempExe, true);

                string cleanTarget = targetInstallDir.TrimEnd('\\');
                int currentPid = Process.GetCurrentProcess().Id;

                ProcessStartInfo psi = new ProcessStartInfo();
                psi.FileName = tempExe;
                psi.Arguments = string.Format(
                    "--uninstall --relocated --target \"{0}\" --parent-pid {1}",
                    cleanTarget,
                    currentPid
                );
                psi.WorkingDirectory = relocatedDir;
                psi.UseShellExecute = false;
                psi.CreateNoWindow = true;
                psi.WindowStyle = ProcessWindowStyle.Normal;
                Process spawned = Process.Start(psi);
                return spawned != null;
            }
            catch
            {
                return false;
            }
        }

        private static void WaitForParentExit(int parentPid, int timeoutMs)
        {
            try
            {
                using (Process parent = Process.GetProcessById(parentPid))
                {
                    if (!parent.HasExited)
                    {
                        parent.WaitForExit(timeoutMs);
                    }
                }
            }
            catch
            {
            }
        }

        private static bool IsSafeTempDir(string dirPath, string requiredPrefix)
        {
            if (string.IsNullOrEmpty(dirPath) || string.IsNullOrEmpty(requiredPrefix))
            {
                return false;
            }
            try
            {
                string tempRoot = Path.GetFullPath(Path.GetTempPath()).TrimEnd('\\') + "\\";
                string fullDir = Path.GetFullPath(dirPath).TrimEnd('\\');
                string leaf = Path.GetFileName(fullDir);
                return fullDir.StartsWith(tempRoot, StringComparison.OrdinalIgnoreCase) &&
                    !string.IsNullOrEmpty(leaf) &&
                    leaf.StartsWith(requiredPrefix, StringComparison.OrdinalIgnoreCase);
            }
            catch
            {
                return false;
            }
        }

        private static string PrepareScopedRuntimeDirectory(string dirPath)
        {
            Directory.CreateDirectory(dirPath);
            return dirPath;
        }

        // One folder per run: the previous run may still be deleting its own.
        private static string PrepareRuntimeDirectory()
        {
            return PrepareScopedRuntimeDirectory(Path.Combine(
                Path.GetTempPath(),
                SetupRuntimePrefix + "-" + Process.GetCurrentProcess().Id.ToString()
            ));
        }

        public static void ExtractResourceToFile(string resourceName, string outPath)
        {
            Assembly asm = Assembly.GetExecutingAssembly();
            byte[] buffer = new byte[65536];
            using (Stream input = asm.GetManifestResourceStream(resourceName))
            {
                if (input == null)
                {
                    throw new InvalidOperationException("Missing embedded runtime asset: " + resourceName);
                }

                using (FileStream output = new FileStream(outPath, FileMode.Create, FileAccess.Write, FileShare.Read))
                {
                    int read;
                    while ((read = input.Read(buffer, 0, buffer.Length)) > 0)
                    {
                        output.Write(buffer, 0, read);
                    }
                }
            }
        }

        private static void ExtractRuntimeAssets(string runtimeDir)
        {
            for (int i = 0; i < RuntimeResources.Length; i++)
            {
                string name = RuntimeResources[i];
                ExtractResourceToFile(name, Path.Combine(runtimeDir, name));
            }
        }

        private static Assembly ResolveBundledAssembly(object sender, ResolveEventArgs args)
        {
            try
            {
                AssemblyName requested = new AssemblyName(args.Name);
                string candidate = Path.Combine(_runtimeDir, requested.Name + ".dll");
                if (File.Exists(candidate))
                {
                    return Assembly.LoadFrom(candidate);
                }
            }
            catch
            {
            }
            return null;
        }

        [MethodImpl(MethodImplOptions.NoInlining)]
        private static int RunWpfApplication(string runtimeDir, string appVersion, bool isUninstallMode, string targetInstallDir)
        {
            System.Windows.Application app = new System.Windows.Application();
            app.ShutdownMode = ShutdownMode.OnMainWindowClose;
            SetupWindow window = new SetupWindow(runtimeDir, appVersion, isUninstallMode, targetInstallDir);
            app.Run(window);
            return 0;
        }

        [MethodImpl(MethodImplOptions.NoInlining)]
        private static int RunQuietUpdate(string runtimeDir, string appVersion, string targetInstallDir)
        {
            return new SetupWindow(runtimeDir, appVersion, false, targetInstallDir).RunQuietUpdate();
        }

        private static void ScheduleRelocatedCleanup(string relocatedDir)
        {
            if (!IsSafeTempDir(relocatedDir, RelocatedUninstallerPrefix) || !Directory.Exists(relocatedDir))
            {
                return;
            }

            try
            {
                string[] files = Directory.GetFiles(relocatedDir, "*", SearchOption.AllDirectories);
                for (int i = 0; i < files.Length; i++)
                {
                    try
                    {
                        File.Delete(files[i]);
                    }
                    catch
                    {
                        try { NativeMethods.MoveFileExW(files[i], null, NativeMethods.MOVEFILE_DELAY_UNTIL_REBOOT); } catch { }
                    }
                }

                string[] dirs = Directory.GetDirectories(relocatedDir, "*", SearchOption.AllDirectories);
                Array.Sort(dirs, delegate(string a, string b) { return b.Length.CompareTo(a.Length); });
                for (int i = 0; i < dirs.Length; i++)
                {
                    try
                    {
                        if (!HasAnyEntry(dirs[i])) Directory.Delete(dirs[i], false);
                        else NativeMethods.MoveFileExW(dirs[i], null, NativeMethods.MOVEFILE_DELAY_UNTIL_REBOOT);
                    }
                    catch
                    {
                        try { NativeMethods.MoveFileExW(dirs[i], null, NativeMethods.MOVEFILE_DELAY_UNTIL_REBOOT); } catch { }
                    }
                }
                try { NativeMethods.MoveFileExW(relocatedDir, null, NativeMethods.MOVEFILE_DELAY_UNTIL_REBOOT); } catch { }
            }
            catch
            {
            }

            SpawnHiddenTempFolderCleanup(relocatedDir, RelocatedUninstallerPrefix);
        }

        private static void ScheduleRuntimeCleanup(string runtimeDir)
        {
            if (string.IsNullOrEmpty(runtimeDir) || !Directory.Exists(runtimeDir))
            {
                return;
            }

            try
            {
                Directory.Delete(runtimeDir, true);
                return;
            }
            catch
            {
            }

            if (IsSafeTempDir(runtimeDir, SetupRuntimePrefix))
            {
                SpawnHiddenTempFolderCleanup(runtimeDir, SetupRuntimePrefix);
            }
        }

        private static bool HasAnyEntry(string dirPath)
        {
            try
            {
                IEnumerator<string> e = Directory.EnumerateFileSystemEntries(dirPath).GetEnumerator();
                using (e)
                {
                    return e.MoveNext();
                }
            }
            catch
            {
                return true;
            }
        }

        private static void SpawnHiddenTempFolderCleanup(string targetDir, string requiredPrefix)
        {
            try
            {
                string fullTarget = Path.GetFullPath(targetDir).TrimEnd('\\');
                if (!IsSafeTempDir(fullTarget, requiredPrefix))
                {
                    return;
                }
                int selfPid = Process.GetCurrentProcess().Id;
                string escapedDir = fullTarget.Replace("'", "''");
                string escapedPrefix = requiredPrefix.Replace("'", "''") + "*";
                string psScript =
                    "Wait-Process -Id " + selfPid + " -Timeout 5 -ErrorAction SilentlyContinue; " +
                    "$d = '" + escapedDir + "'; " +
                    "$t = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\\') + '\\'; " +
                    "Set-Location -LiteralPath $t -ErrorAction SilentlyContinue; " +
                    "for ($i = 0; $i -lt 12; $i++) { " +
                    "if (-not (Test-Path -LiteralPath $d)) { break }; " +
                    "if (([IO.Path]::GetFullPath($d).StartsWith($t, [StringComparison]::OrdinalIgnoreCase)) -and ([IO.Path]::GetFileName($d) -like '" + escapedPrefix + "')) { " +
                    "Remove-Item -LiteralPath $d -Recurse -Force -ErrorAction SilentlyContinue }; " +
                    "if (Test-Path -LiteralPath $d) { Start-Sleep -Milliseconds 350 } }";
                string encoded = Convert.ToBase64String(Encoding.Unicode.GetBytes(psScript));

                ProcessStartInfo psi = new ProcessStartInfo();
                psi.FileName = Path.Combine(
                    Environment.GetFolderPath(Environment.SpecialFolder.System),
                    @"WindowsPowerShell\v1.0\powershell.exe"
                );
                if (!File.Exists(psi.FileName))
                {
                    psi.FileName = "powershell.exe";
                }
                psi.Arguments = "-NoProfile -NonInteractive -WindowStyle Hidden -EncodedCommand " + encoded;
                psi.WorkingDirectory = Path.GetTempPath();
                psi.CreateNoWindow = true;
                psi.UseShellExecute = false;
                psi.WindowStyle = ProcessWindowStyle.Hidden;
                Process.Start(psi);
            }
            catch
            {
            }
        }
    }

    internal sealed class SetupWindow : Window
    {
        private const string AppName = "WindAI";
        private const string ExeName = "windai.exe";
        private const string UninstallExeName = "Uninstall-WindAI.exe";
        private const string ManifestFileName = "install-manifest.json";
        private const string Publisher = "WindAI";
        private const string VirtualHostName = "setup.windai.local";
        private const string StartupArgument = "--startup";
        private const string RunRegPath = @"Software\Microsoft\Windows\CurrentVersion\Run";
        private const string UninstallRegPath = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\WindAI";
        private const string RuleStartMarker = "<!-- WINDAI-ANTIGRAVITY-START -->";
        private const string RuleEndMarker = "<!-- WINDAI-ANTIGRAVITY-END -->";
        private const string ClaudeHookUrl = "127.0.0.1:48921/claude/hook";

        private static readonly string[] FallbackAllowedFiles = new string[]
        {
            "windai.exe",
            "Uninstall-WindAI.exe",
            "install-manifest.json",
            "resources/greetings.txt",
            "resources/island-mcp.mjs",
            "chrome-island-bridge/manifest.json",
            "chrome-island-bridge/background.js",
            "chrome-island-bridge/media-content.js",
            "chrome-island-bridge/notif-hook.js",
            "chrome-island-bridge/notif-relay.js",
            "chrome-island-bridge/insta-bridge.js",
            "chrome-island-bridge/insta-relay.js",
            "chrome-island-bridge/insta-dom-reader.js",
            "chrome-island-bridge/reply-content.js",
            "chrome-island-bridge/gmail-avatar-cache.js",
            "chrome-island-bridge/insta-thread-hook.js",
            "chrome-island-bridge/telegram-avatar-cache.js",
            "chrome-island-bridge/read-watch.js",
            "chrome-island-bridge/mail-finder.js",
            "chrome-island-bridge/install-token.txt"
        };

        private static readonly string[] FallbackAllowedDirs = new string[]
        {
            "resources",
            "chrome-island-bridge"
        };

        private static readonly Regex PercentRegex = new Regex(@"(\d{1,3})%", RegexOptions.Compiled);

        private readonly string _runtimeDir;
        private readonly string _appVersion;
        private readonly bool _isUninstallMode;
        private readonly string _targetInstallDir;
        private readonly string _selfExePath;
        private readonly string _sevenZipPath;
        private readonly JavaScriptSerializer _json = new JavaScriptSerializer();
        private readonly object _webViewLock = new object();
        private readonly object _detectorLock = new object();

        private WebView2 _webView;
        private ChromeExtensionDetector _chromeDetector;
        private bool _isBusy;
        private bool _isClosed;

        public SetupWindow(string runtimeDir, string appVersion, bool isUninstallMode, string targetInstallDir)
        {
            _runtimeDir = runtimeDir;
            _appVersion = appVersion;
            _isUninstallMode = isUninstallMode;
            _targetInstallDir = NormalizeDir(targetInstallDir);
            _selfExePath = Process.GetCurrentProcess().MainModule.FileName;
            _sevenZipPath = Path.Combine(runtimeDir, "7za.exe");

            Title = isUninstallMode ? ("Uninstall " + AppName) : AppName;
            Width = 600;
            WindowStyle = WindowStyle.None;
            Background = System.Windows.Media.Brushes.Transparent;
            ResizeMode = ResizeMode.NoResize;
            ShowInTaskbar = true;
            // At the top of the screen, where WindAI lives. One that runs is there already, and would
            // open below the mouse, so then in the middle.
            Topmost = true;
            WindowStartupLocation = WindowStartupLocation.Manual;
            Rect screen = SystemParameters.WorkArea;
            Height = Math.Min(560, screen.Height);
            Left = screen.Left + (screen.Width - Width) / 2;
            bool taken = Process.GetProcessesByName(Path.GetFileNameWithoutExtension(ExeName)).Length > 0;
            Top = screen.Top + (taken ? Math.Max(0, (screen.Height - Height) / 2) : 0);
            UseLayoutRounding = true;
            SnapsToDevicePixels = true;

            TryApplyWindowIcon();

            Grid root = new Grid();
            root.Background = System.Windows.Media.Brushes.Transparent;

            _webView = new WebView2();
            _webView.DefaultBackgroundColor = System.Drawing.Color.Transparent;
            _webView.HorizontalAlignment = System.Windows.HorizontalAlignment.Stretch;
            _webView.VerticalAlignment = System.Windows.VerticalAlignment.Stretch;
            _webView.AllowExternalDrop = false;

            root.Children.Add(_webView);
            Content = root;

            SourceInitialized += MakeSeeThrough;
            Loaded += OnWindowLoaded;
            Closing += OnWindowClosing;
            Closed += OnWindowClosed;
        }

        private void TryApplyWindowIcon()
        {
            try
            {
                Icon assocIcon = System.Drawing.Icon.ExtractAssociatedIcon(_selfExePath);
                if (assocIcon != null)
                {
                    Icon = Imaging.CreateBitmapSourceFromHIcon(
                        assocIcon.Handle,
                        Int32Rect.Empty,
                        System.Windows.Media.Imaging.BitmapSizeOptions.FromEmptyOptions()
                    );
                    assocIcon.Dispose();
                }
            }
            catch
            {
            }
        }

        /// Not AllowsTransparency: with that every picture is copied by the processor, and the
        /// animations stutter.
        private void MakeSeeThrough(object sender, EventArgs e)
        {
            HwndSource source = (HwndSource)PresentationSource.FromVisual(this);
            source.CompositionTarget.BackgroundColor = System.Windows.Media.Colors.Transparent;
            NativeMethods.Margins all = new NativeMethods.Margins();
            all.Left = all.Right = all.Top = all.Bottom = -1;
            NativeMethods.DwmExtendFrameIntoClientArea(source.Handle, ref all);
        }

        /// The window ends around the island, so clicks beside it reach what is behind.
        private void HandleSetArea(double width, double height)
        {
            double scale = PresentationSource.FromVisual(this).CompositionTarget.TransformToDevice.M11;
            int left = (int)Math.Floor((ActualWidth - width) / 2 * scale);
            int right = (int)Math.Ceiling((ActualWidth + width) / 2 * scale);
            IntPtr area = NativeMethods.CreateRectRgn(left, 0, right, (int)Math.Ceiling(height * scale));
            // Windows owns the area from here on.
            NativeMethods.SetWindowRgn(new WindowInteropHelper(this).Handle, area, true);
        }

        private async void OnWindowLoaded(object sender, RoutedEventArgs e)
        {
            try
            {
                CoreWebView2Environment.SetLoaderDllFolderPath(_runtimeDir);
                CoreWebView2Environment env = await CoreWebView2Environment.CreateAsync(
                    null,
                    Path.Combine(_runtimeDir, "webview2-data"),
                    // The newer drawing engine stops about 0.1 s for everything it draws the first time.
                    new CoreWebView2EnvironmentOptions("--disable-features=SkiaGraphite")
                );

                await _webView.EnsureCoreWebView2Async(env);
                if (_isClosed || _webView.CoreWebView2 == null)
                {
                    return;
                }

                CoreWebView2 core = _webView.CoreWebView2;
                core.Settings.AreDefaultContextMenusEnabled = false;
                core.Settings.AreDevToolsEnabled = false;
                core.Settings.IsStatusBarEnabled = false;
                core.Settings.IsZoomControlEnabled = false;
                core.Settings.AreBrowserAcceleratorKeysEnabled = false;
                core.Settings.IsPinchZoomEnabled = false;

                core.SetVirtualHostNameToFolderMapping(
                    VirtualHostName,
                    _runtimeDir,
                    CoreWebView2HostResourceAccessKind.Allow
                );

                core.WebMessageReceived += OnWebMessageReceived;
                core.NavigationStarting += OnNavigationStarting;
                string initMode = _isUninstallMode ? "uninstall" : "install";
                await core.AddScriptToExecuteOnDocumentCreatedAsync(
                    "window.__WINDAI_INIT_MODE__ = '" + initMode + "';"
                );
                core.Navigate("https://" + VirtualHostName + "/index.html");
                _webView.Focus();
            }
            catch (Exception ex)
            {
                string dlgTitle = _isUninstallMode ? "Uninstall WindAI" : "WindAI Setup";
                System.Windows.Forms.MessageBox.Show(
                    "Microsoft Edge WebView2 Runtime is required to run " + dlgTitle + ".\n\n" + ex.Message,
                    dlgTitle,
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error
                );
                Close();
            }
        }

        private void OnNavigationStarting(object sender, CoreWebView2NavigationStartingEventArgs e)
        {
            if (string.IsNullOrEmpty(e.Uri))
            {
                return;
            }
            string allowedPrefix = "https://" + VirtualHostName + "/";
            if (!e.Uri.StartsWith(allowedPrefix, StringComparison.OrdinalIgnoreCase))
            {
                e.Cancel = true;
            }
        }

        private void OnWindowClosing(object sender, System.ComponentModel.CancelEventArgs e)
        {
            if (_isBusy)
            {
                e.Cancel = true;
                return;
            }
            StopChromeDetector();
        }

        private void OnWindowClosed(object sender, EventArgs e)
        {
            _isClosed = true;
            StopChromeDetector();
            lock (_webViewLock)
            {
                if (_webView != null)
                {
                    try
                    {
                        _webView.Dispose();
                    }
                    catch
                    {
                    }
                    _webView = null;
                }
            }
        }

        private void StartChromeDetector(string extDir, string installToken)
        {
            StopChromeDetector();
            ChromeExtensionDetector detector = new ChromeExtensionDetector(
                extDir,
                installToken,
                delegate()
                {
                    Dictionary<string, object> envelope = new Dictionary<string, object>();
                    envelope["type"] = "chrome-extension-detected";
                    PostJson(envelope);
                }
            );
            lock (_detectorLock)
            {
                _chromeDetector = detector;
            }
            detector.Start();
        }

        private void StopChromeDetector()
        {
            ChromeExtensionDetector detector;
            lock (_detectorLock)
            {
                detector = _chromeDetector;
                _chromeDetector = null;
            }
            if (detector != null)
            {
                detector.Stop();
            }
        }

        private void OnWebMessageReceived(object sender, CoreWebView2WebMessageReceivedEventArgs e)
        {
            string rawJson = e.WebMessageAsJson;
            if (string.IsNullOrEmpty(rawJson))
            {
                return;
            }

            Dictionary<string, object> msg;
            try
            {
                msg = _json.Deserialize<Dictionary<string, object>>(rawJson);
            }
            catch
            {
                return;
            }

            if (msg == null)
            {
                return;
            }

            string type = GetString(msg, "type");
            string reqId = GetString(msg, "reqId");

            switch (type)
            {
                case "get-defaults":
                    HandleGetDefaults(reqId);
                    break;
                case "set-area":
                    double areaWidth = Convert.ToDouble(msg["width"]);
                    double areaHeight = Convert.ToDouble(msg["height"]);
                    Dispatcher.BeginInvoke(new Action(delegate { HandleSetArea(areaWidth, areaHeight); }));
                    break;
                case "drag-window":
                    Dispatcher.BeginInvoke(new Action(BeginWindowDrag));
                    break;
                case "minimize":
                    Dispatcher.BeginInvoke(new Action(delegate { WindowState = WindowState.Minimized; }));
                    break;
                case "close":
                    Dispatcher.BeginInvoke(new Action(delegate
                    {
                        if (!_isBusy)
                        {
                            StopChromeDetector();
                            Close();
                        }
                    }));
                    break;
                case "pick-folder":
                    HandlePickFolder(reqId, GetString(msg, "currentPath"));
                    break;
                case "open-chrome":
                    HandleOpenChrome();
                    break;
                case "launch-app":
                    HandleLaunchApp(GetString(msg, "exePath"), GetString(msg, "installDir"), msg["voice"] as bool?);
                    break;
                case "start-install":
                    HandleStartInstall(reqId, msg);
                    break;
                case "start-uninstall":
                    HandleStartUninstall(reqId, msg);
                    break;
            }
        }

        private void BeginWindowDrag()
        {
            if (_isClosed)
            {
                return;
            }

            try
            {
                if ((NativeMethods.GetAsyncKeyState(NativeMethods.VK_LBUTTON) & 0x8000) == 0)
                {
                    return;
                }
                IntPtr hwnd = new WindowInteropHelper(this).Handle;
                if (hwnd == IntPtr.Zero)
                {
                    return;
                }
                NativeMethods.ReleaseCapture();
                NativeMethods.SendMessage(
                    hwnd,
                    NativeMethods.WM_NCLBUTTONDOWN,
                    new IntPtr(NativeMethods.HTCAPTION),
                    IntPtr.Zero
                );
            }
            catch
            {
            }
        }

        private static bool DetectAntigravity()
        {
            try
            {
                string userProfile = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
                if (Directory.Exists(Path.Combine(userProfile, ".gemini", "antigravity")))
                {
                    return true;
                }

                string localAppData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
                if (File.Exists(Path.Combine(localAppData, "Programs", "Antigravity", "Antigravity.exe")))
                {
                    return true;
                }

                string programFiles = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
                if (!string.IsNullOrEmpty(programFiles) &&
                    File.Exists(Path.Combine(programFiles, "Antigravity", "Antigravity.exe")))
                {
                    return true;
                }
            }
            catch
            {
            }
            return false;
        }

        private static string ClaudeDir()
        {
            return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".claude");
        }

        private static bool HasClaudeHooks()
        {
            try
            {
                return File.ReadAllText(Path.Combine(ClaudeDir(), "settings.json"), Encoding.UTF8).Contains(ClaudeHookUrl);
            }
            catch
            {
                return false;
            }
        }

        // windai.exe changes Claude Code's settings itself, the same way as its Connect button.
        private static bool SetClaudeHooks(string exePath, bool enabled)
        {
            try
            {
                ProcessStartInfo psi = new ProcessStartInfo();
                psi.FileName = exePath;
                psi.Arguments = enabled ? "--connect-claude" : "--disconnect-claude";
                psi.UseShellExecute = false;
                using (Process p = Process.Start(psi))
                {
                    if (p.WaitForExit(10000))
                    {
                        return p.ExitCode == 0;
                    }
                    p.Kill();
                    p.WaitForExit(1500);
                }
            }
            catch
            {
            }
            return false;
        }

        private void HandleGetDefaults(string reqId)
        {
            Dictionary<string, object> defaults = new Dictionary<string, object>();
            if (_isUninstallMode)
            {
                string installDir = _targetInstallDir;
                Dictionary<string, object> manifest = TryReadManifest(installDir);
                string appVersion = _appVersion;
                bool manifestAg = false;
                bool manifestChrome = false;
                List<string> manifestFiles = new List<string>();

                if (manifest != null)
                {
                    string mv = GetString(manifest, "appVersion");
                    if (!string.IsNullOrEmpty(mv))
                    {
                        appVersion = mv;
                    }
                    manifestAg = GetBool(manifest, "antigravityConfigured", false);
                    manifestChrome = GetBool(manifest, "chromeEnabled", false);
                    manifestFiles = ReadStringList(manifest, "files");
                }

                int fileCount = 0;
                if (manifestFiles.Count > 0 && !string.IsNullOrEmpty(installDir))
                {
                    for (int i = 0; i < manifestFiles.Count; i++)
                    {
                        string resolved;
                        if (TryResolveContainedPath(installDir, manifestFiles[i], out resolved))
                        {
                            fileCount++;
                        }
                    }
                }
                else if (!string.IsNullOrEmpty(installDir))
                {
                    for (int i = 0; i < FallbackAllowedFiles.Length; i++)
                    {
                        string resolved;
                        if (TryResolveContainedPath(installDir, FallbackAllowedFiles[i], out resolved) && File.Exists(resolved))
                        {
                            fileCount++;
                        }
                    }
                }

                bool chromeEnabled = manifest != null
                    ? manifestChrome
                    : (!string.IsNullOrEmpty(installDir) && Directory.Exists(Path.Combine(installDir, "chrome-island-bridge")));
                bool antigravityConfigured = manifestAg || HasAntigravityConfiguration();
                bool hasAppData = Directory.Exists(GetWindAiAppDataDir());

                defaults["mode"] = "uninstall";
                defaults["installDir"] = installDir;
                defaults["appName"] = AppName;
                defaults["appVersion"] = appVersion;
                defaults["exeName"] = ExeName;
                defaults["publisher"] = Publisher;
                defaults["launchAtStartup"] = false;
                defaults["createDesktopShortcut"] = false;
                defaults["createStartMenuShortcut"] = false;
                defaults["antigravityDetected"] = antigravityConfigured;
                defaults["manifestFileCount"] = fileCount;
                defaults["antigravityConfigured"] = antigravityConfigured;
                defaults["chromeEnabled"] = chromeEnabled;
                defaults["hasAppData"] = hasAppData;
                SendResponse(reqId, true, defaults, null);
                return;
            }

            string programFiles = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
            string defaultDir = Path.Combine(programFiles, AppName);

            defaults["mode"] = "install";
            defaults["installDir"] = defaultDir;
            defaults["appName"] = AppName;
            defaults["appVersion"] = _appVersion;
            defaults["exeName"] = ExeName;
            defaults["publisher"] = Publisher;
            defaults["launchAtStartup"] = true;
            defaults["createDesktopShortcut"] = true;
            defaults["createStartMenuShortcut"] = true;
            defaults["antigravityDetected"] = DetectAntigravity();
            defaults["claudeDetected"] = Directory.Exists(ClaudeDir());
            defaults["voiceSupported"] = NativeMethods.IsProcessorFeaturePresent(NativeMethods.PF_AVX2);

            SendResponse(reqId, true, defaults, null);
        }

        private void HandlePickFolder(string reqId, string currentPath)
        {
            Dispatcher.BeginInvoke(new Action(delegate
            {
                Dictionary<string, object> selected = null;
                try
                {
                    using (FolderBrowserDialog dialog = new FolderBrowserDialog())
                    {
                        dialog.Description = "Choose where to install WindAI";
                        dialog.ShowNewFolderButton = true;
                        while (!string.IsNullOrEmpty(currentPath) && !Directory.Exists(currentPath))
                        {
                            currentPath = Path.GetDirectoryName(currentPath);
                        }
                        if (!string.IsNullOrEmpty(currentPath))
                        {
                            dialog.SelectedPath = currentPath;
                        }

                        IntPtr hwnd = new WindowInteropHelper(this).Handle;
                        Win32WindowOwner owner = new Win32WindowOwner(hwnd);
                        DialogResult result = dialog.ShowDialog(owner);
                        if (result == System.Windows.Forms.DialogResult.OK && !string.IsNullOrEmpty(dialog.SelectedPath))
                        {
                            string picked = dialog.SelectedPath;
                            selected = new Dictionary<string, object>();
                            selected["path"] = picked;
                            selected["hasWindAI"] = File.Exists(Path.Combine(picked, ExeName)) ||
                                string.Equals(Path.GetFileName(picked), AppName, StringComparison.OrdinalIgnoreCase);
                        }
                    }
                }
                catch
                {
                    selected = null;
                }
                SendResponse(reqId, true, selected, null);
            }));
        }

        /// Without an address: Chrome ignores chrome://extensions from another program.
        private static void HandleOpenChrome()
        {
            try
            {
                ProcessStartInfo psi = new ProcessStartInfo();
                psi.FileName = FindChromeExecutable();
                psi.UseShellExecute = true;
                Process.Start(psi);
            }
            catch
            {
            }
        }

        private static string FindChromeExecutable()
        {
            string[] appPathHives = new string[]
            {
                @"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\chrome.exe",
                @"SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\App Paths\chrome.exe"
            };
            RegistryKey[] roots = new RegistryKey[] { Registry.LocalMachine, Registry.CurrentUser };
            for (int r = 0; r < roots.Length; r++)
            {
                for (int k = 0; k < appPathHives.Length; k++)
                {
                    try
                    {
                        using (RegistryKey key = roots[r].OpenSubKey(appPathHives[k]))
                        {
                            if (key != null)
                            {
                                object val = key.GetValue(string.Empty);
                                if (val != null)
                                {
                                    string p = val.ToString().Trim('"');
                                    if (File.Exists(p)) return p;
                                }
                            }
                        }
                    }
                    catch
                    {
                    }
                }
            }

            string[] candidates = new string[]
            {
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), @"Google\Chrome\Application\chrome.exe"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), @"Google\Chrome\Application\chrome.exe"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), @"Google\Chrome\Application\chrome.exe")
            };
            for (int i = 0; i < candidates.Length; i++)
            {
                if (!string.IsNullOrEmpty(candidates[i]) && File.Exists(candidates[i]))
                {
                    return candidates[i];
                }
            }
            return "chrome.exe";
        }

        /// WindAI turns voice commands on when it starts, and then gets the model for them.
        internal static void SaveVoiceChoice(string statePath, bool on)
        {
            JavaScriptSerializer json = new JavaScriptSerializer();
            json.MaxJsonLength = int.MaxValue;
            Dictionary<string, object> state = null;
            try
            {
                state = json.Deserialize<Dictionary<string, object>>(File.ReadAllText(statePath));
            }
            catch
            {
                // None yet, or one that WindAI can't read either.
            }
            state = state ?? new Dictionary<string, object>();
            object settings;
            state.TryGetValue("settings", out settings);
            Dictionary<string, object> values = settings as Dictionary<string, object> ?? new Dictionary<string, object>();
            values["voiceEnabled"] = on;
            state["settings"] = values;

            Directory.CreateDirectory(Path.GetDirectoryName(statePath));
            string temp = statePath + ".setup";
            File.WriteAllText(temp, json.Serialize(state));
            if (File.Exists(statePath))
            {
                File.Replace(temp, statePath, null);
            }
            else
            {
                File.Move(temp, statePath);
            }
        }

        private void HandleLaunchApp(string exePath, string installDir, bool? voice)
        {
            if (voice.HasValue)
            {
                try
                {
                    SaveVoiceChoice(Path.Combine(GetWindAiAppDataDir(), "state.json"), voice.Value);
                }
                catch
                {
                    // It can still be changed in Settings.
                }
            }

            // Synchronously release port 48923 BEFORE starting WindAI
            StopChromeDetector();
            StartWindAI(exePath, installDir);

            Dispatcher.BeginInvoke(new Action(delegate
            {
                _isBusy = false;
                Close();
            }));
        }

        private static void StartWindAI(string exePath, string installDir)
        {
            try
            {
                if (!string.IsNullOrEmpty(exePath) && File.Exists(exePath))
                {
                    // Launch via explorer.exe so WindAI runs at standard (non-admin) user integrity,
                    // keeping Chrome WebSocket, tray icons, and Windows notifications working identically.
                    ProcessStartInfo psi = new ProcessStartInfo();
                    psi.FileName = "explorer.exe";
                    psi.Arguments = "\"" + exePath + "\"";
                    psi.WorkingDirectory = string.IsNullOrEmpty(installDir)
                        ? Path.GetDirectoryName(exePath)
                        : installDir;
                    psi.UseShellExecute = true;
                    Process.Start(psi);
                }
            }
            catch
            {
            }
        }

        /// Updates an existing install without any window, keeps the choices made when it was
        /// installed, and starts WindAI again. A failed update puts the previous windai.exe back.
        public int RunQuietUpdate()
        {
            string exePath = Path.Combine(_targetInstallDir, ExeName);
            if (string.IsNullOrEmpty(_targetInstallDir) || !File.Exists(exePath))
            {
                throw new DirectoryNotFoundException("WindAI was not found in \"" + _targetInstallDir + "\".");
            }

            Dictionary<string, object> manifest = TryReadManifest(_targetInstallDir);
            bool enableChrome = GetBool(
                manifest,
                "chromeEnabled",
                File.Exists(Path.Combine(_targetInstallDir, "chrome-island-bridge", "manifest.json"))
            );
            bool enableAntigravity = GetBool(manifest, "antigravityConfigured", false) && HasAntigravityConfiguration();
            bool desktopShortcut = File.Exists(Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory),
                "WindAI.lnk"
            ));
            bool startMenuShortcut = File.Exists(StartMenuShortcutPath()) || File.Exists(OldStartMenuShortcutPath());
            bool launchAtStartup;
            using (RegistryKey runKey = Registry.CurrentUser.OpenSubKey(RunRegPath))
            {
                launchAtStartup = runKey != null && runKey.GetValue("WindAI") != null;
            }

            string previousExe = Path.Combine(_runtimeDir, "windai.previous.exe");
            File.Copy(exePath, previousExe, true);

            Dictionary<string, object> result = RunInstallEngine(
                _targetInstallDir,
                launchAtStartup,
                desktopShortcut,
                startMenuShortcut,
                enableChrome,
                enableAntigravity,
                HasClaudeHooks(),
                true
            );
            bool ok = GetBool(result, "ok", false);
            string error = GetString(result, "error");
            if (!ok)
            {
                try
                {
                    WaitUntilFree(exePath);
                    File.Copy(previousExe, exePath, true);
                }
                catch (Exception ex)
                {
                    error += "\n" + ex.Message;
                }
            }

            StartWindAI(exePath, _targetInstallDir);
            if (!ok)
            {
                System.Windows.Forms.MessageBox.Show(
                    "WindAI could not be updated:\n\n" + error,
                    AppName,
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error
                );
            }
            return ok ? 0 : 1;
        }

        private void HandleStartInstall(string reqId, Dictionary<string, object> msg)
        {
            if (_isBusy)
            {
                Dictionary<string, object> busy = new Dictionary<string, object>();
                busy["ok"] = false;
                busy["installDir"] = string.Empty;
                busy["exePath"] = string.Empty;
                busy["chromeBridgePath"] = string.Empty;
                busy["error"] = "Installation is already running.";
                SendResponse(reqId, true, busy, null);
                return;
            }

            Dictionary<string, object> options = null;
            object rawOptions;
            if (msg.TryGetValue("options", out rawOptions))
            {
                options = rawOptions as Dictionary<string, object>;
            }

            string programFiles = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
            string installDir = GetString(options, "installDir");
            if (string.IsNullOrEmpty(installDir))
            {
                installDir = Path.Combine(programFiles, AppName);
            }
            installDir = NormalizeDir(installDir);

            bool launchAtStartup = GetBool(options, "launchAtStartup", true);
            bool createDesktopShortcut = GetBool(options, "createDesktopShortcut", true);
            bool createStartMenuShortcut = GetBool(options, "createStartMenuShortcut", true);
            bool enableChrome = GetBool(options, "enableChrome", true);
            bool enableAntigravity = GetBool(options, "enableAntigravity", false);
            bool enableClaude = GetBool(options, "enableClaude", false);

            _isBusy = true;
            StopChromeDetector();

            Thread worker = new Thread(delegate()
            {
                Dictionary<string, object> result = RunInstallEngine(
                    installDir,
                    launchAtStartup,
                    createDesktopShortcut,
                    createStartMenuShortcut,
                    enableChrome,
                    enableAntigravity,
                    enableClaude,
                    false
                );
                _isBusy = false;
                SendResponse(reqId, true, result, null);
            });
            worker.IsBackground = true;
            worker.Start();
        }

        private void HandleStartUninstall(string reqId, Dictionary<string, object> msg)
        {
            if (_isBusy)
            {
                Dictionary<string, object> busy = new Dictionary<string, object>();
                busy["ok"] = false;
                busy["removedFilesCount"] = 0;
                busy["preservedOtherFiles"] = false;
                busy["error"] = "Uninstall is already running.";
                SendResponse(reqId, true, busy, null);
                return;
            }

            Dictionary<string, object> options = null;
            object rawOptions;
            if (msg.TryGetValue("options", out rawOptions))
            {
                options = rawOptions as Dictionary<string, object>;
            }

            bool removeAntigravity = GetBool(options, "removeAntigravity", true);
            bool removeAppData = GetBool(options, "removeAppData", false);
            string installDir = _targetInstallDir;

            _isBusy = true;
            StopChromeDetector();

            Thread worker = new Thread(delegate()
            {
                Dictionary<string, object> result = RunSafeUninstall(
                    installDir,
                    removeAntigravity,
                    removeAppData
                );
                _isBusy = false;
                SendResponse(reqId, true, result, null);
            });
            worker.IsBackground = true;
            worker.Start();
        }

        private Dictionary<string, object> RunInstallEngine(
            string installDir,
            bool launchAtStartup,
            bool createDesktopShortcut,
            bool createStartMenuShortcut,
            bool enableChrome,
            bool enableAntigravity,
            bool enableClaude,
            bool isUpdate
        )
        {
            string fullInstallDir = NormalizeDir(installDir);
            string exePath = Path.Combine(fullInstallDir, ExeName);
            string uninstallExePath = Path.Combine(fullInstallDir, UninstallExeName);
            string chromeBridgePath = Path.Combine(fullInstallDir, "chrome-island-bridge");
            string tempPayloadPath = Path.Combine(_runtimeDir, "payload.7z");
            bool antigravityConfigured = false;
            bool claudeConfigured = false;

            try
            {
                SendProgress("preparing", 4, "Preparing WindAI...", "Closing any running instance");
                StopRunningWindAI(fullInstallDir);

                long payloadOffset;
                long payloadLength;
                if (!Program.TryReadPayloadTrailer(_selfExePath, out payloadOffset, out payloadLength))
                {
                    throw new InvalidDataException("Invalid payload signature. Please rebuild WindAI-Setup.exe.");
                }

                ExtractOverlayPayload(_selfExePath, payloadOffset, payloadLength, tempPayloadPath);

                Directory.CreateDirectory(fullInstallDir);
                SendProgress("extracting", 14, "Installing WindAI...", "Extracting files...");

                RunSevenZipExtract(tempPayloadPath, fullInstallDir);

                if (!File.Exists(exePath))
                {
                    throw new InvalidOperationException(
                        "Main executable was not found after extraction: " + exePath
                    );
                }

                // Read extracted payload manifest before mutating optional files
                Dictionary<string, object> rawManifest = TryReadManifest(fullInstallDir);
                List<string> manifestFiles = SanitizeRelativeList(ReadStringList(rawManifest, "files"));
                List<string> manifestDirs = SanitizeRelativeList(ReadStringList(rawManifest, "directories"));
                if (manifestFiles.Count == 0)
                {
                    AddUniqueRelative(manifestFiles, ExeName);
                    AddUniqueRelative(manifestFiles, "resources/greetings.txt");
                    AddUniqueRelative(manifestFiles, "resources/island-mcp.mjs");
                    AddUniqueRelative(manifestFiles, "chrome-island-bridge/manifest.json");
                    AddUniqueRelative(manifestFiles, "chrome-island-bridge/background.js");
                    AddUniqueRelative(manifestFiles, "chrome-island-bridge/media-content.js");
                    AddUniqueRelative(manifestFiles, "chrome-island-bridge/notif-hook.js");
                    AddUniqueRelative(manifestFiles, "chrome-island-bridge/notif-relay.js");
                    AddUniqueRelative(manifestFiles, "chrome-island-bridge/insta-bridge.js");
                    AddUniqueRelative(manifestFiles, "chrome-island-bridge/insta-relay.js");
                    AddUniqueRelative(manifestFiles, "chrome-island-bridge/insta-dom-reader.js");
                    AddUniqueRelative(manifestFiles, "chrome-island-bridge/reply-content.js");
                    AddUniqueRelative(manifestFiles, "chrome-island-bridge/gmail-avatar-cache.js");
                    AddUniqueRelative(manifestFiles, "chrome-island-bridge/insta-thread-hook.js");
                    AddUniqueRelative(manifestFiles, "chrome-island-bridge/telegram-avatar-cache.js");
                    AddUniqueRelative(manifestFiles, "chrome-island-bridge/read-watch.js");
                    AddUniqueRelative(manifestFiles, "chrome-island-bridge/mail-finder.js");
                    AddUniqueRelative(manifestDirs, "resources");
                    AddUniqueRelative(manifestDirs, "chrome-island-bridge");
                }

                // Remove any legacy unsafe scripts left over from older installs (exact filenames only)
                TryDeleteFileWithRetry(Path.Combine(fullInstallDir, "uninstall.ps1"), 2);
                TryDeleteFileWithRetry(Path.Combine(fullInstallDir, "Uninstall.cmd"), 2);

                // Emit standalone GUI uninstaller by slicing host prefix bytes 0..payloadOffset
                ExtractHostAsUninstaller(_selfExePath, payloadOffset, uninstallExePath);

                if (enableChrome)
                {
                    string chromeManifestPath = Path.Combine(chromeBridgePath, "manifest.json");
                    if (!File.Exists(chromeManifestPath))
                    {
                        throw new InvalidOperationException(
                            "Chrome extension manifest was not found after extraction: " + chromeManifestPath
                        );
                    }
                }
                else
                {
                    // Delete ONLY manifest-listed chrome-island-bridge/* files (never recursive delete)
                    List<string> remainingFiles = new List<string>();
                    for (int i = 0; i < manifestFiles.Count; i++)
                    {
                        string rel = manifestFiles[i];
                        if (rel.StartsWith("chrome-island-bridge/", StringComparison.OrdinalIgnoreCase))
                        {
                            string targetFile;
                            if (TryResolveContainedPath(fullInstallDir, rel, out targetFile))
                            {
                                TryDeleteFileWithRetry(targetFile, 2);
                            }
                        }
                        else
                        {
                            remainingFiles.Add(rel);
                        }
                    }
                    manifestFiles = remainingFiles;

                    // Remove chrome-island-bridge directory only if empty
                    if (Directory.Exists(chromeBridgePath) && !IsReparsePoint(chromeBridgePath) && !IsDirectoryNonEmpty(chromeBridgePath))
                    {
                        try
                        {
                            Directory.Delete(chromeBridgePath, false);
                        }
                        catch
                        {
                        }
                    }
                    manifestDirs.RemoveAll(delegate(string d)
                    {
                        return string.Equals(d, "chrome-island-bridge", StringComparison.OrdinalIgnoreCase) &&
                            !Directory.Exists(chromeBridgePath);
                    });
                }

                if (enableAntigravity)
                {
                    SendProgress("antigravity", 86, "Connecting Antigravity MCP & Rules...", "Updating configuration");
                    ConfigureAntigravity(fullInstallDir);
                    antigravityConfigured = true;
                    SendProgress("antigravity", 92, "Connecting Antigravity MCP & Rules...", "Connected");
                }

                // WindAI works without it, so a settings file it cannot change does not stop the setup.
                if (enableClaude)
                {
                    SendProgress("claude", 93, "Connecting Claude Code...", "Updating its settings");
                    claudeConfigured = SetClaudeHooks(exePath, true);
                }

                // The token, clipboard and detector only serve the "connect Chrome" screen,
                // and the detector would hold the port WindAI needs.
                string installToken = string.Empty;
                if (enableChrome && isUpdate)
                {
                    if (File.Exists(Path.Combine(chromeBridgePath, "install-token.txt")))
                    {
                        AddUniqueRelative(manifestFiles, "chrome-island-bridge/install-token.txt");
                    }
                }
                else if (enableChrome)
                {
                    installToken = Guid.NewGuid().ToString("N");
                    string tokenPath = Path.Combine(chromeBridgePath, "install-token.txt");
                    File.WriteAllText(tokenPath, installToken, new UTF8Encoding(false));
                    AddUniqueRelative(manifestFiles, "chrome-island-bridge/install-token.txt");
                }

                AddUniqueRelative(manifestFiles, UninstallExeName);
                AddUniqueRelative(manifestFiles, ManifestFileName);

                WriteInstallManifest(
                    fullInstallDir,
                    _appVersion,
                    antigravityConfigured,
                    enableChrome,
                    createDesktopShortcut,
                    launchAtStartup,
                    manifestFiles,
                    manifestDirs
                );

                SendProgress("shortcuts", 95, "Creating shortcuts & system entry...", "Windows integration");
                int estimatedSizeKb = ComputeManifestFilesSizeKb(fullInstallDir, manifestFiles);
                CreateShortcutsAndRegistration(
                    fullInstallDir,
                    exePath,
                    uninstallExePath,
                    estimatedSizeKb,
                    launchAtStartup,
                    createDesktopShortcut,
                    createStartMenuShortcut
                );

                if (enableChrome && !isUpdate)
                {
                    // Before returning ok. The path is copied once it is needed.
                    StartChromeDetector(chromeBridgePath, installToken);
                }

                SendProgress("complete", 100, "All Set", string.Empty);

                Dictionary<string, object> ok = new Dictionary<string, object>();
                ok["ok"] = true;
                ok["installDir"] = fullInstallDir;
                ok["exePath"] = exePath;
                ok["chromeBridgePath"] = chromeBridgePath;
                ok["antigravityConfigured"] = antigravityConfigured;
                ok["claudeConfigured"] = claudeConfigured;
                ok["chromeEnabled"] = enableChrome;
                return ok;
            }
            catch (Exception ex)
            {
                StopChromeDetector();
                SendProgress("error", 0, "Installation failed", ex.Message);

                Dictionary<string, object> fail = new Dictionary<string, object>();
                fail["ok"] = false;
                fail["installDir"] = fullInstallDir;
                fail["exePath"] = exePath;
                fail["chromeBridgePath"] = chromeBridgePath;
                fail["antigravityConfigured"] = antigravityConfigured;
                fail["chromeEnabled"] = enableChrome;
                fail["error"] = ex.Message;
                return fail;
            }
            finally
            {
                try
                {
                    if (File.Exists(tempPayloadPath))
                    {
                        File.Delete(tempPayloadPath);
                    }
                }
                catch
                {
                }
            }
        }

        private static void ExtractHostAsUninstaller(string sourceExePath, long payloadOffset, string outputExePath)
        {
            if (payloadOffset <= 2)
            {
                throw new InvalidDataException("Invalid host executable length for Uninstall-WindAI.exe.");
            }

            string tempOut = outputExePath + ".tmp";
            byte[] buffer = new byte[1024 * 1024];
            long remaining = payloadOffset;
            bool checkedHeader = false;

            try
            {
                using (FileStream input = new FileStream(sourceExePath, FileMode.Open, FileAccess.Read, FileShare.Read))
                using (FileStream output = new FileStream(tempOut, FileMode.Create, FileAccess.Write, FileShare.None))
                {
                    while (remaining > 0)
                    {
                        int toRead = remaining > buffer.Length ? buffer.Length : (int)remaining;
                        int read = input.Read(buffer, 0, toRead);
                        if (read <= 0)
                        {
                            throw new EndOfStreamException("Unexpected end of host executable stream.");
                        }
                        if (!checkedHeader)
                        {
                            if (read < 2 || buffer[0] != 0x4D || buffer[1] != 0x5A)
                            {
                                throw new InvalidDataException("Installer host header failed PE MZ verification.");
                            }
                            checkedHeader = true;
                        }
                        output.Write(buffer, 0, read);
                        remaining -= read;
                    }
                }

                long writtenLen = new FileInfo(tempOut).Length;
                if (writtenLen != payloadOffset)
                {
                    throw new InvalidDataException("Uninstall-WindAI.exe size verification failed.");
                }

                if (File.Exists(outputExePath))
                {
                    File.Delete(outputExePath);
                }
                File.Move(tempOut, outputExePath);
            }
            catch
            {
                try
                {
                    if (File.Exists(tempOut)) File.Delete(tempOut);
                }
                catch
                {
                }
                throw;
            }
        }

        private Dictionary<string, object> RunSafeUninstall(
            string installDir,
            bool removeAntigravity,
            bool removeAppData
        )
        {
            string fullInstallDir = NormalizeDir(installDir);
            int removedFilesCount = 0;
            bool preservedOtherFiles = false;

            try
            {
                if (string.IsNullOrEmpty(fullInstallDir))
                {
                    throw new InvalidOperationException("Install directory path is empty.");
                }

                bool isProtectedTarget = IsProtectedDirectory(fullInstallDir);

                // Step 1 (0% -> 15%): Stop running WindAI cleanly
                SendProgress("closing", 6, "Closing WindAI...", "Stopping active instances");
                StopRunningWindAI(fullInstallDir);
                Thread.Sleep(150);
                SendProgress("closing", 15, "Closing WindAI...", "File handles released");

                // Needs windai.exe, so it comes before the files go.
                if (HasClaudeHooks())
                {
                    SendProgress("claude", 15, "Disconnecting Claude Code...", "Its other settings are kept");
                    SetClaudeHooks(Path.Combine(fullInstallDir, ExeName), false);
                }

                // Step 2 (15% -> 72%): Manifest-only file deletion (never recursive delete on installDir)
                Dictionary<string, object> manifest = TryReadManifest(fullInstallDir);
                bool usedFallback = false;
                List<string> filesToRemove;
                List<string> dirsToPrune;

                if (manifest != null)
                {
                    filesToRemove = SanitizeRelativeList(ReadStringList(manifest, "files"));
                    dirsToPrune = SanitizeRelativeList(ReadStringList(manifest, "directories"));
                    if (filesToRemove.Count == 0)
                    {
                        usedFallback = true;
                        filesToRemove = new List<string>(FallbackAllowedFiles);
                        dirsToPrune = new List<string>(FallbackAllowedDirs);
                    }
                }
                else
                {
                    usedFallback = true;
                    filesToRemove = new List<string>(FallbackAllowedFiles);
                    dirsToPrune = new List<string>(FallbackAllowedDirs);
                }

                // Always delete install-manifest.json last so partial failure keeps manifest intact
                filesToRemove.Sort(delegate(string a, string b)
                {
                    bool aMan = string.Equals(a, ManifestFileName, StringComparison.OrdinalIgnoreCase);
                    bool bMan = string.Equals(b, ManifestFileName, StringComparison.OrdinalIgnoreCase);
                    if (aMan == bMan) return string.Compare(a, b, StringComparison.OrdinalIgnoreCase);
                    return aMan ? 1 : -1;
                });

                if (Directory.Exists(fullInstallDir) && filesToRemove.Count > 0)
                {
                    int total = filesToRemove.Count;
                    int stepDelayMs = total <= 25 ? 28 : 0;
                    for (int i = 0; i < total; i++)
                    {
                        string rel = filesToRemove[i];
                        string fullPath;
                        if (!TryResolveContainedPath(fullInstallDir, rel, out fullPath))
                        {
                            continue;
                        }

                        if (File.Exists(fullPath) && !IsReparsePoint(fullPath))
                        {
                            if (TryDeleteFileWithRetry(fullPath, 6))
                            {
                                removedFilesCount++;
                            }
                        }

                        int pct = 15 + (int)Math.Round(((i + 1) * 57.0) / total);
                        SendProgress(
                            "files",
                            pct,
                            "Removing WindAI files...",
                            usedFallback ? "Allowlist: " + rel : rel
                        );
                        if (stepDelayMs > 0)
                        {
                            Thread.Sleep(stepDelayMs);
                        }
                    }
                }
                else
                {
                    SendProgress("files", 72, "Removing WindAI files...", "No remaining app files");
                }

                // Step 3 (72% -> 84%): Antigravity rollback
                if (removeAntigravity)
                {
                    SendProgress("antigravity", 75, "Cleaning Antigravity config...", "Removing MCP entry & rules");
                    RollbackAntigravity();
                    SendProgress("antigravity", 84, "Cleaning Antigravity config...", "Other MCP servers preserved");
                }
                else
                {
                    SendProgress("antigravity", 84, "Cleaning Antigravity config...", "Kept as requested");
                }

                // Step 4 (84% -> 94%): Shortcuts, Registry & Optional App Data
                SendProgress("shortcuts", 87, "Removing shortcuts...", "Start Menu, Desktop & registry");
                RemoveShortcutsAndRegistry();

                if (removeAppData)
                {
                    string appDataDir = GetWindAiAppDataDir();
                    if (!string.IsNullOrEmpty(appDataDir) && Directory.Exists(appDataDir) && IsExactWindAiAppData(appDataDir))
                    {
                        try
                        {
                            Directory.Delete(appDataDir, true);
                        }
                        catch
                        {
                        }
                    }
                }
                SendProgress("shortcuts", 94, "Removing shortcuts...", "System entries cleaned");

                // Step 5 (94% -> 100%): Empty-only directory pruning
                SendProgress("finishing", 96, "Finishing up...", "Checking empty directories");

                dirsToPrune.Sort(delegate(string a, string b)
                {
                    int depthA = a.Split('/').Length;
                    int depthB = b.Split('/').Length;
                    if (depthA != depthB) return depthB.CompareTo(depthA);
                    return b.Length.CompareTo(a.Length);
                });

                if (Directory.Exists(fullInstallDir))
                {
                    for (int i = 0; i < dirsToPrune.Count; i++)
                    {
                        string subDir;
                        if (!TryResolveContainedPath(fullInstallDir, dirsToPrune[i], out subDir))
                        {
                            continue;
                        }
                        if (Directory.Exists(subDir) && !IsReparsePoint(subDir) && !IsDirectoryNonEmpty(subDir))
                        {
                            try
                            {
                                Directory.Delete(subDir, false);
                            }
                            catch
                            {
                            }
                        }
                    }

                    if (!isProtectedTarget && !IsReparsePoint(fullInstallDir) && !IsDirectoryNonEmpty(fullInstallDir))
                    {
                        try
                        {
                            Directory.Delete(fullInstallDir, false);
                        }
                        catch
                        {
                        }
                    }

                    preservedOtherFiles = Directory.Exists(fullInstallDir) && IsDirectoryNonEmpty(fullInstallDir);
                }

                SendProgress("complete", 100, "WindAI Removed", string.Empty);

                Dictionary<string, object> ok = new Dictionary<string, object>();
                ok["ok"] = true;
                ok["removedFilesCount"] = removedFilesCount;
                ok["preservedOtherFiles"] = preservedOtherFiles;
                ok["installDir"] = fullInstallDir;
                return ok;
            }
            catch (Exception ex)
            {
                SendProgress("error", 0, "Uninstall failed", ex.Message);

                Dictionary<string, object> fail = new Dictionary<string, object>();
                fail["ok"] = false;
                fail["removedFilesCount"] = removedFilesCount;
                fail["preservedOtherFiles"] = preservedOtherFiles;
                fail["installDir"] = fullInstallDir;
                fail["error"] = ex.Message;
                return fail;
            }
        }

        private void ConfigureAntigravity(string installDir)
        {
            string mcpPath = Path.Combine(installDir, "resources", "island-mcp.mjs");
            if (!File.Exists(mcpPath))
            {
                throw new FileNotFoundException("Bundled Antigravity MCP bridge was not found.", mcpPath);
            }

            string normalizedMcpPath = mcpPath.Replace('\\', '/');
            string userProfile = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
            string geminiRoot = Path.Combine(userProfile, ".gemini");
            string antigravityDir = Path.Combine(geminiRoot, "antigravity");
            string configDir = Path.Combine(geminiRoot, "config");

            Directory.CreateDirectory(antigravityDir);
            UpsertMcpConfig(Path.Combine(antigravityDir, "mcp_config.json"), normalizedMcpPath);

            if (Directory.Exists(configDir))
            {
                UpsertMcpConfig(Path.Combine(configDir, "mcp_config.json"), normalizedMcpPath);
            }

            UpsertGlobalGeminiRules(Path.Combine(geminiRoot, "GEMINI.md"));
        }

        private void UpsertMcpConfig(string configPath, string normalizedMcpPath)
        {
            Dictionary<string, object> root = new Dictionary<string, object>();

            if (File.Exists(configPath))
            {
                string bakPath = configPath + ".windai.bak";
                if (!File.Exists(bakPath))
                {
                    File.Copy(configPath, bakPath, false);
                }

                string existing = File.ReadAllText(configPath, Encoding.UTF8);
                if (!string.IsNullOrEmpty(existing.Trim()))
                {
                    Dictionary<string, object> parsed = _json.Deserialize<Dictionary<string, object>>(existing);
                    if (parsed != null)
                    {
                        root = parsed;
                    }
                }
            }

            Dictionary<string, object> servers = null;
            object serversObj;
            if (root.TryGetValue("mcpServers", out serversObj))
            {
                servers = serversObj as Dictionary<string, object>;
            }
            if (servers == null)
            {
                servers = new Dictionary<string, object>();
                root["mcpServers"] = servers;
            }

            // Remove legacy "dynamic-island" entry only if it points to island-mcp.mjs
            object legacyObj;
            if (servers.TryGetValue("dynamic-island", out legacyObj) && IsLegacyIslandMcpEntry(legacyObj))
            {
                servers.Remove("dynamic-island");
            }

            Dictionary<string, object> windaiEntry = new Dictionary<string, object>();
            windaiEntry["command"] = "node";
            windaiEntry["args"] = new string[] { normalizedMcpPath };
            servers["windai"] = windaiEntry;

            string pretty = SimpleJsonFormatter.PrettyPrint(_json.Serialize(root));
            string dir = Path.GetDirectoryName(configPath);
            if (!string.IsNullOrEmpty(dir))
            {
                Directory.CreateDirectory(dir);
            }
            File.WriteAllText(configPath, pretty, new UTF8Encoding(false));
        }

        private static bool IsLegacyIslandMcpEntry(object entryObj)
        {
            Dictionary<string, object> entry = entryObj as Dictionary<string, object>;
            if (entry == null) return false;
            object argsObj;
            if (!entry.TryGetValue("args", out argsObj) || argsObj == null) return false;
            IEnumerable enumerable = argsObj as IEnumerable;
            if (enumerable == null || argsObj is string) return false;
            foreach (object item in enumerable)
            {
                if (item != null && item.ToString().IndexOf("island-mcp.mjs", StringComparison.OrdinalIgnoreCase) >= 0)
                {
                    return true;
                }
            }
            return false;
        }

        private static void UpsertGlobalGeminiRules(string geminiMdPath)
        {
            string ruleBlock = string.Join("\r\n", new string[]
            {
                RuleStartMarker,
                "## WindAI Dynamic Island Live Progress Sync",
                "Whenever the `windai` (or `dynamic-island`) MCP server is available:",
                "1. At the start of any multi-step task, call `island_set_tasks` with the ordered checklist (`status: \"in_progress\"` for the first, `\"pending\"` for the rest) and `liveActivity: \"Thinking...\"`.",
                "2. Continuously call `island_set_activity` as you work with short, real-time status lines matching what you are doing right now — e.g., `\"Thinking...\"`, `\"Calling tool: read_file\"`, `\"Editing InboxTab.tsx\"`, `\"Running tsc --noEmit\"`, `\"Verifying Media controls\"`. Never put a summary paragraph in `liveActivity`.",
                "3. As each checklist item completes, call `island_update_task` to mark it `\"done\"`, move the next item to `\"in_progress\"`, and pass the next live action string.",
                "4. When finished (or after any standalone quick task), call `island_finish_task` with a brief completion title so the Dynamic Island pops the \"Task Finished — What's next?\" alert.",
                RuleEndMarker
            });

            string parent = Path.GetDirectoryName(geminiMdPath);
            if (!string.IsNullOrEmpty(parent))
            {
                Directory.CreateDirectory(parent);
            }

            string existing = File.Exists(geminiMdPath)
                ? File.ReadAllText(geminiMdPath, Encoding.UTF8)
                : string.Empty;

            int startIdx = existing.IndexOf(RuleStartMarker, StringComparison.Ordinal);
            int endIdx = startIdx >= 0
                ? existing.IndexOf(RuleEndMarker, startIdx + RuleStartMarker.Length, StringComparison.Ordinal)
                : -1;

            string updated;
            if (startIdx >= 0 && endIdx > startIdx)
            {
                int afterEnd = endIdx + RuleEndMarker.Length;
                updated = existing.Substring(0, startIdx) + ruleBlock + existing.Substring(afterEnd);
            }
            else if (string.IsNullOrEmpty(existing.Trim()))
            {
                updated = ruleBlock + "\r\n";
            }
            else
            {
                updated = existing.TrimEnd('\r', '\n') + "\r\n\r\n" + ruleBlock + "\r\n";
            }

            File.WriteAllText(geminiMdPath, updated, new UTF8Encoding(false));
        }

        private static void StopRunningWindAI(string targetInstallDir)
        {
            string normDir = NormalizeDir(targetInstallDir);
            string expectedExe = string.IsNullOrEmpty(normDir)
                ? string.Empty
                : Path.Combine(normDir, ExeName);
            int selfPid = Process.GetCurrentProcess().Id;
            string[] names = new string[] { "windai", "windai-island", "WindAI-Island", "WindAI Island" };
            bool stoppedAny = false;

            for (int n = 0; n < names.Length; n++)
            {
                Process[] procs = null;
                try
                {
                    procs = Process.GetProcessesByName(names[n]);
                }
                catch
                {
                }

                if (procs == null)
                {
                    continue;
                }

                for (int i = 0; i < procs.Length; i++)
                {
                    Process p = procs[i];
                    try
                    {
                        if (p.Id == selfPid || p.HasExited)
                        {
                            continue;
                        }

                        bool shouldStop = false;
                        string procPath = string.Empty;
                        bool pathLookupFailed = false;
                        try
                        {
                            procPath = p.MainModule != null ? p.MainModule.FileName : string.Empty;
                        }
                        catch
                        {
                            pathLookupFailed = true;
                        }

                        if (!string.IsNullOrEmpty(procPath) && !string.IsNullOrEmpty(expectedExe))
                        {
                            shouldStop = string.Equals(
                                Path.GetFullPath(procPath),
                                Path.GetFullPath(expectedExe),
                                StringComparison.OrdinalIgnoreCase
                            );
                        }
                        else if (string.Equals(names[n], "windai", StringComparison.OrdinalIgnoreCase) &&
                            (pathLookupFailed || string.IsNullOrEmpty(expectedExe)))
                        {
                            shouldStop = true;
                        }
                        else if (string.IsNullOrEmpty(expectedExe))
                        {
                            shouldStop = true;
                        }

                        if (!shouldStop)
                        {
                            continue;
                        }

                        stoppedAny = true;
                        p.CloseMainWindow();
                        if (!p.WaitForExit(1400))
                        {
                            p.Kill();
                            p.WaitForExit(1500);
                        }
                    }
                    catch
                    {
                    }
                    finally
                    {
                        p.Dispose();
                    }
                }
            }

            Thread.Sleep(stoppedAny ? 400 : 250);
            WaitUntilFree(expectedExe);
        }

        // Windows can hold an exe for a few seconds after it was closed or written.
        private static void WaitUntilFree(string path)
        {
            for (int i = 0; i < 40 && File.Exists(path); i++)
            {
                try
                {
                    using (File.Open(path, FileMode.Open, FileAccess.ReadWrite, FileShare.None))
                    {
                        return;
                    }
                }
                catch (Exception)
                {
                    Thread.Sleep(250);
                }
            }
        }

        private void RollbackAntigravity()
        {
            string userProfile = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
            string geminiRoot = Path.Combine(userProfile, ".gemini");
            string[] mcpPaths = new string[]
            {
                Path.Combine(geminiRoot, "antigravity", "mcp_config.json"),
                Path.Combine(geminiRoot, "config", "mcp_config.json")
            };

            for (int i = 0; i < mcpPaths.Length; i++)
            {
                RemoveWindAiFromMcpConfig(mcpPaths[i]);
            }

            StripGlobalGeminiRules(Path.Combine(geminiRoot, "GEMINI.md"));
        }

        private void RemoveWindAiFromMcpConfig(string configPath)
        {
            if (string.IsNullOrEmpty(configPath) || !File.Exists(configPath))
            {
                return;
            }

            try
            {
                string existing = File.ReadAllText(configPath, Encoding.UTF8);
                if (string.IsNullOrEmpty(existing.Trim()))
                {
                    return;
                }

                Dictionary<string, object> root = _json.Deserialize<Dictionary<string, object>>(existing);
                if (root == null) return;

                object serversObj;
                if (!root.TryGetValue("mcpServers", out serversObj)) return;
                Dictionary<string, object> servers = serversObj as Dictionary<string, object>;
                if (servers == null) return;

                bool changed = false;
                if (servers.ContainsKey("windai"))
                {
                    servers.Remove("windai");
                    changed = true;
                }

                object legacyObj;
                if (servers.TryGetValue("dynamic-island", out legacyObj) && IsLegacyIslandMcpEntry(legacyObj))
                {
                    servers.Remove("dynamic-island");
                    changed = true;
                }

                if (changed)
                {
                    string pretty = SimpleJsonFormatter.PrettyPrint(_json.Serialize(root));
                    File.WriteAllText(configPath, pretty, new UTF8Encoding(false));
                }
            }
            catch
            {
            }
        }

        private static void StripGlobalGeminiRules(string geminiMdPath)
        {
            if (string.IsNullOrEmpty(geminiMdPath) || !File.Exists(geminiMdPath))
            {
                return;
            }

            try
            {
                string md = File.ReadAllText(geminiMdPath, Encoding.UTF8);
                int sIdx = md.IndexOf(RuleStartMarker, StringComparison.Ordinal);
                if (sIdx < 0) return;

                int eIdx = md.IndexOf(RuleEndMarker, sIdx + RuleStartMarker.Length, StringComparison.Ordinal);
                if (eIdx <= sIdx) return;

                string before = md.Substring(0, sIdx).TrimEnd('\r', '\n');
                string after = md.Substring(eIdx + RuleEndMarker.Length).TrimStart('\r', '\n');
                string nextMd;
                if (!string.IsNullOrEmpty(before) && !string.IsNullOrEmpty(after))
                {
                    nextMd = before + "\r\n\r\n" + after + "\r\n";
                }
                else if (!string.IsNullOrEmpty(before))
                {
                    nextMd = before + "\r\n";
                }
                else if (!string.IsNullOrEmpty(after))
                {
                    nextMd = after + "\r\n";
                }
                else
                {
                    nextMd = string.Empty;
                }

                File.WriteAllText(geminiMdPath, nextMd, new UTF8Encoding(false));
            }
            catch
            {
            }
        }

        private bool HasAntigravityConfiguration()
        {
            try
            {
                string userProfile = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
                string geminiRoot = Path.Combine(userProfile, ".gemini");
                string[] mcpPaths = new string[]
                {
                    Path.Combine(geminiRoot, "antigravity", "mcp_config.json"),
                    Path.Combine(geminiRoot, "config", "mcp_config.json")
                };

                for (int i = 0; i < mcpPaths.Length; i++)
                {
                    if (!File.Exists(mcpPaths[i])) continue;
                    string raw = File.ReadAllText(mcpPaths[i], Encoding.UTF8);
                    if (string.IsNullOrEmpty(raw.Trim())) continue;
                    Dictionary<string, object> root = _json.Deserialize<Dictionary<string, object>>(raw);
                    object serversObj;
                    if (root != null && root.TryGetValue("mcpServers", out serversObj))
                    {
                        Dictionary<string, object> servers = serversObj as Dictionary<string, object>;
                        if (servers != null)
                        {
                            if (servers.ContainsKey("windai")) return true;
                            object legacyObj;
                            if (servers.TryGetValue("dynamic-island", out legacyObj) && IsLegacyIslandMcpEntry(legacyObj))
                            {
                                return true;
                            }
                        }
                    }
                }

                string geminiMd = Path.Combine(geminiRoot, "GEMINI.md");
                if (File.Exists(geminiMd))
                {
                    string md = File.ReadAllText(geminiMd, Encoding.UTF8);
                    if (md.IndexOf(RuleStartMarker, StringComparison.Ordinal) >= 0)
                    {
                        return true;
                    }
                }
            }
            catch
            {
            }
            return false;
        }

        private static string StartMenuShortcutPath()
        {
            return Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData),
                @"Microsoft\Windows\Start Menu\Programs\WindAI\WindAI.lnk"
            );
        }

        /// Up to version 1.2.1 it had no folder.
        private static string OldStartMenuShortcutPath()
        {
            return Path.GetDirectoryName(StartMenuShortcutPath()) + ".lnk";
        }

        private static void RemoveStartMenuShortcuts()
        {
            string folder = Path.GetDirectoryName(StartMenuShortcutPath());
            TryDeleteFileWithRetry(OldStartMenuShortcutPath(), 2);
            TryDeleteFileWithRetry(StartMenuShortcutPath(), 2);
            TryDeleteFileWithRetry(Path.Combine(folder, "Uninstall WindAI.lnk"), 2);
            if (Directory.Exists(folder) && !IsDirectoryNonEmpty(folder))
            {
                Directory.Delete(folder, false);
            }
        }

        /// <summary>WindAI adds this task itself, for an early start; the name is the one in startup.rs.</summary>
        private static void RemoveStartupTask()
        {
            ProcessStartInfo psi = new ProcessStartInfo();
            psi.FileName = Path.Combine(Environment.SystemDirectory, "schtasks.exe");
            psi.Arguments = "/delete /f /tn \"WindAI start for " + Environment.UserName + "\"";
            psi.UseShellExecute = false;
            psi.CreateNoWindow = true;
            using (Process p = Process.Start(psi))
            {
                p.WaitForExit(10000);
            }
        }

        private static void RemoveShortcutsAndRegistry()
        {
            try
            {
                RemoveStartMenuShortcuts();
            }
            catch
            {
            }

            try
            {
                RemoveStartupTask();
            }
            catch
            {
            }

            try
            {
                string desktopShortcut = Path.Combine(
                    Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory),
                    "WindAI.lnk"
                );
                TryDeleteFileWithRetry(desktopShortcut, 2);
            }
            catch
            {
            }

            try
            {
                string profileDesktopShortcut = Path.Combine(
                    Environment.GetFolderPath(Environment.SpecialFolder.UserProfile),
                    @"Desktop\WindAI.lnk"
                );
                TryDeleteFileWithRetry(profileDesktopShortcut, 2);
            }
            catch
            {
            }

            try
            {
                using (RegistryKey runKey = Registry.CurrentUser.OpenSubKey(RunRegPath, true))
                {
                    if (runKey != null)
                    {
                        runKey.DeleteValue("WindAI", false);
                    }
                }
            }
            catch
            {
            }

            try
            {
                Registry.CurrentUser.DeleteSubKeyTree(UninstallRegPath, false);
            }
            catch
            {
            }
        }

        private static string GetWindAiAppDataDir()
        {
            string appData = Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData);
            if (string.IsNullOrEmpty(appData)) return string.Empty;
            return NormalizeDir(Path.Combine(appData, AppName));
        }

        private static bool IsExactWindAiAppData(string candidatePath)
        {
            string expected = GetWindAiAppDataDir();
            if (string.IsNullOrEmpty(expected) || string.IsNullOrEmpty(candidatePath))
            {
                return false;
            }
            return string.Equals(NormalizeDir(candidatePath), expected, StringComparison.OrdinalIgnoreCase);
        }

        private static string NormalizeDir(string dirPath)
        {
            if (string.IsNullOrEmpty(dirPath)) return string.Empty;
            try
            {
                return Path.GetFullPath(dirPath.Trim()).TrimEnd('\\');
            }
            catch
            {
                return dirPath.Trim().Replace('/', '\\').TrimEnd('\\');
            }
        }

        private static bool IsProtectedDirectory(string dirPath)
        {
            string norm = NormalizeDir(dirPath);
            if (string.IsNullOrEmpty(norm)) return true;

            try
            {
                if (norm.Length <= 3 && norm.EndsWith(":"))
                {
                    return true;
                }
                string root = NormalizeDir(Path.GetPathRoot(norm + "\\"));
                if (!string.IsNullOrEmpty(root) && string.Equals(norm, root, StringComparison.OrdinalIgnoreCase))
                {
                    return true;
                }
            }
            catch
            {
                return true;
            }

            string userProfile = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
            string localAppData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            string appData = Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData);

            string[] protectedDirs = new string[]
            {
                userProfile,
                Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory),
                Environment.GetFolderPath(Environment.SpecialFolder.Desktop),
                Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments),
                string.IsNullOrEmpty(userProfile) ? string.Empty : Path.Combine(userProfile, "Downloads"),
                Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),
                Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86),
                localAppData,
                string.IsNullOrEmpty(localAppData) ? string.Empty : Path.Combine(localAppData, "Programs"),
                appData,
                Environment.GetFolderPath(Environment.SpecialFolder.Windows),
                @"C:\Windows"
            };

            for (int i = 0; i < protectedDirs.Length; i++)
            {
                string p = NormalizeDir(protectedDirs[i]);
                if (!string.IsNullOrEmpty(p) && string.Equals(norm, p, StringComparison.OrdinalIgnoreCase))
                {
                    return true;
                }
            }

            return false;
        }

        private static bool TryResolveContainedPath(string baseInstallDir, string relativePosix, out string fullPath)
        {
            fullPath = string.Empty;
            if (string.IsNullOrEmpty(baseInstallDir) || string.IsNullOrEmpty(relativePosix))
            {
                return false;
            }
            string raw = relativePosix.Trim();
            if (raw.Length == 0 || Path.IsPathRooted(raw) || raw.StartsWith("\\") || raw.StartsWith("/") || raw.IndexOf(':') >= 0)
            {
                return false;
            }

            string normalizedRel = raw.Replace('\\', '/');
            string[] segments = normalizedRel.Split('/');
            for (int i = 0; i < segments.Length; i++)
            {
                string seg = segments[i];
                if (seg.Length == 0 || seg == "." || seg == "..")
                {
                    return false;
                }
            }

            try
            {
                string normBase = NormalizeDir(baseInstallDir);
                string combined = Path.GetFullPath(Path.Combine(normBase, normalizedRel.Replace('/', '\\')));
                string basePrefix = normBase + "\\";
                if (!combined.StartsWith(basePrefix, StringComparison.OrdinalIgnoreCase))
                {
                    return false;
                }
                fullPath = combined;
                return true;
            }
            catch
            {
                return false;
            }
        }

        private static bool IsReparsePoint(string path)
        {
            try
            {
                FileAttributes attrs = File.GetAttributes(path);
                return (attrs & FileAttributes.ReparsePoint) != 0;
            }
            catch
            {
                return false;
            }
        }

        private static bool IsDirectoryNonEmpty(string dirPath)
        {
            try
            {
                using (IEnumerator<string> en = Directory.EnumerateFileSystemEntries(dirPath).GetEnumerator())
                {
                    return en.MoveNext();
                }
            }
            catch
            {
                return true;
            }
        }

        private static bool TryDeleteFileWithRetry(string filePath, int maxAttempts)
        {
            if (string.IsNullOrEmpty(filePath) || !File.Exists(filePath))
            {
                return false;
            }

            for (int attempt = 0; attempt < maxAttempts; attempt++)
            {
                try
                {
                    FileAttributes attrs = File.GetAttributes(filePath);
                    if ((attrs & FileAttributes.ReadOnly) != 0)
                    {
                        File.SetAttributes(filePath, attrs & ~FileAttributes.ReadOnly);
                    }
                    File.Delete(filePath);
                    return true;
                }
                catch
                {
                    if (!File.Exists(filePath))
                    {
                        return true;
                    }
                    if (attempt + 1 < maxAttempts)
                    {
                        Thread.Sleep(150);
                    }
                }
            }
            return false;
        }

        private Dictionary<string, object> TryReadManifest(string installDir)
        {
            if (string.IsNullOrEmpty(installDir)) return null;
            string manifestPath = Path.Combine(NormalizeDir(installDir), ManifestFileName);
            if (!File.Exists(manifestPath)) return null;
            try
            {
                string raw = File.ReadAllText(manifestPath, Encoding.UTF8);
                if (string.IsNullOrEmpty(raw.Trim())) return null;
                return _json.Deserialize<Dictionary<string, object>>(raw);
            }
            catch
            {
                return null;
            }
        }

        private void WriteInstallManifest(
            string installDir,
            string appVersion,
            bool antigravityConfigured,
            bool chromeEnabled,
            bool desktopShortcut,
            bool startupRegistered,
            List<string> files,
            List<string> directories
        )
        {
            Dictionary<string, object> manifest = new Dictionary<string, object>();
            manifest["schemaVersion"] = 1;
            manifest["app"] = AppName;
            manifest["appVersion"] = appVersion;
            manifest["installDir"] = NormalizeDir(installDir);
            manifest["antigravityConfigured"] = antigravityConfigured;
            manifest["chromeEnabled"] = chromeEnabled;
            manifest["desktopShortcut"] = desktopShortcut;
            manifest["startupRegistered"] = startupRegistered;
            manifest["files"] = SanitizeRelativeList(files);
            manifest["directories"] = SanitizeRelativeList(directories);

            string pretty = SimpleJsonFormatter.PrettyPrint(_json.Serialize(manifest));
            File.WriteAllText(Path.Combine(installDir, ManifestFileName), pretty, new UTF8Encoding(false));
        }

        private static List<string> ReadStringList(Dictionary<string, object> dict, string key)
        {
            List<string> result = new List<string>();
            if (dict == null) return result;
            object rawObj;
            if (!dict.TryGetValue(key, out rawObj) || rawObj == null || rawObj is string)
            {
                return result;
            }
            IEnumerable en = rawObj as IEnumerable;
            if (en == null) return result;
            foreach (object item in en)
            {
                if (item != null)
                {
                    result.Add(item.ToString());
                }
            }
            return result;
        }

        private static List<string> SanitizeRelativeList(List<string> input)
        {
            List<string> output = new List<string>();
            if (input == null) return output;
            for (int i = 0; i < input.Count; i++)
            {
                AddUniqueRelative(output, input[i]);
            }
            return output;
        }

        private static void AddUniqueRelative(List<string> list, string rawPath)
        {
            if (string.IsNullOrEmpty(rawPath)) return;
            string clean = rawPath.Trim().Replace('\\', '/');
            if (clean.Length == 0 || Path.IsPathRooted(clean) || clean.StartsWith("/") || clean.IndexOf(':') >= 0)
            {
                return;
            }
            string[] parts = clean.Split('/');
            for (int i = 0; i < parts.Length; i++)
            {
                if (parts[i].Length == 0 || parts[i] == "." || parts[i] == "..")
                {
                    return;
                }
            }
            for (int i = 0; i < list.Count; i++)
            {
                if (string.Equals(list[i], clean, StringComparison.OrdinalIgnoreCase))
                {
                    return;
                }
            }
            list.Add(clean);
        }

        private static int ComputeManifestFilesSizeKb(string installDir, List<string> files)
        {
            long bytes = 0;
            for (int i = 0; i < files.Count; i++)
            {
                string fullPath;
                if (TryResolveContainedPath(installDir, files[i], out fullPath) && File.Exists(fullPath))
                {
                    try
                    {
                        bytes += new FileInfo(fullPath).Length;
                    }
                    catch
                    {
                    }
                }
            }
            return (int)Math.Min(int.MaxValue, bytes / 1024L);
        }

        private void ExtractOverlayPayload(string exePath, long offset, long length, string outputPath)
        {
            byte[] buffer = new byte[1024 * 1024];
            long remaining = length;
            long copied = 0;
            int lastPercent = -1;
            double totalMb = length / (1024.0 * 1024.0);

            using (FileStream input = new FileStream(exePath, FileMode.Open, FileAccess.Read, FileShare.Read))
            using (FileStream output = new FileStream(outputPath, FileMode.Create, FileAccess.Write, FileShare.None))
            {
                input.Seek(offset, SeekOrigin.Begin);
                while (remaining > 0)
                {
                    int toRead = remaining > buffer.Length ? buffer.Length : (int)remaining;
                    int read = input.Read(buffer, 0, toRead);
                    if (read <= 0)
                    {
                        throw new EndOfStreamException("Unexpected end of installer payload stream.");
                    }

                    output.Write(buffer, 0, read);
                    remaining -= read;
                    copied += read;

                    int mapped = 5 + (int)Math.Round((copied * 9.0) / length);
                    if (mapped != lastPercent)
                    {
                        lastPercent = mapped;
                        string detail = string.Format(
                            "Reading package ({0:0.0} / {1:0.0} MB)",
                            copied / (1024.0 * 1024.0),
                            totalMb
                        );
                        SendProgress("preparing", mapped, "Preparing WindAI...", detail);
                    }
                }
            }
        }

        private void RunSevenZipExtract(string archivePath, string installDir)
        {
            if (!File.Exists(_sevenZipPath))
            {
                Program.ExtractResourceToFile("7za.exe", _sevenZipPath);
            }
            if (!File.Exists(_sevenZipPath))
            {
                throw new FileNotFoundException("Bundled 7za.exe extractor is missing.", _sevenZipPath);
            }

            string cleanOut = installDir.TrimEnd('\\');
            ProcessStartInfo psi = new ProcessStartInfo();
            psi.FileName = _sevenZipPath;
            psi.Arguments = string.Format("x -y -bsp1 -o\"{0}\" \"{1}\"", cleanOut, archivePath);
            psi.CreateNoWindow = true;
            psi.UseShellExecute = false;
            psi.RedirectStandardOutput = true;
            psi.RedirectStandardError = true;
            psi.StandardOutputEncoding = Encoding.UTF8;
            psi.StandardErrorEncoding = Encoding.UTF8;
            psi.WindowStyle = ProcessWindowStyle.Hidden;

            StringBuilder stderrBuilder = new StringBuilder();
            int lastMapped = 14;

            using (Process proc = Process.Start(psi))
            {
                if (proc == null)
                {
                    throw new InvalidOperationException("Failed to launch 7za.exe extractor.");
                }

                proc.ErrorDataReceived += delegate(object s, DataReceivedEventArgs ev)
                {
                    if (!string.IsNullOrEmpty(ev.Data))
                    {
                        lock (stderrBuilder)
                        {
                            stderrBuilder.AppendLine(ev.Data);
                        }
                    }
                };
                proc.BeginErrorReadLine();
                try
                {
                    // The island on screen goes first.
                    proc.PriorityClass = ProcessPriorityClass.BelowNormal;
                }
                catch
                {
                }

                char[] charBuf = new char[512];
                StringBuilder segment = new StringBuilder();
                StreamReader reader = proc.StandardOutput;
                int count;

                while ((count = reader.Read(charBuf, 0, charBuf.Length)) > 0)
                {
                    for (int i = 0; i < count; i++)
                    {
                        char ch = charBuf[i];
                        if (ch == '\r' || ch == '\n' || ch == '\b')
                        {
                            if (segment.Length > 0)
                            {
                                lastMapped = HandleSevenZipProgressLine(segment.ToString(), lastMapped);
                                segment.Length = 0;
                            }
                        }
                        else
                        {
                            segment.Append(ch);
                        }
                    }
                }

                if (segment.Length > 0)
                {
                    HandleSevenZipProgressLine(segment.ToString(), lastMapped);
                }

                proc.WaitForExit();
                if (proc.ExitCode != 0)
                {
                    string errText;
                    lock (stderrBuilder)
                    {
                        errText = stderrBuilder.ToString().Trim();
                    }
                    throw new InvalidOperationException(
                        string.Format(
                            "Extraction failed (7za exit code {0}). {1}",
                            proc.ExitCode,
                            errText
                        ).Trim()
                    );
                }
            }
        }

        private int HandleSevenZipProgressLine(string rawLine, int lastMapped)
        {
            string line = rawLine.Trim();
            if (line.Length == 0)
            {
                return lastMapped;
            }

            Match match = PercentRegex.Match(line);
            if (!match.Success)
            {
                return lastMapped;
            }

            int rawPct;
            if (!int.TryParse(match.Groups[1].Value, out rawPct))
            {
                return lastMapped;
            }
            if (rawPct < 0) rawPct = 0;
            if (rawPct > 100) rawPct = 100;

            // Map 0..100% real 7za extraction onto 14..84%
            int mapped = 14 + (int)Math.Round(rawPct * 0.70);
            if (mapped <= lastMapped && rawPct < 100)
            {
                return lastMapped;
            }

            string detail = ExtractSevenZipDetail(line, match);
            SendProgress("extracting", mapped, "Installing WindAI...", detail);
            return mapped;
        }

        private static string ExtractSevenZipDetail(string line, Match match)
        {
            int afterIdx = match.Index + match.Length;
            if (afterIdx < line.Length)
            {
                string tail = line.Substring(afterIdx).Trim();
                if (tail.StartsWith("-"))
                {
                    tail = tail.Substring(1).Trim();
                }
                if (tail.Length > 0)
                {
                    return tail;
                }
            }
            return "Extracting files...";
        }

        private void CreateShortcutsAndRegistration(
            string installDir,
            string exePath,
            string uninstallExePath,
            int estimatedSizeKb,
            bool launchAtStartup,
            bool createDesktopShortcut,
            bool createStartMenuShortcut
        )
        {
            try
            {
                RemoveStartMenuShortcuts();
            }
            catch
            {
            }
            if (createStartMenuShortcut)
            {
                // Windows shows a folder only when more than one thing is in it.
                string folder = Path.GetDirectoryName(StartMenuShortcutPath());
                Directory.CreateDirectory(folder);
                CreateShortcut(StartMenuShortcutPath(), exePath, installDir, "WindAI");
                CreateShortcut(Path.Combine(folder, "Uninstall WindAI.lnk"), uninstallExePath, installDir, "Uninstall WindAI");
            }

            string desktopShortcut = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory),
                "WindAI.lnk"
            );
            if (createDesktopShortcut)
            {
                CreateShortcut(desktopShortcut, exePath, installDir, "WindAI");
            }

            using (RegistryKey runKey = Registry.CurrentUser.CreateSubKey(RunRegPath))
            {
                if (runKey != null)
                {
                    if (launchAtStartup)
                    {
                        runKey.SetValue("WindAI", "\"" + exePath + "\" " + StartupArgument, RegistryValueKind.String);
                    }
                    else
                    {
                        runKey.DeleteValue("WindAI", false);
                    }
                }
            }

            using (RegistryKey uninstallKey = Registry.CurrentUser.CreateSubKey(UninstallRegPath))
            {
                if (uninstallKey != null)
                {
                    uninstallKey.SetValue("DisplayName", AppName, RegistryValueKind.String);
                    uninstallKey.SetValue("DisplayVersion", _appVersion, RegistryValueKind.String);
                    uninstallKey.SetValue("Publisher", Publisher, RegistryValueKind.String);
                    uninstallKey.SetValue("InstallLocation", installDir, RegistryValueKind.String);
                    uninstallKey.SetValue("DisplayIcon", exePath, RegistryValueKind.String);
                    uninstallKey.SetValue("UninstallString", "\"" + uninstallExePath + "\" --uninstall", RegistryValueKind.String);
                    uninstallKey.SetValue("EstimatedSize", estimatedSizeKb, RegistryValueKind.DWord);
                    uninstallKey.SetValue("NoModify", 1, RegistryValueKind.DWord);
                    uninstallKey.SetValue("NoRepair", 1, RegistryValueKind.DWord);
                }
            }
        }

        private static void CreateShortcut(string shortcutPath, string targetPath, string workingDir, string description)
        {
            Type shellType = Type.GetTypeFromProgID("WScript.Shell");
            if (shellType == null)
            {
                throw new InvalidOperationException("Windows Script Host is unavailable for creating shortcuts.");
            }

            object shell = Activator.CreateInstance(shellType);
            object shortcut = null;
            try
            {
                shortcut = shellType.InvokeMember(
                    "CreateShortcut",
                    BindingFlags.InvokeMethod,
                    null,
                    shell,
                    new object[] { shortcutPath }
                );
                Type shortcutType = shortcut.GetType();
                shortcutType.InvokeMember("TargetPath", BindingFlags.SetProperty, null, shortcut, new object[] { targetPath });
                shortcutType.InvokeMember("WorkingDirectory", BindingFlags.SetProperty, null, shortcut, new object[] { workingDir });
                shortcutType.InvokeMember("Description", BindingFlags.SetProperty, null, shortcut, new object[] { description });
                shortcutType.InvokeMember("IconLocation", BindingFlags.SetProperty, null, shortcut, new object[] { targetPath + ",0" });
                shortcutType.InvokeMember("Save", BindingFlags.InvokeMethod, null, shortcut, null);
            }
            finally
            {
                if (shortcut != null && Marshal.IsComObject(shortcut))
                {
                    Marshal.ReleaseComObject(shortcut);
                }
                if (shell != null && Marshal.IsComObject(shell))
                {
                    Marshal.ReleaseComObject(shell);
                }
            }
        }

        private void SendProgress(string stage, int percent, string caption, string detail)
        {
            Dictionary<string, object> payload = new Dictionary<string, object>();
            payload["stage"] = stage;
            payload["percent"] = percent;
            payload["caption"] = caption;
            payload["detail"] = detail ?? string.Empty;

            Dictionary<string, object> envelope = new Dictionary<string, object>();
            envelope["type"] = "progress";
            envelope["payload"] = payload;
            PostJson(envelope);
        }

        private void SendResponse(string reqId, bool ok, object data, string error)
        {
            if (string.IsNullOrEmpty(reqId))
            {
                return;
            }
            Dictionary<string, object> envelope = new Dictionary<string, object>();
            envelope["type"] = "response";
            envelope["reqId"] = reqId;
            envelope["ok"] = ok;
            envelope["data"] = data;
            if (!string.IsNullOrEmpty(error))
            {
                envelope["error"] = error;
            }
            PostJson(envelope);
        }

        private void PostJson(object payload)
        {
            if (_isClosed)
            {
                return;
            }

            string json;
            try
            {
                json = _json.Serialize(payload);
            }
            catch
            {
                return;
            }

            Dispatcher.BeginInvoke(new Action(delegate
            {
                if (_isClosed)
                {
                    return;
                }
                lock (_webViewLock)
                {
                    if (_webView != null && _webView.CoreWebView2 != null)
                    {
                        try
                        {
                            _webView.CoreWebView2.PostWebMessageAsJson(json);
                        }
                        catch
                        {
                        }
                    }
                }
            }));
        }

        private static string GetString(Dictionary<string, object> dict, string key)
        {
            if (dict == null)
            {
                return string.Empty;
            }
            object val;
            if (dict.TryGetValue(key, out val) && val != null)
            {
                return val.ToString();
            }
            return string.Empty;
        }

        private static bool GetBool(Dictionary<string, object> dict, string key, bool fallback)
        {
            if (dict == null)
            {
                return fallback;
            }
            object val;
            if (!dict.TryGetValue(key, out val) || val == null)
            {
                return fallback;
            }
            if (val is bool)
            {
                return (bool)val;
            }
            bool parsed;
            if (bool.TryParse(val.ToString(), out parsed))
            {
                return parsed;
            }
            return fallback;
        }
    }
}
