// Lightweight native Win32 helper for Auriga Desktop installer & launcher.
// Replaces repeated PowerShell/WMI cold starts (~0.5-1.5s each) with direct
// Win32 / .NET API calls (~10-20ms each). Compiled with Windows' built-in
// .NET Framework 4 csc.exe (zero external dependencies).
using System;
using System.Collections;
using System.Collections.Generic;
using System.IO;
using System.Management;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;

static class WinHelper
{
    static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = 33554432 };

    const int ERROR_NO_MORE_FILES = 18;
    const uint DRIVE_FIXED = 3;
    const uint DRIVE_REMOTE = 4;
    const uint INVALID_FILE_ATTRIBUTES = 0xFFFFFFFF;
    const uint FILE_ATTRIBUTE_REPARSE_POINT = 0x400;
    const uint FILE_FLAG_BACKUP_SEMANTICS = 0x02000000;
    const uint FILE_SHARE_READ = 1;
    const uint FILE_SHARE_WRITE = 2;
    const uint FILE_SHARE_DELETE = 4;
    const uint OPEN_EXISTING = 3;
    const uint VOLUME_NAME_DOS = 0x0;
    const uint TH32CS_SNAPPROCESS = 0x00000002;
    const uint PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern uint GetDriveTypeW(string lpRootPathName);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool GetVolumeInformationW(
        string lpRootPathName,
        StringBuilder lpVolumeNameBuffer, int nVolumeNameSize,
        out uint lpVolumeSerialNumber,
        out uint lpMaximumComponentLength,
        out uint lpFileSystemFlags,
        StringBuilder lpFileSystemNameBuffer, int nFileSystemNameSize);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern uint GetFileAttributesW(string lpFileName);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern IntPtr CreateFileW(
        string lpFileName,
        uint dwDesiredAccess,
        uint dwShareMode,
        IntPtr lpSecurityAttributes,
        uint dwCreationDisposition,
        uint dwFlagsAndAttributes,
        IntPtr hTemplateFile);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern uint GetFinalPathNameByHandleW(
        IntPtr hFile,
        StringBuilder lpszFilePath,
        uint cchFilePath,
        uint dwFlags);

    [DllImport("kernel32.dll")]
    static extern ulong GetTickCount64();

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern IntPtr CreateToolhelp32Snapshot(uint dwFlags, uint th32ProcessID);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool Process32FirstW(IntPtr hSnapshot, ref PROCESSENTRY32W lppe);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool Process32NextW(IntPtr hSnapshot, ref PROCESSENTRY32W lppe);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern IntPtr OpenProcess(uint dwDesiredAccess, bool bInheritHandle, uint dwProcessId);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool GetProcessTimes(IntPtr hProcess, out long creation, out long exit, out long kernel, out long user);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool QueryFullProcessImageNameW(IntPtr hProcess, uint dwFlags, StringBuilder lpExeName, ref int lpdwSize);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool CloseHandle(IntPtr hObject);

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct PROCESSENTRY32W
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

    static void RefreshLinks(string root, List<string> owned)
    {
        object raw = null;
        try
        {
            string path = Path.Combine(root, "shell.json");
            if (File.Exists(path))
            {
                var shell = Json.Deserialize<Dictionary<string, object>>(File.ReadAllText(path, Encoding.UTF8));
                if (shell != null) shell.TryGetValue("shortcuts", out raw);
            }
        }
        catch (Exception) { /* Still check the standard per-user locations. */ }
        var links = Auriga.Windows.DesktopShortcut.RecordedLinks(raw);
        Auriga.Windows.DesktopShortcut.RefreshIcons(root, links, Console.Error.WriteLine, owned);
    }

    // Like shortcut-save, invoked within the installer's shell integration
    // section. Report verified links so a lost inventory can be reconstructed.
    static int IntegrateShortcutIcons(string root, string menu, string desktop)
    {
        Environment.SetEnvironmentVariable("AURIGA_START_MENU_DIR", menu);
        Environment.SetEnvironmentVariable("AURIGA_DESKTOP_DIR", desktop);
        var owned = new List<string>();
        RefreshLinks(root, owned);
        // CLM may not be able to select UTF-8 for native stdout.
        string result = Json.Serialize(new { shortcuts = owned });
        Console.WriteLine(System.Text.RegularExpressions.Regex.Replace(result,
            @"[^\u0000-\u007F]", m => "\\u" + ((int)m.Value[0]).ToString("x4")));
        return 0;
    }

    // Repair existing links even when an in-app upgrade has not restarted
    // the tray. A busy shell is handled by its next normal refresh.
    static int RefreshShortcutIcons(string root)
    {
        string sid = WindowsIdentity.GetCurrent().User.Value;
        using (var mutex = new Mutex(false, "Global\\AurigaDesktop-ShellIntegration-" + sid))
        {
            bool held;
            try { held = mutex.WaitOne(0); } catch (AbandonedMutexException) { held = true; }
            if (!held) return 0;
            try
            {
                RefreshLinks(root, null);
                return 0;
            }
            finally { mutex.ReleaseMutex(); }
        }
    }

    [STAThread]
    static int Main(string[] args)
    {
        AppContext.SetSwitch("Switch.System.IO.UseLegacyPathHandling", false);
        AppContext.SetSwitch("Switch.System.IO.BlockLongPaths", false);
        Console.OutputEncoding = new UTF8Encoding(false);
        if (args.Length == 0)
        {
            Console.Error.WriteLine("usage: auriga-win-helper.exe <ntfs-check|boot-id|proc-list|proc-info|protect-python|grant-modify|startup-probe|shortcut-get|shortcut-save|shortcut-icon|shortcut-refresh|shortcut-integrate|shortcut-get-icon|list-zip|extract-zip> ...");
            return 2;
        }
        try
        {
            switch (args[0])
            {
                case "ntfs-check":
                    if (args.Length < 2) return 2;
                    return NtfsCheck(args[1]);
                case "boot-id":
                    return BootId();
                case "proc-list":
                    return ProcList();
                case "proc-info":
                    if (args.Length < 2) return 2;
                    uint pid;
                    if (!uint.TryParse(args[1], out pid) || pid < 1) return 2;
                    return ProcInfo(pid);
                case "protect-python":
                    if (args.Length < 3) return 2;
                    return ProtectPython(args[1], args[2]);
                case "grant-modify":
                    if (args.Length < 2) return 2;
                    return GrantModify(args[1]);
                case "startup-probe":
                    if (args.Length < 2) return 2;
                    return StartupProbe(args[1]);
                case "shortcut-get":
                    if (args.Length < 2) return 2;
                    Console.WriteLine(Auriga.Windows.DesktopShortcut.GetTarget(args[1]));
                    return 0;
                case "shortcut-save":
                    if (args.Length < 5) return 2;
                    Auriga.Windows.DesktopShortcut.Save(args[1], args[2], args[3], args[4], args.Length >= 6 ? args[5] : "");
                    return 0;
                case "shortcut-refresh":
                    if (args.Length != 2 || !Path.IsPathRooted(args[1])) return 2;
                    return RefreshShortcutIcons(Path.GetFullPath(args[1]));
                case "shortcut-integrate":
                    if (args.Length < 3 || args.Length > 4 || !Path.IsPathRooted(args[1]) ||
                        !Path.IsPathRooted(args[2]) || (args.Length == 4 && !string.IsNullOrEmpty(args[3]) && !Path.IsPathRooted(args[3]))) return 2;
                    return IntegrateShortcutIcons(Path.GetFullPath(args[1]), args[2], args.Length == 4 ? args[3] : null);
                case "shortcut-icon":
                    if (args.Length < 2) return 2;
                    Console.WriteLine(Path.GetFileName(args.Length >= 3 && args[2] == "apps"
                        ? Auriga.Windows.DesktopShortcut.CacheAppIcon(args[1])
                        : Auriga.Windows.DesktopShortcut.CacheIcon(args[1])));
                    return 0;
                case "shortcut-get-icon":
                    if (args.Length < 2) return 2;
                    Console.WriteLine(Auriga.Windows.DesktopShortcut.GetIcon(args[1]));
                    return 0;
                case "list-zip":
                    if (args.Length < 2) return 2;
                    return ListZip(args[1]);
                case "extract-zip":
                    if (args.Length < 3) return 2;
                    {
                        var excludePrefixes = new List<string>();
                        for (int i = 3; i < args.Length; i++)
                        {
                            if (!string.Equals(args[i], "--exclude", StringComparison.Ordinal))
                                return 2;
                            if (i + 1 >= args.Length) return 2;
                            string prefix = NormalizeExcludePrefix(args[++i]);
                            if (prefix.Length == 0) return 2;
                            excludePrefixes.Add(prefix);
                        }
                        return ExtractZip(args[1], args[2], excludePrefixes);
                    }
                default:
                    Console.Error.WriteLine("unknown command: " + args[0]);
                    return 2;
            }
        }
        catch (Exception ex)
        {
            Console.Error.WriteLine(ex.Message);
            return 1;
        }
    }

    static string LongPath(string path)
    {
        string full = Path.GetFullPath(path);
        if (full.StartsWith("\\\\?\\")) return full;
        return full.StartsWith("\\\\") ? "\\\\?\\UNC\\" + full.Substring(2) : "\\\\?\\" + full;
    }

    static string ResolveFinalPath(string path)
    {
        IntPtr handle = CreateFileW(
            LongPath(path),
            0,
            FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
            IntPtr.Zero,
            OPEN_EXISTING,
            FILE_FLAG_BACKUP_SEMANTICS,
            IntPtr.Zero);
        if (handle == IntPtr.Zero || handle == new IntPtr(-1)) return null;
        try
        {
            var buf = new StringBuilder(1024);
            uint len = GetFinalPathNameByHandleW(handle, buf, (uint)buf.Capacity, VOLUME_NAME_DOS);
            if (len == 0) return null;
            if (len >= buf.Capacity)
            {
                buf = new StringBuilder((int)len + 1);
                len = GetFinalPathNameByHandleW(handle, buf, (uint)buf.Capacity, VOLUME_NAME_DOS);
                if (len == 0 || len >= buf.Capacity) return null;
            }
            return buf.ToString(0, (int)len);
        }
        finally
        {
            CloseHandle(handle);
        }
    }

    static bool IsLocalFixedFinalPath(string finalPath)
    {
        if (string.IsNullOrEmpty(finalPath)) return false;
        if (finalPath.StartsWith("\\\\?\\UNC\\", StringComparison.OrdinalIgnoreCase)) return false;
        string normalized = finalPath.StartsWith("\\\\?\\", StringComparison.Ordinal) ? finalPath.Substring(4) : finalPath;
        if (normalized.StartsWith("\\\\", StringComparison.Ordinal)) return false;
        if (normalized.Length < 3 || normalized[1] != ':' || normalized[2] != '\\') return false;
        return GetDriveTypeW(normalized.Substring(0, 3)) == DRIVE_FIXED;
    }

    static bool IsStandardSystemRedirectDir(string path)
    {
        string trimmed = path.TrimEnd('\\', '/');
        string systemDrive = Environment.GetEnvironmentVariable("SystemDrive");
        if (string.IsNullOrEmpty(systemDrive)) systemDrive = "C:";
        return trimmed.Equals(systemDrive + "\\Users", StringComparison.OrdinalIgnoreCase)
            || trimmed.Equals(systemDrive + "\\ProgramData", StringComparison.OrdinalIgnoreCase);
    }

    static Dictionary<string, object> CheckNtfsData(string path)
    {
        if (string.IsNullOrEmpty(path) || path.StartsWith("\\\\", StringComparison.Ordinal) || path.StartsWith("//", StringComparison.Ordinal))
            throw new ArgumentException("invalid local drive");
        string full = Path.GetFullPath(path);
        string root = Path.GetPathRoot(full);
        if (string.IsNullOrEmpty(root) || root.Length < 3 || root[1] != ':' || root[2] != '\\')
            throw new ArgumentException("invalid local drive");
        uint driveType = GetDriveTypeW(root);
        if (driveType == DRIVE_REMOTE)
            throw new ArgumentException("remote network drive rejected");
        var fsBuf = new StringBuilder(64);
        uint serial, maxComp, flags;
        string actualFs = "";
        if (GetVolumeInformationW(root, null, 0, out serial, out maxComp, out flags, fsBuf, fsBuf.Capacity))
            actualFs = fsBuf.ToString();
        // Treat ReFS on a local fixed volume as compatible with NTFS checks while exposing actualFs.
        string fs = (driveType == DRIVE_FIXED && actualFs.Equals("ReFS", StringComparison.OrdinalIgnoreCase))
            ? "NTFS"
            : actualFs;

        bool reparse = false;
        string reparsePath = null;
        string ancestorReparsePath = null;
        string tail = full.Substring(root.Length);
        string[] parts = tail.Split(new[] { '\\', '/' }, StringSplitOptions.RemoveEmptyEntries);
        string current = root;
        for (int i = 0; i < parts.Length; i++)
        {
            current = Path.Combine(current, parts[i]);
            bool isAncestor = i < parts.Length - 1;
            uint attr = GetFileAttributesW(LongPath(current));
            if (attr == INVALID_FILE_ATTRIBUTES)
            {
                int err = Marshal.GetLastWin32Error();
                if (err == 2 || err == 3) continue; // ERROR_FILE_NOT_FOUND / ERROR_PATH_NOT_FOUND
                if (isAncestor && (err == 5 || err == 32)) continue; // restricted enterprise ancestor dir
                throw new IOException("GetFileAttributesW failed (" + err + ") for " + current);
            }
            if ((attr & FILE_ATTRIBUTE_REPARSE_POINT) != 0)
            {
                string finalPath = ResolveFinalPath(current);
                bool localTarget = IsLocalFixedFinalPath(finalPath);
                if (localTarget && (isAncestor || IsStandardSystemRedirectDir(current)))
                {
                    if (ancestorReparsePath == null) ancestorReparsePath = current;
                    continue;
                }
                reparse = true;
                reparsePath = current;
                break;
            }
        }

        return new Dictionary<string, object>
        {
            { "type", (int)driveType },
            { "fs", fs },
            { "actualFs", actualFs },
            { "reparse", reparse },
            { "reparsePath", reparsePath },
            { "ancestorReparsePath", ancestorReparsePath },
        };
    }

    static int NtfsCheck(string path)
    {
        Console.WriteLine(Json.Serialize(CheckNtfsData(path)));
        return 0;
    }

    static string FallbackBootId()
    {
        ulong uptimeMs = GetTickCount64();
        DateTime approxBoot = DateTime.UtcNow.AddMilliseconds(-(double)uptimeMs);
        // Round to nearest 10-second boundary so consecutive calls produce a stable bootId
        // despite Windows system-clock / tick-count resolution jitter.
        long bucketTicks = 10L * TimeSpan.TicksPerSecond;
        long roundedTicks = ((approxBoot.Ticks + (bucketTicks / 2)) / bucketTicks) * bucketTicks;
        return new DateTime(roundedTicks, DateTimeKind.Utc).ToString("o");
    }

    static string QueryBootId()
    {
        // Query Win32_OperatingSystem.LastBootUpTime directly via WMI COM (no PowerShell
        // cold start) so the value is byte-identical to the plugin's host-lock bootId.
        // Fall back to GetTickCount64() when WMI is broken or access-denied on enterprise hosts.
        try
        {
            using (var searcher = new ManagementObjectSearcher("SELECT LastBootUpTime FROM Win32_OperatingSystem"))
            using (var results = searcher.Get())
            {
                foreach (ManagementBaseObject item in results)
                {
                    using (item)
                    {
                        object raw = item["LastBootUpTime"];
                        if (raw == null) continue;
                        DateTime boot = ManagementDateTimeConverter.ToDateTime(raw.ToString()).ToUniversalTime();
                        return boot.ToString("o");
                    }
                }
            }
        }
        catch (Exception)
        {
            // Fall through to Win32 GetTickCount64() fallback below.
        }
        return FallbackBootId();
    }

    static int BootId()
    {
        Console.WriteLine(QueryBootId());
        return 0;
    }

    static bool QueryProcessDetails(uint pid, out string createdAt, out string executable)
    {
        createdAt = null;
        executable = null;
        IntPtr handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid);
        if (handle == IntPtr.Zero) return false;
        try
        {
            long creation, exit, kernel, user;
            if (!GetProcessTimes(handle, out creation, out exit, out kernel, out user) || creation <= 0)
                return false;
            // Truncate 100ns ticks to microsecond boundary to match WMI CreationDate.
            creation = (creation / 10) * 10;
            createdAt = DateTime.FromFileTimeUtc(creation).ToString("o");
            var exeBuf = new StringBuilder(1024);
            int size = exeBuf.Capacity;
            if (QueryFullProcessImageNameW(handle, 0, exeBuf, ref size) && size > 0)
                executable = exeBuf.ToString(0, size);
            return true;
        }
        finally
        {
            CloseHandle(handle);
        }
    }

    static List<Dictionary<string, object>> QueryProcList()
    {
        IntPtr snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if (snap == IntPtr.Zero || snap == new IntPtr(-1))
            throw new InvalidOperationException("CreateToolhelp32Snapshot failed");
        var list = new List<Dictionary<string, object>>();
        try
        {
            var entry = new PROCESSENTRY32W();
            entry.dwSize = (uint)Marshal.SizeOf(typeof(PROCESSENTRY32W));
            if (!Process32FirstW(snap, ref entry))
                throw new InvalidOperationException("Process32FirstW failed");
            do
            {
                if (entry.th32ProcessID == 0) continue;
                string createdAt, executable;
                // Keep the PID and parent even when details cannot be read.
                // The supervisor must distinguish "unknown" from "exited".
                QueryProcessDetails(entry.th32ProcessID, out createdAt, out executable);
                list.Add(new Dictionary<string, object>
                {
                    { "pid", (int)entry.th32ProcessID },
                    { "parent", (int)entry.th32ParentProcessID },
                    { "createdAt", createdAt },
                    { "executable", executable },
                });
            }
            while (Process32NextW(snap, ref entry));
            if (Marshal.GetLastWin32Error() != ERROR_NO_MORE_FILES)
                throw new InvalidOperationException("Process32NextW failed");
        }
        finally
        {
            CloseHandle(snap);
        }
        return list;
    }

    static int ProcList()
    {
        Console.WriteLine(Json.Serialize(QueryProcList()));
        return 0;
    }

    static int StartupProbe(string homePath)
    {
        Console.WriteLine(Json.Serialize(new Dictionary<string, object>
        {
            { "ntfs", CheckNtfsData(homePath) },
            { "bootId", QueryBootId() },
            { "processes", QueryProcList() },
        }));
        return 0;
    }

    static int ProcInfo(uint pid)
    {
        string createdAt, executable;
        if (!QueryProcessDetails(pid, out createdAt, out executable))
            return 0; // empty output means process not found / inaccessible (matches PS behavior)
        Console.WriteLine(Json.Serialize(new Dictionary<string, object>
        {
            { "pid", (int)pid },
            { "createdAt", createdAt },
            { "executable", executable },
        }));
        return 0;
    }

    static void RetryTransientIo(Action action, int maxAttempts = 6)
    {
        for (int attempt = 0; ; attempt++)
        {
            try
            {
                action();
                return;
            }
            catch (Exception ex)
            {
                bool transient = ex is IOException || ex is UnauthorizedAccessException;
                if (!transient || attempt >= maxAttempts - 1) throw;
                Thread.Sleep(100 << Math.Min(attempt, 4));
            }
        }
    }

    static IDisposable OpenZipRead(string zipPath)
    {
        var fsAsm = Assembly.Load("System.IO.Compression.FileSystem, Version=4.0.0.0, Culture=neutral, PublicKeyToken=b77a5c561934e089");
        Type zipFileType = fsAsm.GetType("System.IO.Compression.ZipFile", true);
        MethodInfo openRead = zipFileType.GetMethod("OpenRead", new[] { typeof(string) });
        if (openRead == null)
            throw new InvalidOperationException("System.IO.Compression.ZipFile.OpenRead is unavailable");
        try
        {
            return (IDisposable)openRead.Invoke(null, new object[] { LongPath(zipPath) });
        }
        catch (TargetInvocationException tex)
        {
            if (tex.InnerException != null) throw tex.InnerException;
            throw;
        }
    }

    static int ListZip(string zipPath)
    {
        var names = new List<string>();
        using (var archive = OpenZipRead(zipPath))
        {
            var entries = (IEnumerable)archive.GetType().GetProperty("Entries").GetValue(archive, null);
            PropertyInfo fullNameProp = null;
            foreach (object entry in entries)
            {
                if (fullNameProp == null) fullNameProp = entry.GetType().GetProperty("FullName");
                string fullName = (string)fullNameProp.GetValue(entry, null);
                if (fullName == null) continue;
                names.Add(fullName.Replace('\\', '/'));
            }
        }
        Console.WriteLine(Json.Serialize(names));
        return 0;
    }

    static string NormalizeExcludePrefix(string value)
    {
        string prefix = (value ?? "").Trim().Replace('\\', '/');
        while (prefix.StartsWith("./", StringComparison.Ordinal))
            prefix = prefix.Substring(2);
        prefix = prefix.Trim('/');
        return prefix;
    }

    static string NormalizeZipEntryName(string fullName)
    {
        string normalized = (fullName ?? "").Replace('\\', '/');
        while (normalized.StartsWith("./", StringComparison.Ordinal))
            normalized = normalized.Substring(2);
        return normalized;
    }

    // Relative path under dest after Path.GetFullPath (collapses ./ and //).
    static string RelativeZipTargetPath(string target, string destRoot)
    {
        if (string.IsNullOrEmpty(target)) return "";
        if (!target.StartsWith(destRoot, StringComparison.OrdinalIgnoreCase))
            return target.Replace('\\', '/').Trim('/');
        return target.Substring(destRoot.Length).Replace('\\', '/').Trim('/');
    }

    static bool IsExcludedZipEntry(string relativePath, List<string> excludePrefixes)
    {
        if (excludePrefixes == null || excludePrefixes.Count == 0) return false;
        if (string.IsNullOrEmpty(relativePath)) return false;
        for (int i = 0; i < excludePrefixes.Count; i++)
        {
            string prefix = excludePrefixes[i];
            if (prefix.Length == 0) continue;
            if (string.Equals(relativePath, prefix, StringComparison.OrdinalIgnoreCase))
                return true;
            if (relativePath.StartsWith(prefix + "/", StringComparison.OrdinalIgnoreCase))
                return true;
        }
        return false;
    }

    static string ValidateZipEntryPath(string fullName, string destFull, string destRoot, out bool isDirectory)
    {
        string normalized = NormalizeZipEntryName(fullName);
        if (normalized.StartsWith("/", StringComparison.Ordinal)
            || normalized.IndexOf(':') >= 0
            || Array.IndexOf(normalized.Split('/'), "..") >= 0)
        {
            throw new IOException("unsafe zip entry (ZipSlip): " + fullName);
        }
        isDirectory = normalized.Length == 0 || normalized.EndsWith("/", StringComparison.Ordinal);
        if (normalized.Length == 0) return destFull;
        string trimmed = isDirectory ? normalized.TrimEnd('/') : normalized;
        if (trimmed.Length == 0) return destFull;
        string target = Path.GetFullPath(Path.Combine(destFull, trimmed.Replace('/', '\\')));
        if (isDirectory)
        {
            if (!target.Equals(destFull.TrimEnd('\\', '/'), StringComparison.OrdinalIgnoreCase)
                && !target.StartsWith(destRoot, StringComparison.OrdinalIgnoreCase))
            {
                throw new IOException("unsafe zip entry (ZipSlip): " + fullName);
            }
            return target;
        }
        if (!target.StartsWith(destRoot, StringComparison.OrdinalIgnoreCase))
            throw new IOException("unsafe zip entry (ZipSlip): " + fullName);
        return target;
    }

    struct ExtractFileItem
    {
        public int EntryIndex;
        public string FullName;
        public string FsTarget;
    }

    static void WriteZipEntryToFile(object entry, MethodInfo openMethod, string fsTarget)
    {
        RetryTransientIo(() =>
        {
            using (var output = new FileStream(fsTarget, FileMode.Create, FileAccess.Write, FileShare.None))
            using (var source = (Stream)openMethod.Invoke(entry, null))
            {
                // Explicit 128 KiB buffer: Framework 4 csc may lack CopyTo(Stream, int).
                byte[] buffer = new byte[131072];
                int read;
                while ((read = source.Read(buffer, 0, buffer.Length)) > 0)
                    output.Write(buffer, 0, read);
            }
        });
    }

    static int ExtractZip(string zipPath, string destDir, List<string> excludePrefixes)
    {
        string destFull = Path.GetFullPath(destDir);
        string destRoot = destFull.TrimEnd('\\', '/') + "\\";
        Directory.CreateDirectory(LongPath(destFull));

        // Keyed by Windows target path so archive-order last entry wins before any write,
        // including the parallel branch (avoids concurrent overwrite of the same file).
        var filesByTarget = new Dictionary<string, ExtractFileItem>(StringComparer.OrdinalIgnoreCase);
        try
        {
            using (var archive = OpenZipRead(zipPath))
            {
                var entries = (IList)archive.GetType().GetProperty("Entries").GetValue(archive, null);
                PropertyInfo fullNameProp = null;
                var createdDirs = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

                // Pre-validate every entry for ZipSlip before writing any file.
                // Create all target directories on the main thread, then collect file writes.
                for (int i = 0; i < entries.Count; i++)
                {
                    object entry = entries[i];
                    if (fullNameProp == null)
                        fullNameProp = entry.GetType().GetProperty("FullName");
                    string fullName = (string)fullNameProp.GetValue(entry, null) ?? "";
                    bool isDir;
                    string target = ValidateZipEntryPath(fullName, destFull, destRoot, out isDir);
                    // Match excludes against GetFullPath-normalized relative targets so
                    // payload/runtime/./python and payload//runtime/python collapse correctly.
                    if (IsExcludedZipEntry(RelativeZipTargetPath(target, destRoot), excludePrefixes))
                        continue;
                    if (isDir)
                    {
                        if (createdDirs.Add(target))
                            RetryTransientIo(() => Directory.CreateDirectory(LongPath(target)));
                        continue;
                    }
                    string parent = Path.GetDirectoryName(target);
                    if (!string.IsNullOrEmpty(parent) && createdDirs.Add(parent))
                        RetryTransientIo(() => Directory.CreateDirectory(LongPath(parent)));
                    string fsTarget = LongPath(target);
                    filesByTarget[fsTarget] = new ExtractFileItem
                    {
                        EntryIndex = i,
                        FullName = fullName,
                        FsTarget = fsTarget,
                    };
                }
            }

            var files = new List<ExtractFileItem>(filesByTarget.Values);
            if (files.Count == 0) return 0;

            if (files.Count <= 16)
            {
                using (var archive = OpenZipRead(zipPath))
                {
                    var entries = (IList)archive.GetType().GetProperty("Entries").GetValue(archive, null);
                    MethodInfo openMethod = null;
                    for (int i = 0; i < files.Count; i++)
                    {
                        ExtractFileItem item = files[i];
                        object entry = entries[item.EntryIndex];
                        if (openMethod == null)
                            openMethod = entry.GetType().GetMethod("Open", Type.EmptyTypes);
                        try
                        {
                            WriteZipEntryToFile(entry, openMethod, item.FsTarget);
                        }
                        catch (TargetInvocationException tex)
                        {
                            Exception inner = tex.InnerException ?? tex;
                            Console.Error.WriteLine("extract-zip failed at entry \"" + item.FullName + "\": " + inner.GetType().Name + ": " + inner.Message);
                            return 1;
                        }
                        catch (Exception ex)
                        {
                            Console.Error.WriteLine("extract-zip failed at entry \"" + item.FullName + "\": " + ex.GetType().Name + ": " + ex.Message);
                            return 1;
                        }
                    }
                }
                return 0;
            }

            int workerCount = Math.Min(Math.Max(2, Environment.ProcessorCount), 8);
            workerCount = Math.Min(workerCount, files.Count);
            int cursor = -1;
            Exception firstError = null;
            string firstErrorEntry = null;
            int failed = 0;
            var threads = new Thread[workerCount];
            for (int w = 0; w < workerCount; w++)
            {
                threads[w] = new Thread(() =>
                {
                    try
                    {
                        using (var archive = OpenZipRead(zipPath))
                        {
                            var entries = (IList)archive.GetType().GetProperty("Entries").GetValue(archive, null);
                            MethodInfo openMethod = null;
                            for (;;)
                            {
                                if (Volatile.Read(ref failed) != 0) return;
                                int next = Interlocked.Increment(ref cursor);
                                if (next >= files.Count) return;
                                ExtractFileItem item = files[next];
                                object entry = entries[item.EntryIndex];
                                if (openMethod == null)
                                    openMethod = entry.GetType().GetMethod("Open", Type.EmptyTypes);
                                try
                                {
                                    WriteZipEntryToFile(entry, openMethod, item.FsTarget);
                                }
                                catch (Exception ex)
                                {
                                    Exception report = ex;
                                    TargetInvocationException tex = ex as TargetInvocationException;
                                    if (tex != null && tex.InnerException != null)
                                        report = tex.InnerException;
                                    if (Interlocked.CompareExchange(ref firstError, report, null) == null)
                                        firstErrorEntry = item.FullName;
                                    Volatile.Write(ref failed, 1);
                                    return;
                                }
                            }
                        }
                    }
                    catch (Exception ex)
                    {
                        Exception report = ex;
                        TargetInvocationException tex = ex as TargetInvocationException;
                        if (tex != null && tex.InnerException != null)
                            report = tex.InnerException;
                        Interlocked.CompareExchange(ref firstError, report, null);
                        Volatile.Write(ref failed, 1);
                    }
                }) { IsBackground = true };
                threads[w].Start();
            }
            foreach (var t in threads) t.Join();
            if (firstError != null)
            {
                string name = firstErrorEntry ?? "?";
                Console.Error.WriteLine("extract-zip failed at entry \"" + name + "\": " + firstError.GetType().Name + ": " + firstError.Message);
                return 1;
            }
        }
        catch (TargetInvocationException tex)
        {
            Exception inner = tex.InnerException ?? tex;
            Console.Error.WriteLine("extract-zip failed at entry \"?\": " + inner.GetType().Name + ": " + inner.Message);
            return 1;
        }
        catch (Exception ex)
        {
            Console.Error.WriteLine("extract-zip failed at entry \"?\": " + ex.GetType().Name + ": " + ex.Message);
            return 1;
        }
        return 0;
    }

    static int ProtectPython(string directory, string mode)
    {
        if (mode != "create" && mode != "seal")
        {
            Console.Error.WriteLine("invalid protect-python mode");
            return 2;
        }
        string fsDir = LongPath(directory);
        var sid = WindowsIdentity.GetCurrent().User;
        var inherit = InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit;
        var propagate = PropagationFlags.None;
        var system = new SecurityIdentifier("S-1-5-18");
        if (mode == "create")
        {
            if (Directory.Exists(fsDir))
            {
                Console.Error.WriteLine("Python runtime directory already exists");
                return 1;
            }
            var acl = new DirectorySecurity();
            acl.SetAccessRuleProtection(true, false);
            acl.AddAccessRule(new FileSystemAccessRule(system, FileSystemRights.FullControl, inherit, propagate, AccessControlType.Allow));
            acl.AddAccessRule(new FileSystemAccessRule(sid, FileSystemRights.FullControl, inherit, propagate, AccessControlType.Allow));
            acl.SetOwner(sid);
            try
            {
                RetryTransientIo(() => new DirectoryInfo(fsDir).Create(acl));
            }
            catch (Exception ex)
            {
                // Elevated installs or restricted enterprise policies can reject explicit SetOwner;
                // fall back to applying the DACL without forcing ownership change.
                if (ex is UnauthorizedAccessException || ex is PrivilegeNotHeldException || ex is InvalidOperationException)
                {
                    var daclOnly = new DirectorySecurity();
                    daclOnly.SetAccessRuleProtection(true, false);
                    daclOnly.AddAccessRule(new FileSystemAccessRule(system, FileSystemRights.FullControl, inherit, propagate, AccessControlType.Allow));
                    daclOnly.AddAccessRule(new FileSystemAccessRule(sid, FileSystemRights.FullControl, inherit, propagate, AccessControlType.Allow));
                    try
                    {
                        RetryTransientIo(() => new DirectoryInfo(fsDir).Create(daclOnly));
                    }
                    catch (Exception fallbackEx)
                    {
                        Console.Error.WriteLine("protect-python create failed for \"" + directory + "\": " + fallbackEx.GetType().Name + ": " + fallbackEx.Message);
                        return 1;
                    }
                }
                else
                {
                    Console.Error.WriteLine("protect-python create failed for \"" + directory + "\": " + ex.GetType().Name + ": " + ex.Message);
                    return 1;
                }
            }
        }
        else
        {
            var dirInfo = new DirectoryInfo(fsDir);
            var acl = new DirectorySecurity();
            acl.SetAccessRuleProtection(true, false);
            acl.AddAccessRule(new FileSystemAccessRule(system, FileSystemRights.FullControl, inherit, propagate, AccessControlType.Allow));
            var rights = FileSystemRights.ReadAndExecute | FileSystemRights.Delete | FileSystemRights.ChangePermissions | FileSystemRights.WriteAttributes;
            acl.AddAccessRule(new FileSystemAccessRule(sid, rights, inherit, propagate, AccessControlType.Allow));
            var denyWrite = FileSystemRights.WriteData | FileSystemRights.AppendData | FileSystemRights.WriteExtendedAttributes;
            acl.AddAccessRule(new FileSystemAccessRule(sid, denyWrite, inherit, propagate, AccessControlType.Deny));

            try
            {
                RetryTransientIo(() => dirInfo.SetAccessControl(acl));
            }
            catch (Exception ex)
            {
                Console.Error.WriteLine("protect-python seal DACL failed for \"" + directory + "\": " + ex.GetType().Name + ": " + ex.Message);
                return 1;
            }

            // Best-effort owner alignment: elevated installs often leave Administrators as owner,
            // which must not hard-fail seal once the read-only DACL is already in place.
            try
            {
                var existingOwner = dirInfo.GetAccessControl(AccessControlSections.Owner).GetOwner(typeof(SecurityIdentifier));
                if (existingOwner != null && !sid.Equals(existingOwner))
                {
                    var ownerAcl = new DirectorySecurity();
                    ownerAcl.SetOwner(sid);
                    RetryTransientIo(() => dirInfo.SetAccessControl(ownerAcl), 2);
                }
            }
            catch (Exception)
            {
                // Ignore non-fatal owner reassignment failure when DACL protection succeeded.
            }
        }
        return 0;
    }

    static int GrantModify(string directory)
    {
        string fsDir = LongPath(directory);
        if (!Directory.Exists(fsDir)) return 0;
        var identity = WindowsIdentity.GetCurrent();
        RetryTransientIo(() =>
        {
            var dirInfo = new DirectoryInfo(fsDir);
            var acl = dirInfo.GetAccessControl(AccessControlSections.Access);
            var inherit = InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit;
            var propagate = PropagationFlags.None;
            acl.AddAccessRule(new FileSystemAccessRule(identity.User, FileSystemRights.Modify, inherit, propagate, AccessControlType.Allow));
            dirInfo.SetAccessControl(acl);
        });
        return 0;
    }
}
