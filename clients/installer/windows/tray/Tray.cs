// Auriga DSH tray app. It owns the launcher (node cli.mjs launch --stdin-control):
// opening the local DSH or the platform sign-in page, status, update check and
// install, settings, logs, about and a clean exit. Single instance per install root.
// The same exe, copied to a temporary folder, is the interactive uninstaller.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Globalization;
using System.IO;
using System.Net;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Auriga.Windows;
using Microsoft.Win32;

static class Desktop
{
    public const string Brand = "Auriga DSH";
    public static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = 8388608 };
    static volatile bool useEnglish = DefaultUseEnglish();

    public static bool UseEnglish { get { return useEnglish; } }

    public static string T(string zh, string en) { return useEnglish ? en : zh; }

    public static string NormalizeLocaleTag(string value)
    {
        if (string.IsNullOrEmpty(value)) return null;
        string trimmed = value.Trim().Replace('_', '-');
        if (trimmed.Equals("zh", StringComparison.OrdinalIgnoreCase) ||
            trimmed.StartsWith("zh-", StringComparison.OrdinalIgnoreCase)) return "zh";
        if (trimmed.Equals("en", StringComparison.OrdinalIgnoreCase) ||
            trimmed.StartsWith("en-", StringComparison.OrdinalIgnoreCase)) return "en";
        return null;
    }

    public static bool DefaultUseEnglish()
    {
        try
        {
            string fromEnv = NormalizeLocaleTag(Environment.GetEnvironmentVariable("AURIGA_LOCALE"));
            if (fromEnv != null) return fromEnv == "en";
            return !CultureInfo.CurrentUICulture.TwoLetterISOLanguageName.Equals("zh", StringComparison.OrdinalIgnoreCase);
        }
        catch (Exception) { return false; }
    }

    public static string ExtractLocaleFromPatch(string source)
    {
        if (string.IsNullOrEmpty(source)) return null;
        string trimmed = source.TrimStart();
        if (trimmed.StartsWith("[", StringComparison.Ordinal))
        {
            try
            {
                var list = Json.Deserialize<object[]>(trimmed);
                if (list != null)
                {
                    string jsonFound = null;
                    foreach (object item in list)
                    {
                        var map = item as Dictionary<string, object>;
                        object idObj, cfgObj;
                        if (map != null && map.TryGetValue("id", out idObj) && Convert.ToString(idObj) == "locale"
                            && map.TryGetValue("config", out cfgObj))
                        {
                            var cfg = cfgObj as Dictionary<string, object>;
                            object prefObj;
                            if (cfg != null && cfg.TryGetValue("preference", out prefObj))
                            {
                                string norm = NormalizeLocaleTag(Convert.ToString(prefObj));
                                if (norm != null) jsonFound = norm;
                            }
                        }
                    }
                    if (jsonFound != null) return jsonFound;
                }
            }
            catch (Exception) { }
        }
        string found = null;
        string itemId = null;
        string itemPref = null;
        bool inItem = false;
        bool inConfig = false;
        int configIndent = 0;
        Action commit = () =>
        {
            if (inItem && itemId == "locale" && itemPref != null) found = itemPref;
            itemId = null;
            itemPref = null;
            inConfig = false;
        };
        foreach (string rawLine in source.Split(new[] { "\r\n", "\n" }, StringSplitOptions.None))
        {
            string line = Regex.Replace(rawLine, "\\s+#.*$", "");
            string t = line.Trim();
            if (string.IsNullOrEmpty(t) || t == "---" || t == "...")
            {
                if (t == "...") commit();
                continue;
            }
            var itemMatch = Regex.Match(line, "^-\\s+(.*)$");
            if (itemMatch.Success)
            {
                commit();
                inItem = true;
                string rest = itemMatch.Groups[1].Value.Trim();
                var idM = Regex.Match(rest, "^id\\s*:\\s*['\"]?([^'\"]+)['\"]?\\s*$");
                if (idM.Success) itemId = idM.Groups[1].Value.Trim();
                else if (Regex.IsMatch(rest, "^config\\s*:\\s*\\{"))
                {
                    var inlineM = Regex.Match(rest, "preference\\s*:\\s*['\"]?([A-Za-z0-9_-]+)['\"]?");
                    if (inlineM.Success) itemPref = NormalizeLocaleTag(inlineM.Groups[1].Value);
                }
                else if (Regex.IsMatch(rest, "^config\\s*:\\s*$"))
                {
                    inConfig = true;
                    configIndent = 2;
                }
                continue;
            }
            if (!inItem) continue;
            int lineIndent = line.Length - line.TrimStart().Length;
            if (lineIndent == 0) { commit(); inItem = false; continue; }
            if (inConfig && lineIndent <= configIndent) inConfig = false;
            if (inConfig)
            {
                var prefMatch = Regex.Match(t, "^preference\\s*:\\s*['\"]?([A-Za-z0-9_-]+)['\"]?\\s*$");
                if (prefMatch.Success)
                {
                    string norm = NormalizeLocaleTag(prefMatch.Groups[1].Value);
                    if (norm != null) itemPref = norm;
                }
                continue;
            }
            var subId = Regex.Match(t, "^id\\s*:\\s*['\"]?([^'\"]+)['\"]?\\s*$");
            if (subId.Success) { itemId = subId.Groups[1].Value.Trim(); continue; }
            var inlineCfg = Regex.Match(t, "^config\\s*:\\s*\\{.*preference\\s*:\\s*['\"]?([A-Za-z0-9_-]+)['\"]?");
            if (inlineCfg.Success)
            {
                string norm = NormalizeLocaleTag(inlineCfg.Groups[1].Value);
                if (norm != null) itemPref = norm;
                continue;
            }
            if (Regex.IsMatch(t, "^config\\s*:\\s*$"))
            {
                inConfig = true;
                configIndent = lineIndent;
            }
        }
        commit();
        return found;
    }

    public static void RefreshLocale(string root)
    {
        try
        {
            string dataHome = null;
            if (!string.IsNullOrEmpty(root))
            {
                var state = ReadJson(Path.Combine(root, "install.json"));
                dataHome = Str(state, "dataHome");
            }
            if (!string.IsNullOrEmpty(dataHome))
            {
                string patchFile = Path.Combine(dataHome, "cordis.patch.yml");
                if (File.Exists(patchFile))
                {
                    string pref = ExtractLocaleFromPatch(File.ReadAllText(patchFile, Encoding.UTF8));
                    if (pref != null) { useEnglish = pref == "en"; return; }
                }
            }
        }
        catch (Exception) { }
        useEnglish = DefaultUseEnglish();
    }

    // The compiled tray test compares this with LAUNCH_FAILURE_CODES in launch-log.mjs.
    static readonly HashSet<string> LaunchFailureCodes = new HashSet<string>(StringComparer.Ordinal) {
        "desktop.in_use", "EEXIST", "EACCES", "EPERM", "desktop.lock_access_denied",
        "desktop.data_home_access_denied", "desktop.data_home_not_writable", "desktop.python_runtime_modified",
        "EBUSY", "ENOENT", "ENOTDIR", "ELOOP", "ENOSPC", "EROFS", "EADDRINUSE", "EADDRNOTAVAIL",
        "EAI_AGAIN", "ENETUNREACH", "EHOSTUNREACH", "ENOTFOUND", "ECONNREFUSED", "ECONNRESET",
        "EPIPE", "ETIMEDOUT", "ERR_MODULE_NOT_FOUND", "desktop.pending_incomplete", "desktop.release_invalid",
        "desktop.archive_invalid", "desktop.package_invalid", "desktop.extract_failed", "desktop.release_withdrawn",
        "desktop.release_replaced", "desktop.update_unconfigured", "desktop.smoke_failed",
        "desktop.https_migration_failed", "desktop.https_identity_mismatch",
        "desktop.strict_proxy_invalid", "desktop.strict_proxy_unavailable", "desktop.strict_proxy_port", "desktop.strict_proxy_restart",
        "instance_running", "lock_busy", "permission_denied", "python_runtime_modified", "file_busy", "file_missing",
        "invalid_path", "unsafe_path", "disk_full", "read_only_filesystem", "port_in_use", "address_unavailable",
        "network_unavailable", "connection_refused", "connection_reset", "connection_closed", "timeout",
        "component_missing", "update_incomplete", "update_invalid", "update_extract_failed", "update_withdrawn",
        "update_replaced", "update_not_configured", "update_smoke_failed", "lock_invalid", "local_volume_required",
        "ntfs_required", "guardian_state_invalid", "guardian_isolation_failed", "guardian_writers_alive",
        "guardian_process_probe_failed", "guardian_lock_owner_unknown", "guardian_lock_incomplete", "guardian_lock_changed",
        "dsh_spawn_failed", "volume_check_failed", "release_invalid", "update_failed", "guardian_prepare_failed",
        "broker_start_failed", "vault_acl_failed", "dsh_supervision_failed", "unexpected_failure", "lock_access_denied",
        "dsh_start_timeout", "dsh_stop_timeout", "dsh_nonzero_exit", "dsh_signaled",
        "https_migration_failed", "https_identity_mismatch",
        "strict_proxy_invalid", "strict_proxy_unavailable", "strict_proxy_port", "strict_proxy_restart",
    };

    public static string ProxyFailureHint(string code)
    {
        switch (code) {
            case "desktop.strict_proxy_invalid": case "strict_proxy_invalid":
                return T(
                    "代理设置缺失或已更改，已阻止启动。请检查代理配置并完全退出后重新打开。",
                    "Proxy settings are missing or changed; startup blocked. Check proxy configuration, exit completely, and reopen.");
            case "desktop.strict_proxy_unavailable": case "strict_proxy_unavailable":
                return T(
                    "系统网络隔离不可用，已阻止启动。请检查 Windows 网络隔离组件和权限。",
                    "System network isolation is unavailable; startup blocked. Check Windows network isolation components and permissions.");
            case "desktop.strict_proxy_port": case "strict_proxy_port":
                return T(
                    "本机端口配置无效，已阻止启动。请检查桌面服务端口。",
                    "Local port configuration is invalid; startup blocked. Check desktop service ports.");
            case "desktop.strict_proxy_restart": case "strict_proxy_restart":
                return T(
                    "代理设置已更改。请完全退出后重新打开客户端。",
                    "Proxy settings changed. Exit completely and reopen the client.");
            default: return null;
        }
    }

    public static string LaunchFailureCode(string line)
    {
        const string prefix = Brand + " 启动失败。";
        if (line.StartsWith(prefix, StringComparison.Ordinal)) line = line.Substring(prefix.Length);
        if (line.Length > 2 && line[0] == '[' && line[line.Length - 1] == ']')
        {
            string code = line.Substring(1, line.Length - 2);
            return LaunchFailureCodes.Contains(code) ? code : null;
        }
        // The two existing user prompts also support older installed launchers.
        if (line == "Auriga 已在运行，请先退出。" || line == Brand + " 已在运行，请先退出。" ||
            line == Brand + " 已在运行或正在更改，请先退出或稍后重试。") return "desktop.in_use";
        if (line.StartsWith("desktop.python_runtime_modified：Python运行时校验失败（", StringComparison.Ordinal) &&
            line.EndsWith("）。请退出客户端，重新运行同版本安装包修复受管运行时。", StringComparison.Ordinal))
            return "desktop.python_runtime_modified";
        return null;
    }

    /// Names shared with the setup wizard: Local\AurigaDesktop-<16 hex of SHA-256(lower root)>.
    public static string Key(string root)
    {
        string normal = Path.GetFullPath(root).TrimEnd('\\').ToLowerInvariant();
        using (var sha = SHA256.Create())
        {
            byte[] hash = sha.ComputeHash(Encoding.UTF8.GetBytes(normal));
            return "Local\\AurigaDesktop-" + BitConverter.ToString(hash, 0, 8).Replace("-", "");
        }
    }

    public static Dictionary<string, object> ReadJson(string file)
    {
        if (!File.Exists(file)) return null;
        try { return Json.Deserialize<Dictionary<string, object>>(File.ReadAllText(file, Encoding.UTF8)); }
        catch (Exception) { return null; }
    }

    public static string Str(Dictionary<string, object> map, string key)
    {
        object value;
        return map != null && map.TryGetValue(key, out value) && value != null ? Convert.ToString(value) : null;
    }

    public static Dictionary<string, object> Obj(Dictionary<string, object> map, string key)
    {
        object value;
        return map != null && map.TryGetValue(key, out value) ? value as Dictionary<string, object> : null;
    }

    public static bool Flag(Dictionary<string, object> map, string key)
    {
        object value;
        return map != null && map.TryGetValue(key, out value) && value is bool && (bool)value;
    }

    public static string PythonFailureReason(string error)
    {
        var match = Regex.Match(error ?? "", @"\[(python_user\.(?:abi_mismatch|bootstrap_digest_mismatch|environment_failed|timeout|access_denied|file_missing|busy|invalid_state|path_alias|path_link|invalid_argument|unavailable))\]");
        return match.Success ? match.Groups[1].Value : "python_user.reset_failed";
    }

    public static string Current(string root)
    {
        return File.ReadAllText(Path.Combine(root, "current.txt")).Trim();
    }

    public static string VersionDir(string root) { return Path.Combine(root, "versions", Current(root)); }
    public static string Node(string root) { return Path.Combine(VersionDir(root), "upstream", "node", "node.exe"); }
    public static string Cli(string root) { return Path.Combine(VersionDir(root), "auriga", "runtime", "cli.mjs"); }

    static readonly Regex SafeVersionId = new Regex("^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$");

    /// Fast local read matching `cli.mjs status` without spawning a Node.js subprocess.
    public static Dictionary<string, object> ReadDesktopInfo(string root)
    {
        var state = ReadJson(Path.Combine(root, "install.json"));
        string current = Str(state, "current");
        string dataHome = Str(state, "dataHome");
        if (string.IsNullOrEmpty(current) || !SafeVersionId.IsMatch(current) || string.IsNullOrEmpty(dataHome)) return null;
        string verDir = Path.Combine(root, "versions", current);
        var manifest = ReadJson(Path.Combine(verDir, "manifest.json"));
        if (manifest == null) return null;
        var binding = ReadJson(Path.Combine(root, "desktop-origin.json"));
        var update = ReadJson(Path.Combine(root, "desktop-update.json")) ?? new Dictionary<string, object>();
        var upstream = Obj(manifest, "upstream");
        var plugin = Obj(manifest, "plugin");
        var pnpm = Obj(manifest, "pnpm");
        var available = Obj(update, "available");
        var applyRetry = Obj(update, "applyRetry");
        string origin = Str(binding, "origin");
        bool updatesConfigured = !string.IsNullOrEmpty(origin) &&
            File.Exists(Path.Combine(verDir, "auriga", "runtime", "release-public-key.txt"));
        object rawEnabled;
        bool updateEnabled = !update.TryGetValue("enabled", out rawEnabled) || !(rawEnabled is bool) || (bool)rawEnabled;
        object rawAutoDownload;
        bool autoDownload = !update.TryGetValue("autoDownload", out rawAutoDownload) || !(rawAutoDownload is bool) || (bool)rawAutoDownload;
        var pendingRelease = ReadJson(Path.Combine(root, "desktop-pending", "release.json"));
        var updateSummary = new Dictionary<string, object>
        {
            { "enabled", updateEnabled },
            { "autoDownload", autoDownload },
            { "channel", Str(update, "channel") ?? "stable" },
            { "phase", Str(update, "phase") ?? "idle" },
            { "available", Str(available, "version") },
            { "required", Obj(update, "requiredRelease") != null },
            { "error", Str(update, "error") },
            { "stage", Str(update, "stage") },
            { "failure", Obj(update, "failure") },
            { "manualRetryRequired", Flag(applyRetry, "manualRequired") },
            { "restartRequired", Directory.Exists(Path.Combine(root, "desktop-pending")) },
            { "pendingVersion", Str(pendingRelease, "version") },
            { "prepared", File.Exists(Path.Combine(root, "desktop-pending", "prepared.json")) },
        };
        return new Dictionary<string, object>
        {
            { "product", Str(manifest, "product") },
            { "version", Str(manifest, "bundleVersion") },
            { "packageId", Str(manifest, "id") },
            { "previous", Str(state, "previous") },
            { "components", new Dictionary<string, object>
                {
                    { "dsh", Str(upstream, "version") },
                    { "node", Str(upstream, "nodeVersion") },
                    { "plugin", Str(plugin, "version") },
                    { "pnpm", Str(pnpm, "version") },
                }
            },
            { "dataHome", dataHome },
            { "logs", Path.Combine(dataHome, "auriga", "logs") },
            { "platformOrigin", origin },
            { "accessMode", Str(binding, "accessMode") ?? (binding != null ? "domain" : null) },
            { "updatesConfigured", updatesConfigured },
            { "update", updateSummary },
        };
    }

    public static string Quote(string value) { return "\"" + value.Replace("\"", "\\\"") + "\""; }

    public static void AppendBoundedError(StringBuilder buf, string line, int maxChars = 4096)
    {
        if (buf == null || line == null || maxChars <= 0 || buf.Length >= maxChars) return;
        if (buf.Length > 0)
        {
            if (buf.Length + Environment.NewLine.Length >= maxChars) return;
            buf.AppendLine();
        }
        int remain = maxChars - buf.Length;
        if (remain <= 0) return;
        buf.Append(line.Length > remain ? line.Substring(0, remain) : line);
    }

    static readonly object NodeCaCacheLock = new object();
    static readonly Dictionary<string, bool> NodeCaSupportCache = new Dictionary<string, bool>(StringComparer.OrdinalIgnoreCase);

    public static bool NodeSupportsSystemCa(string nodePath)
    {
        if (string.IsNullOrEmpty(nodePath)) return false;
        lock (NodeCaCacheLock)
        {
            bool cached;
            if (NodeCaSupportCache.TryGetValue(nodePath, out cached)) return cached;
        }
        bool supported = false;
        try
        {
            if (File.Exists(nodePath))
            {
                var ver = FileVersionInfo.GetVersionInfo(nodePath);
                supported = ver.FileMajorPart >= 24;
            }
        }
        catch (Exception) { supported = false; }
        lock (NodeCaCacheLock) NodeCaSupportCache[nodePath] = supported;
        return supported;
    }

    public static ProcessStartInfo NodeStart(string root, string arguments)
    {
        string nodePath = Node(root);
        string caFlag = NodeSupportsSystemCa(nodePath) ? "--use-system-ca " : "";
        return new ProcessStartInfo(nodePath, caFlag + Quote(Cli(root)) + " " + arguments)
        {
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            StandardOutputEncoding = Encoding.UTF8,
            StandardErrorEncoding = Encoding.UTF8,
            WorkingDirectory = root,
        };
    }

    /// One-shot cli command; returns the last JSON line of stdout (or null).
    public static Dictionary<string, object> RunJson(string root, string arguments, out string error, Func<ProcessStartInfo, Process> start = null)
    {
        error = null;
        Dictionary<string, object> last = null;
        var errors = new StringBuilder();
        using (var p = (start ?? Process.Start)(NodeStart(root, arguments)))
        {
            p.ErrorDataReceived += delegate (object s, DataReceivedEventArgs e) { if (e.Data != null) lock (errors) errors.AppendLine(e.Data); };
            p.BeginErrorReadLine();
            for (string line; (line = p.StandardOutput.ReadLine()) != null;)
            {
                if (!line.StartsWith("{")) continue;
                try
                {
                    var value = Json.Deserialize<Dictionary<string, object>>(line);
                    last = value;
                }
                catch (Exception) { }
            }
            p.WaitForExit();
            if (p.ExitCode != 0) lock (errors) error = errors.ToString().Trim();
        }
        return error == null ? last : null;
    }

    public static void Open(string target)
    {
        // Tests record the hand-off instead of launching the user's real browser.
        var log = Environment.GetEnvironmentVariable("AURIGA_TEST_OPEN_LOG");
        if (!string.IsNullOrEmpty(log))
        {
            try { File.AppendAllText(log, target + Environment.NewLine); } catch (Exception) { }
            return;
        }
        try { Process.Start(new ProcessStartInfo(target) { UseShellExecute = true }); }
        catch (Exception) { }
    }

    const uint Th32csSnapProcess = 0x00000002;
    static readonly IntPtr InvalidHandleValue = new IntPtr(-1);

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct ProcessEntry32
    {
        public uint dwSize;
        public uint cntUsage;
        public uint th32ProcessID;
        public IntPtr th32DefaultHeapID;
        public uint th32ModuleID;
        public uint cntThreads;
        public uint th32ParentProcessID;
        public int pcPriClassBase;
        public uint dwFlags;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)]
        public string szExeFile;
    }

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern IntPtr CreateToolhelp32Snapshot(uint dwFlags, uint th32ProcessID);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    static extern bool Process32FirstW(IntPtr hSnapshot, ref ProcessEntry32 lppe);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    static extern bool Process32NextW(IntPtr hSnapshot, ref ProcessEntry32 lppe);

    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    static extern bool CloseHandle(IntPtr hObject);

    static Dictionary<int, List<int>> SnapshotProcessChildren()
    {
        var children = new Dictionary<int, List<int>>();
        IntPtr snapshot = CreateToolhelp32Snapshot(Th32csSnapProcess, 0);
        if (snapshot == IntPtr.Zero || snapshot == InvalidHandleValue) return children;
        try
        {
            var entry = new ProcessEntry32 { dwSize = (uint)Marshal.SizeOf(typeof(ProcessEntry32)) };
            if (!Process32FirstW(snapshot, ref entry)) return children;
            do
            {
                int parent = unchecked((int)entry.th32ParentProcessID);
                int child = unchecked((int)entry.th32ProcessID);
                if (child <= 0 || child == parent) continue;
                List<int> list;
                if (!children.TryGetValue(parent, out list))
                {
                    list = new List<int>();
                    children[parent] = list;
                }
                list.Add(child);
            }
            while (Process32NextW(snapshot, ref entry));
        }
        finally
        {
            CloseHandle(snapshot);
        }
        return children;
    }

    static DateTime? TryProcessStartTimeUtc(Process proc)
    {
        try { return proc.StartTime.ToUniversalTime(); }
        catch (Exception) { return null; }
    }

    static void KillSingleProcess(int pid, DateTime? notOlderThanUtc)
    {
        try
        {
            using (var proc = Process.GetProcessById(pid))
            {
                if (proc.HasExited) return;
                if (notOlderThanUtc.HasValue)
                {
                    var started = TryProcessStartTimeUtc(proc);
                    // Skip recycled PIDs that started before the parent process existed.
                    if (started.HasValue && started.Value < notOlderThanUtc.Value.AddSeconds(-2)) return;
                }
                proc.Kill();
                proc.WaitForExit(5000);
            }
        }
        catch (Exception) { }
    }

    public static void KillTree(int pid)
    {
        if (pid <= 0) return;
        DateTime? rootStartUtc = null;
        try
        {
            using (var rootProc = Process.GetProcessById(pid))
                rootStartUtc = TryProcessStartTimeUtc(rootProc);
        }
        catch (Exception) { }

        var children = SnapshotProcessChildren();
        var order = new List<int>();
        var visited = new HashSet<int>();
        var stack = new Stack<int>();
        stack.Push(pid);
        while (stack.Count > 0)
        {
            int current = stack.Pop();
            if (!visited.Add(current)) continue;
            order.Add(current);
            List<int> kids;
            if (children.TryGetValue(current, out kids))
            {
                for (int i = 0; i < kids.Count; i++)
                    if (!visited.Contains(kids[i])) stack.Push(kids[i]);
            }
        }
        // Terminate descendants first, then the root process.
        for (int i = order.Count - 1; i >= 0; i--)
        {
            int target = order[i];
            KillSingleProcess(target, target == pid ? null : rootStartUtc);
        }
    }

    public static string RegistryName(string root)
    {
        string name = Str(ReadJson(Path.Combine(root, "shell.json")), "registryKey");
        return string.IsNullOrEmpty(name) || !Regex.IsMatch(name, "^[A-Za-z0-9._-]{1,64}$") ? "AurigaDesktop" : name;
    }

    public static bool SamePath(string left, string right)
    {
        if (string.IsNullOrEmpty(left) || string.IsNullOrEmpty(right) ||
            !Path.IsPathRooted(left) || !Path.IsPathRooted(right)) return false;
        try { return string.Equals(Path.GetFullPath(left).TrimEnd('\\'), Path.GetFullPath(right).TrimEnd('\\'), StringComparison.OrdinalIgnoreCase); }
        catch (Exception) { return false; }
    }

    // Sysnative is visible only to WOW64 callers. Never persist it in a Run value or shortcut.
    public static string NativeSystemDirectory(bool forCurrentProcess)
    {
        return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Windows),
            forCurrentProcess && Environment.Is64BitOperatingSystem && !Environment.Is64BitProcess ? "Sysnative" : "System32");
    }

    public static string TrayExecutable(string root)
    {
        try
        {
            string ver = Current(root);
            if (!string.IsNullOrEmpty(ver) && SafeVersionId.IsMatch(ver))
                return Path.Combine(Path.GetFullPath(root).TrimEnd('\\'), "versions", ver, "auriga", "tray", "AurigaDesktop.exe");
        }
        catch (Exception) { }
        return Assembly.GetExecutingAssembly().Location;
    }

    public static string StartupCommand(string root)
    {
        return Quote(TrayExecutable(root)) + " /autostart";
    }

    public static bool OwnsStartup(string root, string command)
    {
        if (string.IsNullOrEmpty(command) || string.IsNullOrEmpty(root)) return false;
        string canonical = Path.GetFullPath(root).TrimEnd('\\');
        string legacyScript = Regex.Escape(Path.Combine(canonical, "bin", "auriga-autostart.ps1"));
        if (Regex.IsMatch(command.Trim(), "^\"[^\"]*powershell\\.exe\"\\s+.*\"" + legacyScript + "\"$", RegexOptions.IgnoreCase))
            return true;
        var match = Regex.Match(command, @"^""([^""]+)"" /autostart$", RegexOptions.IgnoreCase);
        string versions = Regex.Escape(Path.Combine(canonical, "versions"));
        return match.Success && Regex.IsMatch(match.Groups[1].Value,
            "^" + versions + @"\\[A-Za-z0-9._-]+\\auriga\\tray\\AurigaDesktop\.exe$", RegexOptions.IgnoreCase);
    }

    public static void ShellChange(Action action)
    {
        string sid = WindowsIdentity.GetCurrent().User.Value;
        using (var mutex = new Mutex(false, "Global\\AurigaDesktop-ShellIntegration-" + sid))
        {
            bool held;
            try { held = mutex.WaitOne(15000); } catch (AbandonedMutexException) { held = true; }
            if (!held) return;
            try { action(); } finally { mutex.ReleaseMutex(); }
        }
    }

    public static string PlatformText(string state, string reason)
    {
        switch (state)
        {
            case "authenticated": return T("平台已连接（已登录）", "Platform connected (signed in)");
            case "authenticating": return T("平台：正在登录…", "Platform: signing in...");
            case "signed_out": return T("平台未登录", "Platform signed out");
            case "reauth_required": return T("平台登录已过期，请重新登录", "Platform sign-in expired, please sign in again");
            case "unreachable": return T("平台暂不可达（网络或平台服务不可用）", "Platform unreachable (network or service unavailable)");
            case null: return T("平台：等待状态…", "Platform: waiting for status...");
        }
        switch (reason)
        {
            case "not_configured": return T("平台未接入：安装时未配置平台地址", "Platform not configured during installation");
            case "origin_rejected": return T("平台未接入：平台地址不受信任（需要 HTTPS 或已确认的内网 IP）", "Platform unavailable: untrusted URL (HTTPS or confirmed LAN IP required)");
            case "helper_missing": return T("平台未接入：缺少认证组件，请重新安装", "Platform unavailable: missing auth component, please reinstall");
            case "acl_failed": return T("平台未接入：无法保护本地凭据目录（权限不足）", "Platform unavailable: cannot protect credential folder (access denied)");
            case "reparse_rejected": return T("平台未接入：数据目录含链接或重解析点", "Platform unavailable: data folder contains links or reparse points");
            case "component_missing": return T("平台未接入：此版本不含平台认证组件", "Platform unavailable: this build lacks the auth component");
            default: return T("平台连接暂不可用（" + (reason ?? "unknown") + "）", "Platform unavailable (" + (reason ?? "unknown") + ")");
        }
    }

    const int SM_CXICON = 11;
    const int SM_CYICON = 12;
    const int SM_CXSMICON = 49;
    const int SM_CYSMICON = 50;
    const uint IMAGE_ICON = 1;
    static readonly IntPtr IDI_APPLICATION = new IntPtr(32512);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern IntPtr GetModuleHandle(string lpModuleName);

    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern IntPtr LoadImage(IntPtr hInst, IntPtr lpszName, uint uType, int cxDesired, int cyDesired, uint fuLoad);

    [DllImport("user32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    static extern bool DestroyIcon(IntPtr hIcon);

    [DllImport("user32.dll")]
    static extern int GetSystemMetrics(int nIndex);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern IntPtr FindWindow(string lpClassName, string lpWindowName);

    [DllImport("user32.dll")]
    static extern uint GetDpiForWindow(IntPtr hwnd);

    [DllImport("user32.dll")]
    static extern int GetSystemMetricsForDpi(int nIndex, uint dpi);

    public static Size GetTrayIconSize()
    {
        int cx = 0, cy = 0;
        try
        {
            IntPtr trayHwnd = FindWindow("Shell_TrayWnd", null);
            if (trayHwnd != IntPtr.Zero)
            {
                uint dpi = GetDpiForWindow(trayHwnd);
                if (dpi >= 96)
                {
                    cx = GetSystemMetricsForDpi(SM_CXSMICON, dpi);
                    cy = GetSystemMetricsForDpi(SM_CYSMICON, dpi);
                }
            }
        }
        catch (EntryPointNotFoundException) { }
        catch (Exception) { }

        if (cx <= 0 || cy <= 0)
        {
            try
            {
                cx = GetSystemMetrics(SM_CXSMICON);
                cy = GetSystemMetrics(SM_CYSMICON);
            }
            catch (Exception) { }
        }
        return new Size(Math.Max(16, cx), Math.Max(16, cy));
    }

    public static Icon LoadEmbeddedIcon(int width, int height)
    {
        try
        {
            IntPtr hMod = GetModuleHandle(null);
            if (hMod != IntPtr.Zero)
            {
                IntPtr hIcon = LoadImage(hMod, IDI_APPLICATION, IMAGE_ICON, width, height, 0);
                if (hIcon != IntPtr.Zero)
                {
                    try
                    {
                        using (Icon tmp = Icon.FromHandle(hIcon))
                            return (Icon)tmp.Clone();
                    }
                    finally { DestroyIcon(hIcon); }
                }
            }
        }
        catch (Exception) { }

        try
        {
            Icon fallback = Icon.ExtractAssociatedIcon(Assembly.GetExecutingAssembly().Location);
            if (fallback != null) return fallback;
        }
        catch (Exception) { }
        return (Icon)SystemIcons.Application.Clone();
    }

    public static Icon TrayIcon(bool darkBackground)
    {
        Size size = GetTrayIconSize();
        if (darkBackground)
        {
            using (var source = Assembly.GetExecutingAssembly().GetManifestResourceStream("Auriga.White.ico"))
                if (source != null)
                    using (var white = new Icon(source, size)) return (Icon)white.Clone();
        }
        return LoadEmbeddedIcon(size.Width, size.Height);
    }

    public static Icon AppIcon()
    {
        int cx = 32, cy = 32;
        try
        {
            cx = Math.Max(16, GetSystemMetrics(SM_CXICON));
            cy = Math.Max(16, GetSystemMetrics(SM_CYICON));
        }
        catch (Exception) { }
        return LoadEmbeddedIcon(cx, cy);
    }
}

sealed class TrayApp : ApplicationContext
{
    readonly string root;
    readonly bool autostart;
    readonly NotifyIcon icon = new NotifyIcon();
    Icon trayIcon;
    bool darkShell;
    bool darkApps;
    EventHandler displaySettingsChanged;
    readonly ContextMenuStrip menu = new ContextMenuStrip();
    readonly Control ui = new Control();
    readonly ToolStripMenuItem openItem, fallbackLoginItem, statusItem, platformItem, checkItem, updateItem, restartItem,
        settingsItem, autostartItem, autoCheckItem, autoDownloadItem, originItem, pythonResetItem, startupDiagnosticsItem, logsItem, aboutItem, exitItem;
    readonly System.Windows.Forms.Timer checkTimer = new System.Windows.Forms.Timer();
    readonly System.Windows.Forms.Timer pendingTimer = new System.Windows.Forms.Timer();
    Process launcher;
    string dshUrl, platformState, platformReason, availableVersion, pendingVersion, notifiedPendingVersion, logFile, updateStageText, updateRestartKey, displayedOrigin;
    readonly object updateLock = new object();
    readonly object logLock = new object();
    Process updateWorker;
    ProgressForm updateForm;
    ProgressForm downloadForm;
    bool checkingUpdate, downloadingUpdate, manualCheckPending, manualDownloadPending;
    int updateRetryFailures;
    string downloadDetail = "正在下载更新包…";
    int downloadPercent = -1;
    long lastUpdateActivityTicks;
    bool dshStopTimedOut;
    volatile bool updateApplying;
    bool openWhenReady, exiting, restarting, busy, restartRequired, updateEnabled = true, versionSyncing, manualRetryRequired;
    string retryFailureCode, retryFailureStage;
    DateTime nextSyncAttemptUtc = DateTime.MinValue;
    Dictionary<string, object> info;

    public TrayApp(string root, bool autostart)
    {
        this.root = root;
        this.autostart = autostart;
        Desktop.RefreshLocale(root);
        downloadDetail = Desktop.T("正在下载更新包…", "Downloading update...");
        ui.CreateControl();
        ApplyTrayIcon();
        displaySettingsChanged = delegate { Post(ApplyTrayIcon); };
        SystemEvents.DisplaySettingsChanged += displaySettingsChanged;
        SystemEvents.UserPreferenceChanged += OnUserPreferenceChanged;
        icon.Text = Desktop.Brand;
        openItem = new ToolStripMenuItem(Desktop.T("打开 Auriga", "Open Auriga"), null, delegate { OpenAuriga(); }) { Font = new Font(menu.Font, FontStyle.Bold) };
        fallbackLoginItem = new ToolStripMenuItem(Desktop.T("浏览器登录（备用）", "Browser sign-in (fallback)"), null, delegate { Send("login-fallback"); });
        statusItem = new ToolStripMenuItem(Desktop.T("正在启动…", "Starting...")) { Enabled = false };
        platformItem = new ToolStripMenuItem(Desktop.PlatformText(null, null)) { Enabled = false };
        checkItem = new ToolStripMenuItem(Desktop.T("检查更新", "Check for updates"), null, delegate { CheckUpdate(true); });
        updateItem = new ToolStripMenuItem(Desktop.T("立即更新", "Update now"), null, delegate { DownloadUpdate(); }) { Visible = false };
        restartItem = new ToolStripMenuItem(Desktop.T("重启以完成更新", "Restart to complete update"), null, delegate { RestartForUpdate(); }) { Visible = false };
        autostartItem = new ToolStripMenuItem(Desktop.T("开机自动启动", "Launch at sign-in"), null, delegate { ToggleAutostart(); });
        autoCheckItem = new ToolStripMenuItem(Desktop.T("自动检查更新", "Automatically check for updates"), null, delegate { ToggleAutoCheck(); });
        autoDownloadItem = new ToolStripMenuItem(Desktop.T("自动下载并预备更新（重启生效）", "Automatically download and prepare updates (apply on restart)"), null, delegate { ToggleAutoDownload(); });
        originItem = new ToolStripMenuItem(Desktop.T("平台地址：未配置", "Platform URL: Not configured"), null, delegate { CopyOrigin(); });
        pythonResetItem = new ToolStripMenuItem(Desktop.T("重置个人 Python 环境", "Reset personal Python environment"), null, delegate { ResetPython(); });
        settingsItem = new ToolStripMenuItem(Desktop.T("设置", "Settings"));
        settingsItem.DropDownOpening += delegate { Desktop.RefreshLocale(root); RefreshPlatformOrigin(); };
        settingsItem.DropDownItems.AddRange(new ToolStripItem[] { autostartItem, autoCheckItem, autoDownloadItem, new ToolStripSeparator(), originItem, pythonResetItem });
        logsItem = new ToolStripMenuItem(Desktop.T("打开日志目录", "Open logs folder"), null, delegate { OpenLogs(); });
        startupDiagnosticsItem = new ToolStripMenuItem(Desktop.T("诊断客户端启动", "Diagnose startup"), null, delegate { DiagnoseStartup(); });
        aboutItem = new ToolStripMenuItem(Desktop.T("关于 " + Desktop.Brand, "About " + Desktop.Brand), null, delegate { About(); });
        exitItem = new ToolStripMenuItem(Desktop.T("退出", "Exit"), null, delegate { ExitApp(); });
        menu.Items.AddRange(new ToolStripItem[] {
            openItem, fallbackLoginItem, statusItem, platformItem, new ToolStripSeparator(),
            checkItem, updateItem, restartItem, new ToolStripSeparator(),
            settingsItem, startupDiagnosticsItem, logsItem, aboutItem, new ToolStripSeparator(), exitItem });
        icon.ContextMenuStrip = menu;
        menu.Opening += delegate { Desktop.RefreshLocale(root); SyncCurrentVersionIfChanged(); UpdateMenu(); };
        icon.MouseDoubleClick += delegate (object s, MouseEventArgs e) { if (e.Button == MouseButtons.Left) OpenAuriga(); };
        icon.BalloonTipClicked += delegate { if (restartRequired && !updateApplying && !restarting && !exiting) RestartForUpdate(); };
        icon.Visible = true;
        checkTimer.Tick += delegate
        {
            if (busy || updateApplying || restarting || exiting) return;
            checkTimer.Interval = 6 * 3600 * 1000;
            CheckUpdate(false);
        };
        // An update downloaded from the DSH settings page also waits for a restart: offer it here.
        pendingTimer.Interval = 30 * 1000;
        pendingTimer.Tick += delegate
        {
            Desktop.RefreshLocale(root);
            SyncCurrentVersionIfChanged();
            var pendingRelease = Desktop.ReadJson(Path.Combine(root, "desktop-pending", "release.json"));
            bool queued = pendingRelease != null;
            string nextPendingVersion = Desktop.Str(pendingRelease, "version");
            if (queued && !restartRequired && !busy && !updateApplying)
            {
                restartRequired = true;
                pendingVersion = nextPendingVersion;
            }
            else if (queued && !busy && !updateApplying)
            {
                // Silently refresh version label when a newer release superseded the previous pending one.
                pendingVersion = nextPendingVersion;
            }
            else if (!queued && restartRequired && !busy && !updateApplying)
            {
                restartRequired = false;
                pendingVersion = null;
            }
            UpdateMenu();
        };
        pendingTimer.Start();
        checkTimer.Interval = 60 * 1000;
        RefreshInfo();
        openWhenReady = !autostart;
        StartLauncher();
        StartShellRefreshThread(info);
        checkTimer.Start();
    }

    void StartShellRefreshThread(Dictionary<string, object> snapshot, bool iconsOnly = false)
    {
        var thread = new Thread(() => RefreshShellIntegration(snapshot, iconsOnly)) { IsBackground = true };
        thread.SetApartmentState(ApartmentState.STA);
        thread.Start();
    }

    public void Post(Action action)
    {
        try { if (!ui.IsDisposed) ui.BeginInvoke(action); } catch (Exception) { }
    }

    void Log(string line)
    {
        if (logFile == null) return;
        lock (logLock)
        {
            try
            {
                line = Regex.Replace(line, "token=[A-Za-z0-9_\\-]+", "token=REDACTED");
                if (File.Exists(logFile) && new FileInfo(logFile).Length > 5 * 1024 * 1024)
                {
                    File.Copy(logFile, logFile + ".1", true);
                    File.WriteAllText(logFile, "");
                }
                File.AppendAllText(logFile, DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss ") + line + Environment.NewLine, Encoding.UTF8);
            }
            catch (Exception) { }
        }
    }

    void SyncCurrentVersionIfChanged()
    {
        if (busy || restarting || updateApplying || exiting || versionSyncing) return;
        if (DateTime.UtcNow < nextSyncAttemptUtc) return;
        string active = null;
        try { active = Desktop.Current(root); } catch (Exception) { return; }
        string known = Desktop.Str(info, "packageId");
        if (string.IsNullOrEmpty(active) || string.Equals(active, known, StringComparison.Ordinal)) return;
        versionSyncing = true;
        ThreadPool.QueueUserWorkItem(delegate
        {
            Dictionary<string, object> next = null;
            string error = null;
            try
            {
                next = Desktop.ReadDesktopInfo(root);
                if (next == null) next = Desktop.RunJson(root, "status --root " + Desktop.Quote(root), out error);
            }
            catch (Exception e) { error = e.Message; }
            Post(delegate
            {
                versionSyncing = false;
                if (exiting) return;
                if (next == null)
                {
                    nextSyncAttemptUtc = DateTime.UtcNow.AddSeconds(30);
                    if (!string.IsNullOrEmpty(error)) Log("version sync failed: " + error);
                    return;
                }
                nextSyncAttemptUtc = DateTime.MinValue;
                ApplyInfo(next);
                StartShellRefreshThread(next);
            });
        });
    }

    void RefreshInfo()
    {
        Dictionary<string, object> next = null;
        string error = null;
        try
        {
            next = Desktop.ReadDesktopInfo(root);
            if (next == null) next = Desktop.RunJson(root, "status --root " + Desktop.Quote(root), out error);
        }
        catch (Exception e) { error = e.Message; }
        if (next == null)
        {
            if (!string.IsNullOrEmpty(error)) Log("status refresh failed: " + error);
            return;
        }
        ApplyInfo(next);
    }

    void ApplyInfo(Dictionary<string, object> next)
    {
        info = next;
        string dataHome = Desktop.Str(info, "dataHome");
        string logs = Desktop.Str(info, "logs");
        if (logs != null)
        {
            try { Directory.CreateDirectory(logs); logFile = Path.Combine(logs, "desktop-tray.log"); } catch (Exception) { }
        }
        var update = Desktop.Obj(info, "update");
        updateEnabled = update == null || !update.ContainsKey("enabled") || Desktop.Flag(update, "enabled");
        availableVersion = Desktop.Str(update, "available");
        restartRequired = Desktop.Flag(update, "restartRequired");
        pendingVersion = Desktop.Str(update, "pendingVersion");
        if (Desktop.Flag(update, "manualRetryRequired"))
        {
            var failure = Desktop.Obj(update, "failure");
            manualRetryRequired = true;
            retryFailureCode = Desktop.Str(failure, "code") ?? "updateFailed";
            retryFailureStage = Desktop.Str(failure, "stage") ?? "unknown";
        }
        else if (!updateApplying)
        {
            manualRetryRequired = false;
            retryFailureCode = null;
            retryFailureStage = null;
        }
        autostartItem.Checked = Desktop.OwnsStartup(root, Registry.GetValue(RunKey, Desktop.RegistryName(root), null) as string);
        autoCheckItem.Checked = updateEnabled;
        autoDownloadItem.Checked = AutoDownload;
        bool configured = Desktop.Flag(info, "updatesConfigured");
        checkItem.Enabled = configured;
        autoCheckItem.Enabled = configured;
        autoDownloadItem.Enabled = configured;
        if (!configured) checkItem.Text = Desktop.T("检查更新（此版本未配置更新，需手动安装新版一次）", "Check for updates (not configured in this build)");
        if (restartRequired && !string.IsNullOrEmpty(pendingVersion) &&
            pendingVersion != notifiedPendingVersion && !updateApplying && !restarting && !exiting)
        {
            notifiedPendingVersion = pendingVersion;
            try
            {
                icon.ShowBalloonTip(
                    5000,
                    Desktop.Brand,
                    Desktop.T(
                        "新版本 v" + pendingVersion + " 已在后台准备就绪，点击此处或右键托盘重启完成更新。",
                        "Version v" + pendingVersion + " is ready. Click here or right-click the tray icon to restart and update."),
                    ToolTipIcon.Info);
            }
            catch (Exception) { }
        }
        UpdateMenu();
    }

    const string RunKey = "HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Run";
    const string Registration = "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\";

    /// After an in-app update the Apps & features entry and autostart must follow the new version.
    void RefreshShellIntegration() { RefreshShellIntegration(info); }

    void RefreshShellIntegration(Dictionary<string, object> snapshot, bool iconsOnly = false)
    {
        try
        {
            Desktop.ShellChange(delegate
            {
                string name = Desktop.RegistryName(root);
                using (var key = Registry.CurrentUser.OpenSubKey(Registration + name, true))
                {
                    if (key == null || snapshot == null ||
                        !Desktop.SamePath(key.GetValue("InstallLocation") as string, root)) return;
                    if (!iconsOnly)
                    {
                        if (Desktop.OwnsStartup(root, Registry.GetValue(RunKey, name, null) as string))
                            Registry.SetValue(RunKey, name, Desktop.StartupCommand(root));
                        key.SetValue("DisplayVersion", Desktop.Str(snapshot, "version") ?? "");
                        key.SetValue("Publisher", "Auriga");
                    }
                    string ico = DesktopShortcut.CacheIcon(root);
                    if (Path.GetFileName(ico) == "auriga.ico" && File.Exists(ico))
                        Log("could not cache shortcut icon; using existing icon path");
                    string appIcon = DesktopShortcut.CacheAppIcon(root);
                    if (File.Exists(appIcon)) key.SetValue("DisplayIcon", appIcon);
                    EnsureShortcuts(ico, iconsOnly);
                }
            });
        }
        catch (Exception e) { Log("shell refresh failed: " + e.Message); }
    }

    /// Refreshes shortcut icons/targets on startup or after in-app updates: migrates legacy
    /// .cmd shortcuts to bin\AurigaDesktop.exe (so Windows exposes Uninstall / Pin to taskbar
    /// directly on the Start menu entry) and removes legacy standalone uninstall shortcuts.
    void EnsureShortcuts(string ico, bool iconsOnly)
    {
        string file = Path.Combine(root, "shell.json");
        var shell = Desktop.ReadJson(file);
        if (shell == null) return;
        var links = new List<string>();
        object raw;
        shell.TryGetValue("shortcuts", out raw);
        if (raw is string) links.Add((string)raw);
        else if (raw is System.Collections.IEnumerable)
        {
            foreach (object item in (System.Collections.IEnumerable)raw)
                if (item != null) links.Add(Convert.ToString(item));
        }
        string launcherExe = Path.Combine(root, "bin", "AurigaDesktop.exe");
        string legacyLauncher = Path.Combine(root, "bin", "auriga-desktop.cmd");
        string desiredLauncher = File.Exists(launcherExe) ? launcherExe : legacyLauncher;
        string cmd = Path.Combine(root, "bin", "uninstall.cmd");
        var appLinks = new List<string>();
        var kept = new List<string>();
        bool shellChanged = false;
        foreach (string link in links)
        {
            if (string.IsNullOrEmpty(link) || !link.EndsWith(".lnk", StringComparison.OrdinalIgnoreCase))
            {
                kept.Add(link);
                continue;
            }
            if (!File.Exists(link))
            {
                kept.Add(link);
                continue;
            }
            try
            {
                // A colour change never migrates, creates or removes links.
                if (iconsOnly)
                {
                    if (File.Exists(ico)) DesktopShortcut.SetIcon(link, desiredLauncher, ico);
                    continue;
                }
                string target = DesktopShortcut.GetTarget(link);
                if (Desktop.SamePath(target, launcherExe) || Desktop.SamePath(target, legacyLauncher))
                {
                    appLinks.Add(link);
                    if (!Desktop.SamePath(target, desiredLauncher))
                        DesktopShortcut.Save(link, desiredLauncher, root, Desktop.Brand, ico);
                    else if (File.Exists(ico))
                        DesktopShortcut.SetIcon(link, desiredLauncher, ico);
                    kept.Add(link);
                }
                else if (Desktop.SamePath(target, cmd))
                {
                    bool deleted = false;
                    try
                    {
                        File.Delete(link);
                        deleted = !File.Exists(link);
                    }
                    catch (Exception e) { Log("legacy uninstall shortcut removal failed: " + e.Message); }
                    if (deleted) shellChanged = true;
                    else kept.Add(link);
                }
                else
                {
                    kept.Add(link);
                }
            }
            catch (Exception e)
            {
                Log("shortcut icon refresh failed: " + e.Message);
                kept.Add(link);
            }
        }
        foreach (string appLink in appLinks)
        {
            try
            {
                string dir = Path.GetDirectoryName(appLink);
                if (string.IsNullOrEmpty(dir)) continue;
                string legacyUninstall = Path.Combine(dir, DesktopShortcut.UninstallLabel(Path.GetFileName(appLink)));
                if (File.Exists(legacyUninstall) && Desktop.SamePath(DesktopShortcut.GetTarget(legacyUninstall), cmd))
                    File.Delete(legacyUninstall);
            }
            catch (Exception e) { Log("legacy uninstall shortcut cleanup failed: " + e.Message); }
        }
        if (!shellChanged) return;
        shell["shortcuts"] = kept.ToArray();
        File.WriteAllText(file + ".tmp", Desktop.Json.Serialize(shell), new UTF8Encoding(false));
        File.Copy(file + ".tmp", file, true);
        File.Delete(file + ".tmp");
    }

    string RestartMenuLabel()
    {
        return string.IsNullOrEmpty(pendingVersion)
            ? Desktop.T("重启以完成更新", "Restart to complete update")
            : Desktop.T("重启以更新到 " + pendingVersion, "Restart to update to " + pendingVersion);
    }

    bool AutoDownload
    {
        get
        {
            var update = Desktop.ReadJson(Path.Combine(root, "desktop-update.json"));
            object raw;
            if (update != null && update.TryGetValue("autoDownload", out raw) && raw is bool)
                return (bool)raw;
            var legacy = Desktop.ReadJson(Path.Combine(root, "desktop-tray.json"));
            if (legacy != null && legacy.TryGetValue("autoDownload", out raw) && raw is bool)
                return (bool)raw;
            return true;
        }
    }

    bool ReadUpdateEnabled()
    {
        var update = Desktop.ReadJson(Path.Combine(root, "desktop-update.json"));
        object raw;
        return update == null || !update.TryGetValue("enabled", out raw) || !(raw is bool) || (bool)raw;
    }

    void UpdateMenu()
    {
        bool running = launcher != null && !launcher.HasExited;
        openItem.Text = Desktop.T("打开 Auriga", "Open Auriga");
        fallbackLoginItem.Text = Desktop.T("浏览器登录（备用）", "Browser sign-in (fallback)");
        settingsItem.Text = Desktop.T("设置", "Settings");
        autostartItem.Text = Desktop.T("开机自动启动", "Launch at sign-in");
        autoCheckItem.Text = Desktop.T("自动检查更新", "Automatically check for updates");
        autoDownloadItem.Text = Desktop.T("自动下载并预备更新（重启生效）", "Automatically download and prepare updates (apply on restart)");
        pythonResetItem.Text = Desktop.T("重置个人 Python 环境", "Reset personal Python environment");
        startupDiagnosticsItem.Text = Desktop.T("诊断客户端启动", "Diagnose startup");
        logsItem.Text = Desktop.T("打开日志目录", "Open logs folder");
        aboutItem.Text = Desktop.T("关于 " + Desktop.Brand, "About " + Desktop.Brand);
        statusItem.Text = exiting ? Desktop.T("正在退出…", "Exiting...")
            : updateApplying ? (updateStageText ?? Desktop.T("正在安装更新…", "Installing update..."))
            : restarting ? Desktop.T("正在安装更新…", "Installing update...")
            : running ? Desktop.T("运行中 · 版本 ", "Running · v") + (Desktop.Str(info, "version") ?? "?")
            : Desktop.T("未运行（点“打开 Auriga”启动）", "Not running (click \"Open Auriga\" to start)");
        platformItem.Text = running ? Desktop.PlatformText(platformState, platformReason) : Desktop.T("平台：未运行", "Platform: not running");
        updateItem.Visible = availableVersion != null && !restartRequired && !updateApplying;
        updateItem.Text = Desktop.T("立即更新到 " + availableVersion, "Update now to " + availableVersion);
        updateItem.Enabled = !busy && !updateApplying && !exiting;
        restartItem.Visible = (restartRequired || updateApplying || restarting) && !exiting;
        restartItem.Font = restartRequired && !updateApplying && !restarting
            ? new Font(menu.Font, FontStyle.Bold)
            : menu.Font;
        if (updateApplying || restarting) restartItem.Text = Desktop.T("正在安装更新…（查看进度）", "Installing update... (view progress)");
        else if (manualRetryRequired) restartItem.Text = Desktop.T("重试更新（", "Retry update (") + (retryFailureCode ?? "updateFailed") + "/" + (retryFailureStage ?? "unknown") + Desktop.T("）", ")");
        else restartItem.Text = RestartMenuLabel();
        updateEnabled = ReadUpdateEnabled();
        autoCheckItem.Checked = updateEnabled;
        autoDownloadItem.Checked = AutoDownload;
        fallbackLoginItem.Enabled = launcher != null && !launcher.HasExited && platformState != "authenticated" && !exiting;
        bool configured = Desktop.Flag(info, "updatesConfigured");
        checkItem.Text = !configured ? Desktop.T("检查更新（此版本未配置更新，需手动安装新版一次）", "Check for updates (not configured in this build)")
            : downloadingUpdate ? Desktop.T("查看更新进度", "View update progress")
            : checkingUpdate ? Desktop.T("正在检查更新…", "Checking for updates...")
            : Desktop.T("检查更新", "Check for updates");
        checkItem.Enabled = (!busy || downloadingUpdate || checkingUpdate) && !updateApplying && !restarting && !exiting && configured;
        pythonResetItem.Enabled = !busy && !restarting && !updateApplying && !exiting;
        exitItem.Enabled = !exiting;
        exitItem.Text = exiting ? Desktop.T("正在退出…", "Exiting...") : Desktop.T("退出", "Exit");
        string tip = Desktop.Brand + " · " + (exiting ? Desktop.T("正在退出", "Exiting")
            : updateApplying || restarting ? Desktop.T("正在更新", "Updating")
            : restartRequired && !string.IsNullOrEmpty(pendingVersion) ? Desktop.T("v" + pendingVersion + " 已就绪，右键重启更新", "v" + pendingVersion + " ready, right-click to restart")
            : downloadingUpdate ? Desktop.T("正在下载更新…", "Downloading update...")
            : running ? (platformState == "authenticated" ? Desktop.T("已连接", "Connected") : Desktop.T("运行中", "Running"))
            : Desktop.T("未运行", "Stopped"));
        icon.Text = tip.Substring(0, Math.Min(63, tip.Length));
    }

    void StartLauncher()
    {
        if (launcher != null && !launcher.HasExited) return;
        dshUrl = null; platformState = null; platformReason = null;
        lastError = null;
        var start = Desktop.NodeStart(root, "launch --root " + Desktop.Quote(root) + " --stdin-control -- --no-open --port 12721");
        start.RedirectStandardInput = true;
        // DSH output also reaches stdout. Only accept the launcher-owned event.
        updateRestartKey = Guid.NewGuid().ToString("N");
        start.EnvironmentVariables["AURIGA_TRAY_UPDATE_RESTART_KEY"] = updateRestartKey;
        try
        {
            launcher = Process.Start(start);
        }
        catch (Exception)
        {
            Log("launcher start failed");
            launcher = null;
            UpdateMenu();
            return;
        }
        var mine = launcher;
        var errorsDrained = new ManualResetEventSlim();
        launcher.OutputDataReceived += delegate (object s, DataReceivedEventArgs e) { if (e.Data != null) Post(delegate { OnLine(e.Data); }); };
        launcher.ErrorDataReceived += delegate (object s, DataReceivedEventArgs e) {
            if (e.Data == null) errorsDrained.Set();
            else Post(delegate { if (launcher == mine) OnError(e.Data); });
        };
        launcher.Exited += delegate {
            ThreadPool.QueueUserWorkItem(delegate {
                // Drain the terminal reason before choosing a notification, with a bound for older launchers.
                errorsDrained.Wait(1000);
                Post(delegate { OnLauncherExit(mine); });
            });
        };
        launcher.BeginOutputReadLine();
        launcher.BeginErrorReadLine();
        launcher.EnableRaisingEvents = true;
        UpdateMenu();
    }

    static readonly Regex UrlPattern = new Regex("(https?://(?:127\\.0\\.0\\.1|localhost|\\[::1\\]):\\d+/\\S*token=[A-Za-z0-9_\\-]+)");

    void OnLine(string line)
    {
        if (line.StartsWith("@@auriga "))
        {
            Dictionary<string, object> e;
            try { e = Desktop.Json.Deserialize<Dictionary<string, object>>(line.Substring(9)); }
            catch (Exception) { return; }
            OnEvent(e);
            return;
        }
        var match = UrlPattern.Match(line);
        if (match.Success && dshUrl == null)
        {
            dshUrl = match.Groups[1].Value;
            Log("[stdout] launch_url_detected");
            MaybeOpen();
        }
    }

    string lastError;
    void OnError(string line)
    {
        if (string.IsNullOrWhiteSpace(line)) return;
        string trimmed = line.TrimEnd();
        if (trimmed.Length > 2000) trimmed = trimmed.Substring(0, 2000);
        Log("[stderr] " + trimmed);
        var code = Desktop.LaunchFailureCode(line);
        if (line == "[desktop.https_migration_failed]" || line == "[desktop.https_identity_mismatch]")
        {
            string hint = code == "desktop.https_identity_mismatch"
                ? Desktop.T("站点身份与签名授权不符，请联系站点管理员。", "Site identity does not match signed authorization. Contact your site administrator.")
                : Desktop.T("请核对签名迁移配置、HTTPS 服务和站点证书链后重启。", "Check signed migration config, HTTPS service, and certificate chain, then restart.");
            icon.ShowBalloonTip(12000, Desktop.Brand, Desktop.T("HTTPS 迁移待完成，继续使用原平台地址。", "HTTPS migration pending; continuing with the previous platform URL. ") + hint, ToolTipIcon.Warning);
            return;
        }
        if (code != null) lastError = code;
    }

    static string UpdateStageMessage(string phase, string stage)
    {
        if (phase == "retrying")
            return Desktop.T("正在重试：" + UpdateStageDetail(stage) + "（请稍候）", "Retrying: " + UpdateStageDetail(stage) + " (please wait)");
        if (phase == "verifying" || phase == "downloading")
            return UpdateDownloadMessage(phase, stage);
        if (phase == "installing" && (stage == "verify-package" || stage == "verify"))
            return Desktop.T("正在复核待安装文件…", "Re-verifying files to install...");
        return UpdateStageDetail(stage);
    }

    static string UpdateDownloadMessage(string phase, string stage)
    {
        if (phase == "downloading" && (string.IsNullOrEmpty(stage) || stage == "download"))
            return null; // caller formats byte progress
        return UpdateStageDetail(string.IsNullOrEmpty(stage) ? "verify-archive" : stage);
    }

    static string UpdateStageDetail(string stage)
    {
        switch (stage)
        {
            case "download": return Desktop.T("正在下载更新包…", "Downloading update package...");
            case "verify-current": return Desktop.T("正在读取当前安装信息…", "Reading current installation info...");
            case "verify-release": return Desktop.T("正在核验更新签名…", "Verifying update signature...");
            case "check-release": return Desktop.T("正在确认发布仍有效…", "Confirming release validity...");
            case "verify-archive": return Desktop.T("正在校验安装包完整性（整包摘要）…", "Verifying package integrity (archive digest)...");
            case "extract": return Desktop.T("正在解压更新包…", "Extracting update package...");
            case "verify-package":
            case "verify": return Desktop.T("正在校验包内文件清单…", "Verifying package file manifest...");
            case "prepare": return Desktop.T("正在预备新版本…", "Preparing new version...");
            case "queue": return Desktop.T("正在写入待重启更新…", "Queueing update for restart...");
            case "install": return Desktop.T("正在准备写入新版本…", "Preparing to install new version...");
            case "copy": return Desktop.T("正在复制程序文件…", "Copying application files...");
            case "verify-copy": return Desktop.T("正在校验已复制的文件…", "Verifying copied files...");
            case "wait-files": return Desktop.T("正在等待系统释放文件占用，最多等待 30 秒…", "Waiting for files to be released (up to 30 seconds)...");
            case "profile-backup": return Desktop.T("正在备份用户配置与插件…", "Backing up settings and plugins...");
            case "profile": return Desktop.T("正在同步配置与插件…", "Syncing settings and plugins...");
            case "smoke": return Desktop.T("正在验证新版本能否启动…", "Verifying new version startup...");
            case "commit": return Desktop.T("正在切换至新版本…", "Switching to new version...");
            case "done": return Desktop.T("更新步骤已完成…", "Update steps completed...");
            default: return string.IsNullOrEmpty(stage)
                ? Desktop.T("正在安装更新，请稍候…", "Installing update, please wait...")
                : Desktop.T("正在安装更新（" + stage + "）…", "Installing update (" + stage + ")...");
        }
    }

    void ShowOrUpdateProgress(string message, string title = null)
    {
        if (updateForm != null && !updateForm.IsDisposed)
        {
            if (!string.IsNullOrEmpty(title)) updateForm.Text = title;
            updateForm.Report(message, -1);
            updateForm.BringToFront();
            updateForm.Activate();
            return;
        }
        updateForm = new ProgressForm(title ?? Desktop.T("正在安装更新", "Installing Update"), message, false);
        updateForm.Show();
        updateForm.BringToFront();
        updateForm.Activate();
    }

    void CloseUpdateProgress()
    {
        if (updateForm != null)
        {
            if (!updateForm.IsDisposed) updateForm.Close();
            updateForm = null;
        }
    }

    void OnEvent(Dictionary<string, object> e)
    {
        Desktop.RefreshLocale(root);
        string kind = Desktop.Str(e, "event");
        if (kind == "update-restart")
        {
            if (updateRestartKey != null && Desktop.Str(e, "key") == updateRestartKey)
                RestartForUpdate();
            return;
        }
        if (kind == "dsh")
        {
            if (Desktop.Str(e, "state") == "stop-timeout")
                dshStopTimedOut = true;
            if (Desktop.Str(e, "state") == "stopped")
            {
                Interlocked.Exchange(ref lastUpdateActivityTicks, DateTime.UtcNow.Ticks);
                if (updateForm != null && !updateForm.IsDisposed)
                    updateForm.Report(Desktop.T("Auriga 已停止，正在准备安装更新…", "Auriga stopped; preparing to install update..."), -1);
            }
            return;
        }
        if (kind == "update")
        {
            string phase = Desktop.Str(e, "phase"), stage = Desktop.Str(e, "stage"), code = Desktop.Str(e, "code");
            Interlocked.Exchange(ref lastUpdateActivityTicks, DateTime.UtcNow.Ticks);
            Log("[stdout] update_event");
            if (phase == "installing" || phase == "retrying")
            {
                updateApplying = true;
                updateStageText = UpdateStageMessage(phase, stage);
                if (updateForm != null && !updateForm.IsDisposed)
                    updateForm.Report(updateStageText, -1);
            }
            else if (phase == "failed" || phase == "awaiting-retry")
            {
                updateApplying = false;
                updateStageText = null;
                if (!restarting) CloseUpdateProgress();
                restartRequired = File.Exists(Path.Combine(root, "desktop-pending", "release.json"));
                manualRetryRequired = true;
                retryFailureCode = code ?? "updateFailed";
                retryFailureStage = stage ?? "unknown";
                string logsDir = Desktop.Str(info, "logs") ?? root;
                icon.ShowBalloonTip(8000, Desktop.Brand, Desktop.T("更新失败，原版本已保留。", "Update failed. Previous version preserved. ") + retryFailureCode + " / " + retryFailureStage + Desktop.T("。详情见日志目录：", ". Logs: ") + logsDir, ToolTipIcon.Warning);
            }
            else if (phase == "installed")
            {
                updateApplying = false;
                updateStageText = null;
                restartRequired = false;
                manualRetryRequired = false;
                retryFailureCode = null;
                retryFailureStage = null;
                if (!restarting)
                {
                    CloseUpdateProgress();
                    RefreshInfo();
                    RefreshShellIntegration();
                    icon.ShowBalloonTip(6000, Desktop.Brand, Desktop.T("已更新到 " + (Desktop.Str(info, "version") ?? "新版本") + "。", "Updated to " + (Desktop.Str(info, "version") ?? "the new version") + "."), ToolTipIcon.Info);
                }
            }
            UpdateMenu();
            return;
        }
        else if (kind == "platform")
        {
            string previous = platformState;
            platformState = Desktop.Str(e, "state");
            platformReason = Desktop.Str(e, "reason");
            Log("[stdout] platform_event");
            if (platformState == "authenticated" && previous != null && previous != "authenticated")
                icon.ShowBalloonTip(4000, Desktop.Brand, Desktop.T("已登录 Auriga 平台。", "Signed in to Auriga platform."), ToolTipIcon.Info);
            MaybeOpen();
        }
        if (kind == "fallback-login" && !Desktop.Flag(e, "opened"))
            icon.ShowBalloonTip(3000, Desktop.Brand, Desktop.T("备用登录暂不可用", "Fallback sign-in is temporarily unavailable"), ToolTipIcon.Info);
        UpdateMenu();
    }

    /// Wait briefly for the local loopback DSH web server to accept HTTP requests
    /// (any 2xx/3xx/4xx response) before launching the browser, avoiding blank pages right after restart.
    void WaitForDshReady(string targetUrl, Process mine, int maxWaitMs)
    {
        Uri parsed;
        if (!Uri.TryCreate(targetUrl, UriKind.Absolute, out parsed) || !parsed.IsLoopback) return;
        string probeUrl = parsed.GetLeftPart(UriPartial.Authority) + "/";
        DateTime deadline = DateTime.UtcNow.AddMilliseconds(maxWaitMs);
        while (DateTime.UtcNow < deadline && !exiting && launcher == mine && mine != null && !mine.HasExited)
        {
            try
            {
                var req = (HttpWebRequest)WebRequest.Create(probeUrl);
                req.Method = "GET";
                req.Proxy = null;
                req.AllowAutoRedirect = false;
                req.Timeout = 1000;
                req.ReadWriteTimeout = 1000;
                using (var resp = (HttpWebResponse)req.GetResponse())
                {
                    if ((int)resp.StatusCode >= 200 && (int)resp.StatusCode < 500)
                    {
                        Thread.Sleep(250);
                        return;
                    }
                }
            }
            catch (WebException we)
            {
                if (we.Response != null)
                {
                    var errResp = we.Response as HttpWebResponse;
                    bool ready = errResp != null && (int)errResp.StatusCode >= 200 && (int)errResp.StatusCode < 500;
                    we.Response.Close();
                    if (ready)
                    {
                        Thread.Sleep(250);
                        return;
                    }
                }
            }
            catch (Exception) { }
            Thread.Sleep(200);
        }
    }

    /// Open DSH once the local web entry responds; Auriga owns platform login inside shell.overlay.
    void MaybeOpen()
    {
        if (!openWhenReady || dshUrl == null || platformState == null) return;
        openWhenReady = false;
        var url = new UriBuilder(dshUrl);
        if (platformState != "authenticated") url.Fragment = "auriga=platform-login";
        string target = url.Uri.AbsoluteUri;
        if (!string.IsNullOrEmpty(Environment.GetEnvironmentVariable("AURIGA_TEST_OPEN_LOG")))
        {
            Desktop.Open(target);
            return;
        }
        var mine = launcher;
        ThreadPool.QueueUserWorkItem(delegate
        {
            WaitForDshReady(target, mine, 10000);
            Post(delegate
            {
                if (!exiting && launcher == mine && mine != null && !mine.HasExited)
                    Desktop.Open(target);
            });
        });
    }

    void OpenAuriga()
    {
        if (launcher == null || launcher.HasExited)
        {
            openWhenReady = true;
            StartLauncher();
            return;
        }
        if (platformState == null)
            icon.ShowBalloonTip(3000, Desktop.Brand, Desktop.T("Auriga 正在启动，稍后自动打开。", "Auriga is starting and will open shortly."), ToolTipIcon.Info);
        openWhenReady = true;
        MaybeOpen();
    }

    void Send(string command)
    {
        try { launcher.StandardInput.WriteLine(command); launcher.StandardInput.Flush(); }
        catch (Exception) { }
    }

    void OnLauncherExit(Process which)
    {
        if (which != launcher) return;
        bool wasApplying = updateApplying;
        updateApplying = false;
        updateStageText = null;
        if (wasApplying)
        {
            var update = Desktop.Obj(info, "update");
            if (Desktop.Flag(update, "manualRetryRequired"))
            {
                var failure = Desktop.Obj(update, "failure");
                manualRetryRequired = true;
                retryFailureCode = Desktop.Str(failure, "code") ?? "updateFailed";
                retryFailureStage = Desktop.Str(failure, "stage") ?? "unknown";
            }
            else
            {
                manualRetryRequired = false;
                retryFailureCode = null;
                retryFailureStage = null;
            }
        }
        if (!restarting)
        {
            CloseUpdateProgress();
            SyncCurrentVersionIfChanged();
        }
        int code = -1;
        try { code = which.ExitCode; } catch (Exception) { }
        Log("launcher exited " + code);
        if (!exiting && !restarting)
        {
            if (lastError == "desktop.in_use")
                MessageBox.Show(Desktop.T(Desktop.Brand + " 已在运行（可能是旧版窗口），请先关闭它后再从开始菜单打开。", Desktop.Brand + " is already running (possibly an older instance). Close it first and launch again from the Start Menu."), Desktop.Brand, MessageBoxButtons.OK, MessageBoxIcon.Information);
            else if (lastError == "desktop.python_runtime_modified")
                icon.ShowBalloonTip(12000, Desktop.Brand, Desktop.T("Python 运行时校验失败。请退出客户端，重新运行同版本安装包修复。详情见日志目录。", "Python runtime verification failed. Exit the client and re-run the installer of the same version to repair. See logs for details."), ToolTipIcon.Error);
            else if (Desktop.ProxyFailureHint(lastError) != null)
                icon.ShowBalloonTip(12000, Desktop.Brand, Desktop.ProxyFailureHint(lastError), ToolTipIcon.Error);
            else if (lastError == "desktop.https_migration_failed")
                icon.ShowBalloonTip(12000, Desktop.Brand, Desktop.T("HTTPS 迁移失败。请核对签名迁移配置、HTTPS 服务和站点证书链后重启。", "HTTPS migration failed. Verify signed migration config, HTTPS service, and certificates, then restart."), ToolTipIcon.Error);
            else if (lastError == "desktop.https_identity_mismatch")
                icon.ShowBalloonTip(12000, Desktop.Brand, Desktop.T("HTTPS 迁移失败。站点身份与签名授权不符，请联系站点管理员。", "HTTPS migration failed. Site identity does not match signed authorization; contact your site administrator."), ToolTipIcon.Error);
            else if (code != 0)
                icon.ShowBalloonTip(5000, Desktop.Brand, Desktop.T("Auriga 已停止（代码 " + code + "）。点“打开 Auriga”重新启动，详情见日志目录。", "Auriga stopped (code " + code + "). Click \"Open Auriga\" to restart; see logs for details."), ToolTipIcon.Warning);
            lastError = null;
        }
        UpdateMenu();
    }

    /// Ask the launcher to stop DSH (it applies a queued update on the way out) and wait.
    /// While an update is actively reporting progress, extend the wait instead of killing mid-copy.
    bool StopLauncher(int stopSeconds, int idleUpdateSeconds = 300, int maxTotalSeconds = 1800, Action<int> onExit = null)
    {
        var p = launcher;
        if (p == null) return onExit == null;
        if (p.HasExited)
        {
            if (onExit == null) return true;
            onExit(p.ExitCode);
            return p.ExitCode == 0;
        }
        DateTime startedAt = DateTime.UtcNow;
        Send("stop");
        try { p.StandardInput.Close(); } catch (Exception) { }
        for (;;)
        {
            if (p.WaitForExit(1000))
            {
                p.WaitForExit();
                if (onExit != null) onExit(p.ExitCode);
                return p.ExitCode == 0;
            }
            DateTime now = DateTime.UtcNow;
            if ((now - startedAt).TotalSeconds >= maxTotalSeconds) break;
            long activityTicks = Interlocked.Read(ref lastUpdateActivityTicks);
            bool activeUpdate = updateApplying || activityTicks >= startedAt.Ticks;
            if (activeUpdate)
            {
                DateTime lastActivity = activityTicks > startedAt.Ticks ? new DateTime(activityTicks, DateTimeKind.Utc) : startedAt;
                if ((now - lastActivity).TotalSeconds >= idleUpdateSeconds) break;
            }
            else if ((now - startedAt).TotalSeconds >= stopSeconds)
            {
                break;
            }
        }
        Log("launcher did not stop in time; ending its process tree");
        Desktop.KillTree(p.Id);
        p.WaitForExit(15000);
        return false;
    }

    bool ReadUpdateVersion(out string version)
    {
        version = null;
        try { version = Desktop.Current(root); }
        catch (Exception error) { Log("update version read failed: " + error.GetType().Name); }
        if (!string.IsNullOrEmpty(version)) return true;
        CloseUpdateProgress();
        restarting = false;
        busy = false;
        UpdateMenu();
        MessageBox.Show(Desktop.T("暂时无法确认当前版本。请稍后从开始菜单重新打开客户端，核对版本。", "Could not confirm the current version. Reopen the client from the Start Menu later to check the version."), Desktop.Brand, MessageBoxButtons.OK, MessageBoxIcon.Warning);
        return false;
    }

    static string UpdateFailureReason(bool switched, bool stopped, bool stopTimedOut, int? launcherExit, string failStage, string failCode, string logs)
    {
        string message;
        if (switched)
            message = Desktop.T("版本已切换，但启动器未正常退出。请从开始菜单重新打开客户端，核对版本。", "The version changed, but the launcher did not exit cleanly. Open the client from the Start Menu to check its version.");
        else if (!stopped && stopTimedOut)
            message = Desktop.T("DSH 停止超时，本次安装已中止。请从托盘再次选择“重启以完成更新”。", "Timed out waiting for DSH to stop. Select \"Restart to complete update\" in the tray to try again.");
        else if (!stopped && launcherExit.HasValue)
            message = Desktop.T("启动器异常退出（代码 " + launcherExit.Value + "），版本未切换。请从托盘重试更新。", "The launcher exited with code " + launcherExit.Value + ". The version did not change. Retry the update from the tray.");
        else if (stopped)
            message = Desktop.T("更新安装失败，已保留原版本。\n错误：", "Update installation failed. Previous version preserved.\nError: ") + failCode + " / " + failStage;
        else
            message = Desktop.T("更新或停止 Auriga 超时（或更新程序未能启动），本次未完成更新。\n错误：", "Timed out stopping Auriga or starting updater; update did not complete.\nError: ") + failCode + " / " + failStage;
        return message + Desktop.T("\n日志目录：", "\nLogs: ") + logs;
    }

    Process StartUpdateWorker(ProcessStartInfo start)
    {
        lock (updateLock)
        {
            if (exiting) throw new OperationCanceledException();
            updateWorker = Process.Start(start);
            return updateWorker;
        }
    }

    void StopUpdateWorker()
    {
        lock (updateLock)
        {
            try
            {
                if (updateWorker != null && !updateWorker.HasExited)
                    Desktop.KillTree(updateWorker.Id);
            }
            catch (InvalidOperationException) { }
            updateWorker = null;
        }
    }

    void ScheduleUpdateRetry()
    {
        // Transient failures are silent; retry after 1, 2, 4, 8, 16, then 30 minutes.
        updateRetryFailures = Math.Min(updateRetryFailures + 1, 6);
        checkTimer.Interval = Math.Min(30, 1 << (updateRetryFailures - 1)) * 60 * 1000;
    }

    void ShowDownloadProgress()
    {
        if (downloadForm == null || downloadForm.IsDisposed)
        {
            // Observing an automatic download must not turn it into a cancellable
            // foreground job or change its failure/approval policy.
            downloadForm = new ProgressForm(Desktop.T("正在准备更新 " + availableVersion, "Preparing update " + availableVersion), downloadDetail, false, true);
            downloadForm.ControlBox = true; // Closing this observer never cancels the worker.
            downloadForm.Show();
        }
        downloadForm.Report(downloadDetail, downloadPercent);
        downloadForm.Activate();
    }

    void CheckUpdate(bool manual)
    {
        if (exiting || restarting || updateApplying) return;
        if (downloadingUpdate)
        {
            if (manual)
            {
                manualDownloadPending = true;
                ShowDownloadProgress();
            }
            return;
        }
        if (checkingUpdate) { manualCheckPending |= manual; return; }
        if (busy) return;
        if (!Desktop.Flag(info, "updatesConfigured")) return;
        if (!manual && !updateEnabled) return;
        if (manual && restartRequired && downloadForm != null && !downloadForm.IsDisposed)
        {
            downloadForm.Activate();
            return;
        }
        checkingUpdate = true;
        manualCheckPending = manual;
        busy = true; UpdateMenu();
        string arguments = "update check --root " + Desktop.Quote(root);
        ThreadPool.QueueUserWorkItem(delegate
        {
            string error;
            Dictionary<string, object> result = null;
            try { result = Desktop.RunJson(root, arguments, out error, StartUpdateWorker); }
            catch (Exception e) { error = e.Message; }
            Post(delegate
            {
                if (exiting) return;
                busy = false;
                checkingUpdate = false;
                manual = manualCheckPending;
                manualCheckPending = false;
                if (result == null)
                {
                    ScheduleUpdateRetry();
                    Log("update check failed: " + error);
                    if (manual)
                    {
                        string logsDir = Desktop.Str(info, "logs") ?? root;
                        string summary = (error ?? "").Replace("\r", " ").Replace("\n", " ").Trim();
                        if (summary.Length > 240) summary = summary.Substring(0, 237) + "...";
                        string reasonLine = string.IsNullOrEmpty(summary) ? "" : Desktop.T("\n原因：", "\nReason: ") + summary;
                        MessageBox.Show(Desktop.T("检查更新失败（阶段：check）：无法连接平台或发行信息无效。", "Update check failed (stage: check): could not reach platform or release info is invalid.") + reasonLine + Desktop.T("\n日志目录：", "\nLogs: ") + logsDir + Desktop.T("\n请稍后重试。", "\nPlease try again later."), Desktop.Brand, MessageBoxButtons.OK, MessageBoxIcon.Warning);
                    }
                }
                else
                {
                    availableVersion = Desktop.Str(result, "available");
                    restartRequired = Desktop.Flag(result, "restartRequired");
                    string checkedPending = Desktop.Str(result, "pendingVersion");
                    if (!restartRequired || checkedPending != pendingVersion) CloseDownloadProgress();
                    pendingVersion = checkedPending;
                    if (availableVersion == null)
                    {
                        updateRetryFailures = 0;
                        checkTimer.Interval = 6 * 3600 * 1000;
                    }
                    if (availableVersion != null)
                    {
                        bool required = Desktop.Flag(result, "required");
                        if (AutoDownload || required)
                        {
                            // Keep automatic delivery policy, but report the outcome of a user click.
                            DownloadUpdate(true, manual);
                            if (manual) ShowDownloadProgress();
                        }
                        else if (manual)
                        {
                            DownloadUpdate(false);
                        }
                    }
                    else if (restartRequired && manual)
                    {
                        ShowPreparedUpdate();
                    }
                    else if (manual)
                    {
                        MessageBox.Show(Desktop.T("当前已是最新版本（" + (Desktop.Str(info, "version") ?? "?") + "）。", "You are up to date (" + (Desktop.Str(info, "version") ?? "?") + ")."), Desktop.Brand, MessageBoxButtons.OK, MessageBoxIcon.Information);
                    }
                }
                UpdateMenu();
            });
        });
    }

    void DownloadUpdate() { DownloadUpdate(false); }

    void DownloadUpdate(bool background, bool manual = false)
    {
        if (busy) return;
        CloseDownloadProgress();
        manualDownloadPending = manual || !background;
        downloadingUpdate = true;
        downloadDetail = Desktop.T("正在下载更新包…", "Downloading update package...");
        downloadPercent = -1;
        busy = true; UpdateMenu();
        if (!background)
        {
            downloadForm = new ProgressForm(Desktop.T("正在准备更新 " + availableVersion, "Preparing update " + availableVersion), downloadDetail, true, true);
            downloadForm.Cancelled += delegate { StopUpdateWorker(); };
            downloadForm.Show();
        }
        string arguments = "update download --root " + Desktop.Quote(root) + (background ? " --background --auto-apply" : "");
        ThreadPool.QueueUserWorkItem(delegate
        {
            Dictionary<string, object> last = null;
            Dictionary<string, object> failure = null;
            string lastProgressStage = null;
            bool workerSucceeded = false;
            string error = null;
            try
            {
                if (downloadForm != null && downloadForm.WasCancelled) throw new OperationCanceledException();
                using (var child = StartUpdateWorker(Desktop.NodeStart(root, arguments)))
                {
                    if (background)
                    {
                        try { child.PriorityClass = ProcessPriorityClass.BelowNormal; } catch (Exception) { }
                    }
                    var stderrBuf = new StringBuilder();
                    var stderrLock = new object();
                    child.ErrorDataReceived += delegate (object s, DataReceivedEventArgs e)
                    {
                        if (e.Data == null) return;
                        lock (stderrLock) Desktop.AppendBoundedError(stderrBuf, e.Data, 4096);
                    };
                    child.BeginErrorReadLine();
                    for (string line; (line = child.StandardOutput.ReadLine()) != null;)
                    {
                        Dictionary<string, object> value;
                        try { value = Desktop.Json.Deserialize<Dictionary<string, object>>(line); } catch (Exception) { continue; }
                        if (Desktop.Flag(value, "updateFailure")) { failure = value; continue; }
                        if (!Desktop.Flag(value, "progress")) { last = value; continue; }
                        string phase = Desktop.Str(value, "phase");
                        // Terminal state has no stage. Only the worker's final queued
                        // result may switch the window to the restart actions.
                        if (phase != "downloading" && phase != "verifying") continue;
                        long done = Convert.ToInt64(value.ContainsKey("downloadedBytes") ? value["downloadedBytes"] : 0);
                        long total = Convert.ToInt64(value.ContainsKey("totalBytes") ? value["totalBytes"] : 0);
                        string stage = Desktop.Str(value, "stage");
                        lastProgressStage = stage ?? lastProgressStage;
                        Post(delegate
                        {
                            string detail = UpdateDownloadMessage(phase, stage);
                            downloadDetail = detail ?? string.Format(Desktop.T("已下载 {0:0.0} / {1:0.0} MB", "Downloaded {0:0.0} / {1:0.0} MB"), done / 1048576.0, total / 1048576.0);
                            downloadPercent = detail != null || total <= 0 ? -1 : (int)(done * 100 / total);
                            if (downloadForm != null && !downloadForm.IsDisposed)
                                downloadForm.Report(downloadDetail, downloadPercent);
                        });
                    }
                    child.WaitForExit();
                    workerSucceeded = child.ExitCode == 0;
                    lock (stderrLock)
                    {
                        if (stderrBuf.Length > 0) error = stderrBuf.ToString().Trim();
                    }
                }
            }
            catch (Exception e) { error = e.Message; last = null; }
            Post(delegate
            {
                busy = false;
                downloadingUpdate = false;
                bool notifyUser = manualDownloadPending;
                manualDownloadPending = false;
                bool cancelled = downloadForm != null && downloadForm.WasCancelled;
                if (exiting) { CloseDownloadProgress(); return; }
                if (workerSucceeded && Desktop.Flag(last, "queued"))
                {
                    updateRetryFailures = 0;
                    checkTimer.Interval = 6 * 3600 * 1000;
                    restartRequired = true;
                    availableVersion = null;
                    pendingVersion = Desktop.Str(last, "pendingVersion") ?? pendingVersion;
                    UpdateMenu();
                    if (notifyUser) ShowPreparedUpdate();
                    else CloseDownloadProgress();
                }
                else
                {
                    CloseDownloadProgress();
                    if (!cancelled)
                    {
                        string stage = Desktop.Str(failure, "stage") ?? Desktop.Str(last, "stage") ?? lastProgressStage;
                        string code = Desktop.Str(failure, "code") ?? "updateFailed";
                        Log("update preparation failed stage=" + (stage ?? "unknown") + " code=" + code + ": " + error);
                        if (background) ScheduleUpdateRetry();
                        if (notifyUser) ShowPreparationFailure(stage, code, error);
                    }
                }
                UpdateMenu();
            });
        });
    }

    void CloseDownloadProgress()
    {
        var form = downloadForm;
        downloadForm = null;
        if (form == null || form.IsDisposed) return;
        form.Close();
        form.Dispose();
    }

    void ShowPreparedUpdate()
    {
        if (downloadForm == null || downloadForm.IsDisposed)
        {
            downloadForm = new ProgressForm(Desktop.T("更新已准备就绪", "Update Ready"), "", false, true);
            downloadForm.ShowReady(pendingVersion, RestartForUpdate);
            downloadForm.Show();
        }
        else downloadForm.ShowReady(pendingVersion, RestartForUpdate);
        downloadForm.Activate();
    }

    void ShowPreparationFailure(string stage, string code, string errorDetail = null)
    {
        string detail;
        switch (stage)
        {
            case "staging": detail = Desktop.T("准备本地更新暂存目录失败。", "Failed to prepare local update staging folder."); break;
            case "download": detail = Desktop.T("获取更新包失败。", "Failed to download update package."); break;
            case "verify-archive": detail = Desktop.T("校验安装包完整性失败。", "Failed to verify update package integrity."); break;
            case "extract": detail = Desktop.T("解压更新包失败。", "Failed to extract update package."); break;
            case "verify-package": detail = Desktop.T("校验包内文件清单失败。", "Failed to verify update file manifest."); break;
            case "prepare": detail = Desktop.T("预备新版本文件失败。", "Failed to prepare new version files."); break;
            case "wait-files": detail = Desktop.T("新版本目录重命名失败。", "Failed to rename new version folder."); break;
            case "smoke": detail = Desktop.T("新版本启动检查失败。", "New version startup check failed."); break;
            case "check-release": detail = Desktop.T("重新确认发行信息失败。", "Failed to re-verify release info."); break;
            case "queue": detail = Desktop.T("写入待重启更新失败。", "Failed to queue update for restart."); break;
            default: detail = Desktop.T("准备更新失败。", "Failed to prepare update."); break;
        }
        if (code == "desktop.in_use")
            detail = Desktop.T("已有后台更新或检查任务正在进行，请等待完成后再试。", "Another background update or check is already in progress. Please wait and try again.");
        else if (code == "EPERM" || code == "EACCES" || code == "EBUSY")
            detail += Desktop.T(" 本地文件访问被拒绝或文件正被占用。", " Local file access was denied or files are in use.");
        string logsDir = Desktop.Str(info, "logs") ?? root;
        string summary = (errorDetail ?? "").Replace("\r", " ").Replace("\n", " ").Trim();
        if (summary.Length > 240) summary = summary.Substring(0, 237) + "...";
        string reasonLine = string.IsNullOrEmpty(summary) ? "" : Desktop.T("\n原因：", "\nReason: ") + summary;
        MessageBox.Show(detail + Desktop.T("\n当前版本仍可继续使用，请稍后重试。\n错误：", "\nYour current version remains usable. Please try again later.\nError: ") + code + " / " + (stage ?? "unknown") + reasonLine + Desktop.T("\n日志目录：", "\nLogs: ") + logsDir, Desktop.Brand, MessageBoxButtons.OK, MessageBoxIcon.Warning);
    }

    void RestartForUpdate()
    {
        // Never silently ignore a click: always surface the progress window or an explanation.
        if (updateApplying || restarting)
        {
            ShowOrUpdateProgress(updateStageText ?? (restarting ? Desktop.T("正在准备安装更新，请稍候…", "Preparing to install update, please wait...") : Desktop.T("正在安装更新，请稍候…", "Installing update, please wait...")));
            return;
        }
        if (exiting) return;
        if (busy)
        {
            MessageBox.Show(Desktop.T("当前有其他操作进行中（如下载或检查更新）。请稍候再点击“重启以完成更新”。", "Another operation (such as checking or downloading updates) is in progress. Please wait before restarting to update."),
                Desktop.Brand, MessageBoxButtons.OK, MessageBoxIcon.Information);
            return;
        }
        if (!File.Exists(Path.Combine(root, "desktop-pending", "release.json")))
        {
            CloseDownloadProgress();
            restartRequired = false;
            UpdateMenu();
            MessageBox.Show(Desktop.T("没有待安装的更新。", "No pending update to install."), Desktop.Brand, MessageBoxButtons.OK, MessageBoxIcon.Information);
            return;
        }
        CloseDownloadProgress();
        dshStopTimedOut = false;
        restarting = true; busy = true; UpdateMenu();
        string before;
        if (!ReadUpdateVersion(out before)) return;
        ShowOrUpdateProgress(Desktop.T("正在准备安装更新，请稍候…", "Preparing to install update, please wait..."));
        ThreadPool.QueueUserWorkItem(delegate
        {
            string error;
            Dictionary<string, object> approved = null;
            try { approved = Desktop.RunJson(root, "update approve --root " + Desktop.Quote(root), out error); }
            catch (Exception e) { error = e.Message; }
            if (!Desktop.Flag(approved, "approved"))
            {
                Post(delegate
                {
                    CloseUpdateProgress();
                    busy = false;
                    restarting = false;
                    if (exiting) return;
                    Log("update confirmation failed: " + error);
                    RefreshInfo();
                    UpdateMenu();
                    if (updateApplying)
                    {
                        ShowOrUpdateProgress(updateStageText ?? Desktop.T("正在安装更新，请稍候…", "Installing update, please wait..."));
                        return;
                    }
                    string logsDir = Desktop.Str(info, "logs") ?? root;
                    string summary = (error ?? "").Replace("\r", " ").Replace("\n", " ").Trim();
                    if (summary.Length > 240) summary = summary.Substring(0, 237) + "...";
                    string reasonLine = string.IsNullOrEmpty(summary) ? "" : Desktop.T("\n原因：", "\nReason: ") + summary;
                    MessageBox.Show(
                        Desktop.T("当前无法启动更新安装（阶段：approve，可能已有更新操作正在进行，或待安装更新已被清理）。", "Cannot start update installation (stage: approve; another update may be running or the pending update was cleared).") + reasonLine + Desktop.T("\n日志目录：", "\nLogs: ") + logsDir + Desktop.T("\n请稍候再试。", "\nPlease try again later."),
                        Desktop.Brand, MessageBoxButtons.OK, MessageBoxIcon.Warning);
                });
                return;
            }
            Post(delegate
            {
                if (exiting) { CloseUpdateProgress(); busy = false; restarting = false; return; }
                bool hadRunningLauncher = launcher != null && !launcher.HasExited;
                ShowOrUpdateProgress(hadRunningLauncher
                    ? Desktop.T("正在停止 Auriga 并安装更新，请稍候…", "Stopping Auriga and installing update, please wait...")
                    : Desktop.T("正在启动更新程序并安装更新，请稍候…", "Starting updater and installing update, please wait..."));
                if (!hadRunningLauncher) StartLauncher();
                var targetLauncher = launcher;
                ThreadPool.QueueUserWorkItem(delegate
                {
                    bool stopped;
                    int? launcherExit = null;
                    Action<int> recordExit = delegate(int code) { launcherExit = code; };
                    if (!hadRunningLauncher)
                    {
                        // Old launcher was already stopped. Give the freshly spawned launcher
                        // time to run startup applyPending before sending "stop" / closing stdin.
                        if (targetLauncher == null)
                        {
                            stopped = false;
                        }
                        else
                        {
                            DateTime waitDeadline = DateTime.UtcNow.AddSeconds(30);
                            while (!targetLauncher.HasExited && DateTime.UtcNow < waitDeadline)
                            {
                                string cur = null;
                                try { cur = Desktop.Current(root); } catch (Exception) { }
                                if (cur != null && cur != before) break;
                                if (updateApplying || dshUrl != null) break;
                                if (!File.Exists(Path.Combine(root, "desktop-pending", "release.json"))) break;
                                Thread.Sleep(150);
                            }
                            stopped = StopLauncher(120, 300, 1800, recordExit);
                        }
                    }
                    else
                    {
                        // Keep the progress window open: applyPending reports stages over stdout while stopping.
                        // Idle/max must stay wide: extract/copy may report a stage only once without heartbeat.
                        stopped = StopLauncher(120, 300, 1800, recordExit);
                    }
                    Post(delegate
                    {
                        busy = false;
                        if (exiting) { restarting = false; CloseUpdateProgress(); return; }
                        string after;
                        if (!ReadUpdateVersion(out after)) return;
                        if (stopped && after != before)
                        {
                            Log("update installed " + before + " -> " + after);
                            ShowOrUpdateProgress(Desktop.T("更新完成，正在启动新版本…", "Update complete; launching new version..."));
                            // Continue from the new version's tray (new menu, runtime and icon).
                            string next = Path.Combine(root, "versions", after, "auriga", "tray", "AurigaDesktop.exe");
                            if (File.Exists(next))
                            {
                                exiting = true;
                                UpdateMenu();
                                try
                                {
                                    Process.Start(new ProcessStartInfo(next, "/restarted /updated") { UseShellExecute = false });
                                }
                                catch (Exception e)
                                {
                                    Log("failed to start updated tray: " + e.Message);
                                    CloseUpdateProgress();
                                    restarting = false;
                                    exiting = false;
                                    restartRequired = false;
                                    RefreshInfo();
                                    StartLauncher();
                                    MessageBox.Show(Desktop.T("新版本已安装，但无法自动启动托盘程序。请从开始菜单重新打开 " + Desktop.Brand + "。", "The new version was installed, but the tray could not start automatically. Please open " + Desktop.Brand + " from the Start Menu."),
                                        Desktop.Brand, MessageBoxButtons.OK, MessageBoxIcon.Warning);
                                    UpdateMenu();
                                    return;
                                }
                                Quit();
                                return;
                            }
                            CloseUpdateProgress();
                            restarting = false;
                            restartRequired = false;
                            RefreshInfo();
                            openWhenReady = true;
                            StartLauncher();
                            icon.ShowBalloonTip(6000, Desktop.Brand, Desktop.T("已更新到 " + Desktop.Str(info, "version") + "。", "Updated to " + Desktop.Str(info, "version") + "."), ToolTipIcon.Info);
                        }
                        else
                        {
                            CloseUpdateProgress();
                            restarting = false;
                            RefreshInfo();
                            if (stopped) StartLauncher();
                            var updateObj = Desktop.Obj(info, "update");
                            var failObj = Desktop.Obj(updateObj, "failure");
                            string failStage = Desktop.Str(failObj, "stage") ?? Desktop.Str(updateObj, "stage") ?? "apply";
                            string failCode = Desktop.Str(failObj, "code") ?? (stopped ? "updateFailed" : "timeout");
                            string logsDir = Desktop.Str(info, "logs") ?? root;
                            string reason = UpdateFailureReason(after != before, stopped, dshStopTimedOut, launcherExit, failStage, failCode, logsDir);
                            MessageBox.Show(reason, Desktop.Brand, MessageBoxButtons.OK, MessageBoxIcon.Warning);
                        }
                        UpdateMenu();
                    });
                });
            });
        });
    }

    void ToggleAutostart()
    {
        Desktop.ShellChange(delegate
        {
            string name = Desktop.RegistryName(root);
            using (var registration = Registry.CurrentUser.OpenSubKey(Registration + name))
            {
                if (registration == null || !Desktop.SamePath(registration.GetValue("InstallLocation") as string, root)) return;
                using (var key = Registry.CurrentUser.CreateSubKey("Software\\Microsoft\\Windows\\CurrentVersion\\Run"))
                {
                    var command = key.GetValue(name) as string;
                    if (Desktop.OwnsStartup(root, command)) key.DeleteValue(name, false);
                    else if (command == null) key.SetValue(name, Desktop.StartupCommand(root));
                    else return;
                    autostartItem.Checked = command == null;
                }
            }
        });
    }

    void ToggleAutoCheck()
    {
        bool enable = !autoCheckItem.Checked;
        string error;
        var result = Desktop.RunJson(root, "update configure --root " + Desktop.Quote(root) + " --enabled " + (enable ? "true" : "false"), out error);
        if (result == null)
        {
            MessageBox.Show(Desktop.T("无法修改：当前版本低于平台要求的最低版本时必须保持更新检查。", "Cannot change: update checks must remain enabled when the current version is below the platform minimum."), Desktop.Brand, MessageBoxButtons.OK, MessageBoxIcon.Information);
            return;
        }
        updateEnabled = Desktop.Flag(result, "enabled");
        autoCheckItem.Checked = updateEnabled;
    }

    void ResetPython()
    {
        if (busy || restarting) return;
        if (MessageBox.Show(Desktop.T("将停止 Auriga，删除个人安装的 Python 包并重建环境。索引设置会保留。是否继续？", "This will stop Auriga, remove personally installed Python packages, and rebuild the environment. Index settings are preserved. Continue?"), Desktop.Brand,
            MessageBoxButtons.YesNo, MessageBoxIcon.Warning) != DialogResult.Yes) return;
        bool wasRunning = launcher != null && !launcher.HasExited;
        busy = true;
        restarting = true;
        UpdateMenu();
        ThreadPool.QueueUserWorkItem(delegate
        {
            string error = null;
            string failureReason = "python_user.reset_failed";
            Dictionary<string, object> result = null;
            try
            {
                if (!StopLauncher(20, 10, 45)) failureReason = "python_user.stop_failed";
                else
                {
                    result = Desktop.RunJson(root, "python reset --root " + Desktop.Quote(root), out error, StartUpdateWorker);
                    failureReason = Desktop.PythonFailureReason(error);
                }
            }
            catch (Exception) { failureReason = "python_user.tray_failed"; }
            Post(delegate
            {
                busy = false;
                restarting = false;
                if (result == null) Log("Python reset failed [" + failureReason + "]");
                if (exiting) return;
                RefreshInfo();
                if (wasRunning) StartLauncher();
                MessageBox.Show(result != null ? Desktop.T("个人 Python 环境已重置。", "Personal Python environment has been reset.") : Desktop.T("重置失败，请检查日志后重试。", "Reset failed. Check the logs and try again."), Desktop.Brand,
                    MessageBoxButtons.OK, result != null ? MessageBoxIcon.Information : MessageBoxIcon.Warning);
            });
        });
    }

    void ToggleAutoDownload()
    {
        bool enable = !autoDownloadItem.Checked;
        string error;
        var result = Desktop.RunJson(root, "update configure --root " + Desktop.Quote(root) + " --auto-download " + (enable ? "true" : "false"), out error);
        if (result == null)
        {
            Log("autoDownload configure failed: " + error);
            MessageBox.Show(Desktop.T("修改自动下载设置失败，请稍后重试。", "Failed to change automatic download setting. Please try again later."), Desktop.Brand, MessageBoxButtons.OK, MessageBoxIcon.Warning);
            return;
        }
        bool saved = Desktop.Flag(result, "autoDownload");
        autoDownloadItem.Checked = saved;
        try
        {
            string file = Path.Combine(root, "desktop-tray.json");
            File.WriteAllText(file + ".tmp", Desktop.Json.Serialize(new Dictionary<string, object> { { "autoDownload", saved } }), new UTF8Encoding(false));
            if (File.Exists(file)) File.Delete(file);
            File.Move(file + ".tmp", file);
        }
        catch (Exception) { }
    }

    void RefreshPlatformOrigin()
    {
        var binding = Desktop.ReadJson(Path.Combine(root, "desktop-origin.json"));
        displayedOrigin = Desktop.Str(binding, "origin");
        originItem.Text = Desktop.T("平台地址：", "Platform URL: ")
            + (displayedOrigin ?? Desktop.T("未配置", "Not configured"))
            + (displayedOrigin != null ? Desktop.T("（点击复制）", " (click to copy)") : "");
        originItem.Enabled = displayedOrigin != null;
    }

    void CopyOrigin()
    {
        if (displayedOrigin != null) Clipboard.SetText(displayedOrigin);
    }

    void OpenLogs()
    {
        string logs = Desktop.Str(info, "logs");
        if (logs != null) { Directory.CreateDirectory(logs); Desktop.Open(logs); }
    }

    void DiagnoseStartup()
    {
        if (busy || restarting) return;
        busy = true;
        UpdateMenu();
        ThreadPool.QueueUserWorkItem(delegate
        {
            Dictionary<string, object> result = null;
            try
            {
                string error;
                result = Desktop.RunJson(root, "diagnostics startup --root " + Desktop.Quote(root), out error);
            }
            catch (Exception) { Log("Startup diagnostics could not start"); }
            Post(delegate
            {
                busy = false;
                if (exiting) return;
                UpdateMenu();
                var core = Desktop.Str(result, "core");
                var profile = Desktop.Str(result, "profile");
                var message = core == "ready"
                    ? (profile == "invalid"
                        ? Desktop.T("内置核心可以启动。业务插件配置损坏，请保留用户数据并查看日志。", "Bundled core is ready, but business plugin configuration is damaged. Keep user data and inspect logs.")
                        : Desktop.T("内置核心可以启动，业务插件清单可读取。", "Bundled core is ready and the business plugin manifest is readable."))
                    : Desktop.T("客户端核心校验或启动失败。请保留用户数据，使用同版本签名安装包离线修复。", "Client core verification or startup failed. Keep user data and repair offline with the signed installer of the same version.");
                MessageBox.Show(message, Desktop.Brand, MessageBoxButtons.OK,
                    core == "ready" && profile == "readable" ? MessageBoxIcon.Information : MessageBoxIcon.Warning);
            });
        });
    }

    void About()
    {
        Desktop.RefreshLocale(root);
        RefreshInfo();
        var c = Desktop.Obj(info, "components");
        string text = Desktop.Brand
            + Desktop.T("\n\n版本：", "\n\nVersion: ") + Desktop.Str(info, "version")
            + Desktop.T("\n包标识：", "\nPackage ID: ") + Desktop.Str(info, "packageId")
            + "\n\nDSH: " + Desktop.Str(c, "dsh") + "\nNode.js: " + Desktop.Str(c, "node")
            + Desktop.T("\nAuriga 插件：", "\nAuriga plugin: ") + Desktop.Str(c, "plugin") + "\npnpm: " + Desktop.Str(c, "pnpm")
            + Desktop.T("\n\n安装位置：", "\nInstall location: ") + root
            + Desktop.T("\n数据目录：", "\nData directory: ") + Desktop.Str(info, "dataHome")
            + Desktop.T("\n\n基于开源 DSH（MIT），非 DeepSeek 官方产品。", "\n\nBuilt on open-source DSH (MIT). Not an official DeepSeek product.");
        MessageBox.Show(text, Desktop.T("关于 " + Desktop.Brand, "About " + Desktop.Brand), MessageBoxButtons.OK, MessageBoxIcon.Information);
    }

    public void ExitApp()
    {
        if (exiting) return;
        exiting = true;
        UpdateMenu();
        ShowOrUpdateProgress(
            updateApplying || restarting ? Desktop.T("正在退出（等待更新步骤结束）…", "Exiting (waiting for update step to finish)...") : Desktop.T("正在退出 Auriga…", "Exiting Auriga..."),
            Desktop.T("正在退出", "Exiting"));
        // Normal exit must not wait minutes for a graceful stop; force after a short grace.
        // Updates still get a longer window so an in-flight apply can finish or roll back cleanly.
        int stopSeconds = updateApplying || restarting ? 60 : 15;
        int idleUpdateSeconds = updateApplying || restarting ? 60 : 10;
        int maxTotalSeconds = updateApplying || restarting ? 180 : 30;
        ThreadPool.QueueUserWorkItem(delegate
        {
            StopUpdateWorker();
            StopLauncher(stopSeconds, idleUpdateSeconds, maxTotalSeconds);
            Post(Quit);
        });
    }

    public void ShowRequested() { OpenAuriga(); }

    void OnUserPreferenceChanged(object sender, UserPreferenceChangedEventArgs args)
    {
        Post(delegate
        {
            if (exiting || ui.IsDisposed ||
                (DesktopShortcut.DarkShell() == darkShell && DesktopShortcut.DarkApps() == darkApps)) return;
            ApplyTrayIcon();
        });
    }

    void ApplyTrayIcon()
    {
        if (exiting || ui.IsDisposed) return;
        bool dark = DesktopShortcut.DarkShell();
        bool apps = DesktopShortcut.DarkApps();
        Icon next = Desktop.TrayIcon(dark);
        Icon prev = trayIcon;
        trayIcon = next;
        icon.Icon = next;
        if (prev != null && (dark != darkShell || apps != darkApps)) StartShellRefreshThread(info, true);
        darkShell = dark;
        darkApps = apps;
        if (prev != null) { try { prev.Dispose(); } catch (Exception) { } }
    }

    void Quit()
    {
        SystemEvents.UserPreferenceChanged -= OnUserPreferenceChanged;
        if (displaySettingsChanged != null)
        {
            SystemEvents.DisplaySettingsChanged -= displaySettingsChanged;
            displaySettingsChanged = null;
        }
        CloseDownloadProgress();
        CloseUpdateProgress();
        checkTimer.Stop();
        pendingTimer.Stop();
        icon.Visible = false;
        icon.Dispose();
        if (trayIcon != null)
        {
            try { trayIcon.Dispose(); } catch (Exception) { }
            trayIcon = null;
        }
        ExitThread();
    }

    public void AnnounceUpdated()
    {
        icon.ShowBalloonTip(6000, Desktop.Brand, Desktop.T("已更新到 " + Desktop.Str(info, "version") + "。", "Updated to " + Desktop.Str(info, "version") + "."), ToolTipIcon.Info);
    }
}

sealed class ProgressForm : Form
{
    readonly Label label = new Label { Left = 20, Top = 18, Width = 380, Height = 48 };
    readonly ProgressBar bar = new ProgressBar { Left = 20, Top = 72, Width = 380, Height = 18, Style = ProgressBarStyle.Marquee };
    readonly Button cancel = new Button { Left = 310, Top = 104, Width = 90 };
    bool readyShown;
    Button applyButton;
    Button laterButton;
    Action readyRestart;
    public event EventHandler Cancelled;
    public bool WasCancelled { get; private set; }

    public ProgressForm(string title, string text, bool cancellable, bool roomForActions = false)
    {
        Text = title;
        Icon = Desktop.AppIcon();
        AutoScaleMode = AutoScaleMode.Dpi;
        ClientSize = new Size(420, cancellable || roomForActions ? 142 : 108);
        FormBorderStyle = FormBorderStyle.FixedDialog;
        MaximizeBox = false; MinimizeBox = false; ControlBox = false;
        StartPosition = FormStartPosition.CenterScreen;
        ShowInTaskbar = true;
        TopMost = true;
        Font = new Font("Microsoft YaHei UI", 9);
        label.Text = text;
        cancel.Text = Desktop.T("取消", "Cancel");
        Controls.Add(label); Controls.Add(bar);
        if (cancellable)
        {
            cancel.Click += delegate { WasCancelled = true; cancel.Enabled = false; label.Text = Desktop.T("正在取消…（已下载部分保留，下次可续传）", "Cancelling... (downloaded bytes are kept to resume next time)"); if (Cancelled != null) Cancelled(this, EventArgs.Empty); };
            Controls.Add(cancel);
        }
    }

    public void ShowReady(string version, Action restart)
    {
        Text = Desktop.T("更新已准备就绪", "Update Ready");
        label.Text = Desktop.T(
            (string.IsNullOrEmpty(version) ? "新版本" : "新版本 " + version)
                + " 已准备就绪。重启 Auriga 后生效。\n也可稍后从托盘菜单重启。",
            (string.IsNullOrEmpty(version) ? "The new version" : "Version " + version)
                + " is ready. Restart Auriga to apply.\nYou can also restart later from the tray menu.");
        readyRestart = restart;
        if (readyShown) return;
        readyShown = true;
        bar.Style = ProgressBarStyle.Continuous;
        bar.Visible = false;
        cancel.Visible = false;
        ControlBox = true;
        laterButton = new Button { Text = Desktop.T("稍后", "Later"), Left = 310, Top = 104, Width = 90, DialogResult = DialogResult.Cancel };
        applyButton = new Button { Text = Desktop.T("立即重启", "Restart Now"), Left = 196, Top = 104, Width = 104 };
        laterButton.Click += delegate { Close(); };
        applyButton.Click += delegate { if (readyRestart != null) readyRestart(); };
        Controls.AddRange(new Control[] { applyButton, laterButton });
        CancelButton = laterButton;
        ActiveControl = laterButton;
    }

    public void Report(string text, int percent)
    {
        if (IsDisposed) return;
        label.Text = text;
        if (percent < 0) bar.Style = ProgressBarStyle.Marquee;
        else { bar.Style = ProgressBarStyle.Continuous; bar.Value = Math.Max(0, Math.Min(100, percent)); }
    }
}

sealed class UninstallForm : Form
{
    readonly string root;
    readonly Label title = new Label { Left = 24, Top = 18, Width = 440, Height = 30, Font = new Font("Microsoft YaHei UI", 13) };
    readonly Label text = new Label { Left = 24, Top = 54, Width = 440, Height = 68 };
    readonly CheckBox purge = new CheckBox { Left = 24, Top = 128, Width = 440 };
    readonly ProgressBar bar = new ProgressBar { Left = 24, Top = 160, Width = 440, Height = 18, Visible = false };
    readonly Button go = new Button { Left = 274, Top = 196, Width = 90 };
    readonly Button close = new Button { Left = 374, Top = 196, Width = 90 };
    bool uninstalling;
    public int Result;

    public UninstallForm(string root)
    {
        this.root = root;
        Desktop.RefreshLocale(root);
        Text = Desktop.T("卸载 " + Desktop.Brand, "Uninstall " + Desktop.Brand);
        Icon = Desktop.AppIcon();
        AutoScaleDimensions = new SizeF(96F, 96F);
        AutoScaleMode = AutoScaleMode.Dpi;
        ClientSize = new Size(490, 236);
        FormBorderStyle = FormBorderStyle.FixedDialog;
        MaximizeBox = false; MinimizeBox = false;
        StartPosition = FormStartPosition.CenterScreen;
        Font = new Font("Microsoft YaHei UI", 9);
        title.Text = Desktop.T("卸载 " + Desktop.Brand, "Uninstall " + Desktop.Brand);
        text.Text = Desktop.T(
            "将从此电脑删除 " + Desktop.Brand + "（安装位置：" + root + "）。\n默认保留用户数据，重新安装后可继续使用。",
            "This will remove " + Desktop.Brand + " from this computer (location: " + root + ").\nUser data is kept by default so you can reuse it if you reinstall.");
        purge.Text = Desktop.T("同时删除用户数据（配置、会话和登录信息）", "Also remove user data (settings, sessions, and sign-in state)");
        go.Text = Desktop.T("卸载", "Uninstall");
        close.Text = Desktop.T("取消", "Cancel");
        go.Click += delegate { Run(); };
        close.Click += delegate { Close(); };
        FormClosing += delegate (object sender, FormClosingEventArgs e) { e.Cancel = uninstalling; };
        Controls.AddRange(new Control[] { title, text, purge, bar, go, close });
        AcceptButton = go; CancelButton = close;
    }

    void Step(string message, int percent)
    {
        text.Text = message;
        bar.Value = percent;
        Refresh();
    }

    void Run()
    {
        uninstalling = true;
        go.Enabled = false; close.Enabled = false; purge.Enabled = false; bar.Visible = true;
        bool purgeData = purge.Checked;
        Step(Desktop.T("正在退出 " + Desktop.Brand + "…", "Stopping " + Desktop.Brand + "..."), 10);
        if (!Program.StopRunning(root, 300))
        {
            uninstalling = false;
            Result = 1;
            Step(Desktop.T("无法退出正在运行的 " + Desktop.Brand + "。请先从托盘菜单退出后重试。", "Could not stop the running " + Desktop.Brand + ". Exit it from the tray menu and try again."), 10);
            close.Enabled = true; close.Text = Desktop.T("关闭", "Close");
            return;
        }
        Step(Desktop.T("正在删除程序文件、快捷方式和应用登记…", "Removing program files, shortcuts, and registration..."), 40);
        bar.Style = ProgressBarStyle.Marquee;
        int code = -1;
        bool dataKept = true;
        string script = Path.Combine(root, "bin", "uninstall.ps1");
        var thread = new Thread(() =>
        {
            try
            {
                var start = new ProcessStartInfo(Path.Combine(Desktop.NativeSystemDirectory(true), "WindowsPowerShell", "v1.0", "powershell.exe"),
                    "-NoProfile -ExecutionPolicy Bypass -File " + Desktop.Quote(script) + " -Quiet -ReportResult" + (purgeData ? " -PurgeData" : ""))
                { UseShellExecute = false, CreateNoWindow = true, WorkingDirectory = Path.GetTempPath(), RedirectStandardOutput = true };
                using (var p = Process.Start(start))
                {
                    for (string line; (line = p.StandardOutput.ReadLine()) != null;)
                        if (line.StartsWith("{")) dataKept = Desktop.Flag(Desktop.Json.Deserialize<Dictionary<string, object>>(line), "dataKept");
                    p.WaitForExit(); code = p.ExitCode;
                }
            }
            catch (Exception) { code = -1; }
        });
        thread.Start();
        while (thread.IsAlive) { Application.DoEvents(); Thread.Sleep(100); }
        bar.Style = ProgressBarStyle.Continuous;
        if (code == 0 || code == 3010)
        {
            Result = code;
            string done = !dataKept ? Desktop.T("已卸载。该安装独占的用户数据已删除。", "Uninstalled. User data owned by this installation was removed.")
                : purgeData ? Desktop.T("已卸载。无法确认数据目录独占或部分数据仍在使用，未完成数据删除。", "Uninstalled. Could not confirm exclusive ownership or some data is in use, so user data was kept.")
                : Desktop.T("已卸载。用户数据已保留，重新安装后可继续使用。", "Uninstalled. User data was preserved and will be reused if you reinstall.");
            if (code == 3010) done += Desktop.T("\n仍被占用的文件会在下次登录 Windows 时清理。", "\nFiles still in use will be cleaned up at next Windows sign-in.");
            Step(done, 100);
        }
        else
        {
            Result = 1;
            Step(Desktop.T("卸载未完成（代码 " + code + "）。请关闭所有 " + Desktop.Brand + " 窗口后重试。", "Uninstall did not complete (code " + code + "). Close all " + Desktop.Brand + " windows and try again."), bar.Value);
        }
        uninstalling = false;
        close.Text = Desktop.T("完成", "Finish"); close.Enabled = true;
    }
}

static class Program
{
    /// Ask the tray of this root to exit (it stops DSH); wait until its instance lock is free.
    public static bool StopRunning(string root, int seconds)
    {
        string key = Desktop.Key(root);
        EventWaitHandle exit;
        if (EventWaitHandle.TryOpenExisting(key + "-exit", out exit)) using (exit) exit.Set();
        DateTime until = DateTime.UtcNow.AddSeconds(seconds);
        while (DateTime.UtcNow < until)
        {
            bool created;
            using (var mutex = new Mutex(false, key, out created))
            {
                bool owned;
                try { owned = mutex.WaitOne(0); } catch (AbandonedMutexException) { owned = true; }
                if (owned) { mutex.ReleaseMutex(); break; }
            }
            Thread.Sleep(250);
        }
        if (DateTime.UtcNow >= until) return false;
        // The installer core checks the legacy session and writer identities.
        return true;
    }

    static string RootFromExe()
    {
        // <root>\versions\<id>\auriga\tray\AurigaDesktop.exe
        string dir = Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location);
        return Path.GetFullPath(Path.Combine(dir, "..", "..", "..", ".."));
    }

    [STAThread]
    static int Main(string[] args)
    {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        if (args.Length == 2 && args[0].Equals("/stop", StringComparison.OrdinalIgnoreCase))
            return StopRunning(Path.GetFullPath(args[1]), 300) ? 0 : 1;
        int u = Array.FindIndex(args, a => a.Equals("/uninstall", StringComparison.OrdinalIgnoreCase));
        if (u >= 0)
        {
            string target = u + 1 < args.Length ? Path.GetFullPath(args[u + 1]) : RootFromExe();
            if (!File.Exists(Path.Combine(target, ".auriga-desktop-install"))) return 2;
            using (var form = new UninstallForm(target)) { Application.Run(form); return form.Result; }
        }
        string root = RootFromExe();
        if (!File.Exists(Path.Combine(root, ".auriga-desktop-install")) || !File.Exists(Path.Combine(root, "current.txt")))
        {
            MessageBox.Show(Desktop.T("未找到 " + Desktop.Brand + " 安装。", Desktop.Brand + " installation not found."), Desktop.Brand, MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 2;
        }
        bool restarted = Array.Exists(args, a => a.Equals("/restarted", StringComparison.OrdinalIgnoreCase));
        bool autostart = Array.Exists(args, a => a.Equals("/autostart", StringComparison.OrdinalIgnoreCase));
        string key = Desktop.Key(root);
        bool created;
        using (var mutex = new Mutex(false, key, out created))
        {
            bool owned;
            try { owned = mutex.WaitOne(restarted ? 30000 : 0); }
            catch (AbandonedMutexException) { owned = true; }
            if (!owned)
            {
                // Second start: hand the "open" request to the running tray and leave.
                EventWaitHandle show;
                if (!autostart && !restarted && EventWaitHandle.TryOpenExisting(key + "-show", out show)) using (show) show.Set();
                return 0;
            }
            using (var show = new EventWaitHandle(false, EventResetMode.AutoReset, key + "-show"))
            using (var exit = new EventWaitHandle(false, EventResetMode.ManualReset, key + "-exit"))
            {
                var app = new TrayApp(root, autostart);
                if (Array.Exists(args, a => a.Equals("/updated", StringComparison.OrdinalIgnoreCase))) app.AnnounceUpdated();
                var watcher = new Thread(() =>
                {
                    var handles = new WaitHandle[] { show, exit };
                    for (;;)
                    {
                        int which = WaitHandle.WaitAny(handles);
                        if (which == 0) app.Post(app.ShowRequested);
                        else { app.Post(app.ExitApp); return; }
                    }
                }) { IsBackground = true };
                watcher.Start();
                Application.Run(app);
                mutex.ReleaseMutex();
            }
        }
        return 0;
    }
}
