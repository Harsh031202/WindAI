$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

Add-Type -ReferencedAssemblies UIAutomationClient, UIAutomationTypes -TypeDefinition @"
using System;
using System.Collections.Generic;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Automation;

public static class WindAiToastWatcher
{
    private static readonly object EmitLock = new object();
    private static readonly Dictionary<string, long> RecentKeys = new Dictionary<string, long>(StringComparer.OrdinalIgnoreCase);
    private static readonly HashSet<string> NoiseTexts = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
    {
        "Dismiss",
        "Close",
        "Settings",
        "More options",
        "Go to notification settings",
        "Turn off notifications",
        "Send",
        "Reply",
        "Now",
        "Just now"
    };

    private static string JsonEscape(string s)
    {
        if (string.IsNullOrEmpty(s)) return "";
        var sb = new StringBuilder(s.Length + 8);
        foreach (char c in s)
        {
            switch (c)
            {
                case '\\': sb.Append("\\\\"); break;
                case '"': sb.Append("\\\""); break;
                case '\n': sb.Append("\\n"); break;
                case '\r': sb.Append("\\r"); break;
                case '\t': sb.Append("\\t"); break;
                default:
                    if (c < 0x20) sb.Append("\\u").Append(((int)c).ToString("x4"));
                    else sb.Append(c);
                    break;
            }
        }
        return sb.ToString();
    }

    private static bool IsToastContainer(AutomationElement el)
    {
        if (el == null) return false;
        try
        {
            string cls = el.Current.ClassName ?? "";
            string name = el.Current.Name ?? "";
            string aid = el.Current.AutomationId ?? "";

            if (aid.Equals("NormalToastView", StringComparison.OrdinalIgnoreCase)) return true;

            if (cls.Equals("Windows.UI.Core.CoreWindow", StringComparison.OrdinalIgnoreCase))
            {
                if (name.IndexOf("notification", StringComparison.OrdinalIgnoreCase) >= 0 ||
                    name.IndexOf("toast", StringComparison.OrdinalIgnoreCase) >= 0)
                {
                    return true;
                }
            }

            // Secondary structural check for toast view subtree
            var toastCond = new PropertyCondition(AutomationElement.AutomationIdProperty, "NormalToastView");
            if (el.FindFirst(TreeScope.Descendants, toastCond) != null)
            {
                return true;
            }
        }
        catch {}
        return false;
    }

    private static void TryExtractAndEmit(AutomationElement el)
    {
        try
        {
            // Give XAML toast visual tree a brief moment to hydrate text nodes
            Thread.Sleep(90);
            if (!IsToastContainer(el)) return;

            var textCond = new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Text);
            var nodes = el.FindAll(TreeScope.Descendants, textCond);
            if (nodes == null || nodes.Count == 0) return;

            var items = new List<string>();
            for (int i = 0; i < nodes.Count; i++)
            {
                try
                {
                    string val = (nodes[i].Current.Name ?? "").Trim();
                    if (string.IsNullOrEmpty(val)) continue;
                    if (NoiseTexts.Contains(val)) continue;
                    // Skip lone timestamps like "12:04 PM"
                    if (Regex.IsMatch(val, @"^\d{1,2}:\d{2}(\s*[APap][Mm])?$")) continue;
                    if (items.Count == 0 || !string.Equals(items[items.Count - 1], val, StringComparison.OrdinalIgnoreCase))
                    {
                        items.Add(val);
                    }
                }
                catch {}
            }

            if (items.Count == 0) return;

            string appName = "Windows";
            string title = items[0];
            string body = "";

            if (items.Count >= 3)
            {
                appName = items[0];
                title = items[1];
                body = string.Join(" · ", items.GetRange(2, Math.Min(2, items.Count - 2)));
            }
            else if (items.Count == 2)
            {
                appName = items[0];
                title = items[1];
            }

            long nowMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            string dedupKey = (appName + "|" + title).Trim().ToLowerInvariant();

            lock (EmitLock)
            {
                long prevMs;
                if (RecentKeys.TryGetValue(dedupKey, out prevMs) && (nowMs - prevMs) < 5000)
                {
                    return;
                }
                RecentKeys[dedupKey] = nowMs;

                if (RecentKeys.Count > 64)
                {
                    var stale = new List<string>();
                    foreach (var kv in RecentKeys)
                    {
                        if (nowMs - kv.Value > 15000) stale.Add(kv.Key);
                    }
                    foreach (var k in stale) RecentKeys.Remove(k);
                }

                string json = "{\"type\":\"toast\",\"appName\":\"" + JsonEscape(appName) +
                              "\",\"title\":\"" + JsonEscape(title) +
                              "\",\"body\":\"" + JsonEscape(body) +
                              "\",\"timestamp\":" + nowMs + "}";
                Console.Out.WriteLine(json);
                Console.Out.Flush();
            }
        }
        catch {}
    }

    public static void Start()
    {
        AutomationEventHandler handler = (sender, args) =>
        {
            var el = sender as AutomationElement;
            if (el == null) return;
            ThreadPool.QueueUserWorkItem(_ => TryExtractAndEmit(el));
        };

        try
        {
            Automation.AddAutomationEventHandler(
                WindowPattern.WindowOpenedEvent,
                AutomationElement.RootElement,
                TreeScope.Subtree,
                handler
            );
        }
        catch
        {
            try
            {
                Automation.AddAutomationEventHandler(
                    WindowPattern.WindowOpenedEvent,
                    AutomationElement.RootElement,
                    TreeScope.Children,
                    handler
                );
            }
            catch {}
        }

        // Wait cleanly until parent Electron closes stdin
        try
        {
            while (Console.In.ReadLine() != null) {}
        }
        catch {}
        finally
        {
            try { Automation.RemoveAllEventHandlers(); } catch {}
        }
    }
}
"@

[WindAiToastWatcher]::Start()
