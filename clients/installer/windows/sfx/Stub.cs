// Self-extracting setup. The package zip is appended to this exe, followed by a
// 16-byte trailer: 8 bytes magic "AURZIP01" and the zip length (int64, LE).
// Interactive runs show a standard product wizard:
//   welcome -> license & notice -> location -> tasks -> ready -> progress -> finish.
// /VERYSILENT keeps the console path: unpack, run install.ps1 with the same
// arguments, forward the exit code and remove the temp directory.
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.Drawing;
using System.Globalization;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Win32;

/// Read-only window onto the zip appended to this exe.
sealed class Slice : Stream
{
    readonly Stream inner; readonly long start, length; long position;
    public Slice(Stream inner, long start, long length) { this.inner = inner; this.start = start; this.length = length; }
    public long StartOffset { get { return start; } }
    public long PayloadLength { get { return length; } }
    public override bool CanRead { get { return true; } }
    public override bool CanSeek { get { return true; } }
    public override bool CanWrite { get { return false; } }
    public override long Length { get { return length; } }
    public override long Position { get { return position; } set { position = value; } }
    public override void Flush() { }
    public override int Read(byte[] buffer, int offset, int count)
    {
        long left = length - position;
        if (left <= 0) return 0;
        if (count > left) count = (int)left;
        // Each worker owns its FileStream+Slice; skip Seek when the cursor is
        // already at the next byte so DeflateStream small reads keep the OS
        // read-ahead buffer warm.
        long absolute = start + position;
        if (inner.Position != absolute)
            inner.Seek(absolute, SeekOrigin.Begin);
        int read = inner.Read(buffer, offset, count);
        position += read;
        return read;
    }
    public override long Seek(long offset, SeekOrigin origin)
    {
        position = origin == SeekOrigin.Begin ? offset : origin == SeekOrigin.Current ? position + offset : length + offset;
        return position;
    }
    public override void SetLength(long value) { throw new NotSupportedException(); }
    public override void Write(byte[] buffer, int offset, int count) { throw new NotSupportedException(); }
}

static class Setup
{
    public const string Brand = "Auriga DSH";
    public const string Publisher = "Auriga";
    public const string FolderName = "Auriga DSH";
    static readonly Regex SafeVersionId = new Regex("^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$");
    const int StdOutputHandle = -11;
    const int StdErrorHandle = -12;
    [DllImport("kernel32.dll")] static extern bool AttachConsole(int dwProcessId);
    [DllImport("kernel32.dll")] static extern IntPtr GetStdHandle(int nStdHandle);
    [DllImport("kernel32.dll")] static extern bool SetStdHandle(int nStdHandle, IntPtr hHandle);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    static extern bool CreateDirectory(string path, IntPtr securityAttributes);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern uint GetDriveTypeW(string lpRootPathName);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern IntPtr GetModuleHandle(string lpModuleName);
    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern IntPtr LoadImage(IntPtr hInst, IntPtr lpszName, uint uType, int cxDesired, int cyDesired, uint fuLoad);
    [DllImport("user32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    static extern bool DestroyIcon(IntPtr hIcon);
    [DllImport("shell32.dll")]
    static extern void SHChangeNotify(int wEventId, uint uFlags, IntPtr dwItem1, IntPtr dwItem2);

    static string NativeProgramFiles()
    {
        if (Environment.Is64BitOperatingSystem && !Environment.Is64BitProcess)
        {
            string pf64 = Environment.GetEnvironmentVariable("ProgramW6432");
            if (!string.IsNullOrEmpty(pf64)) return pf64;
        }
        return SpecialDirectory(Environment.SpecialFolder.ProgramFiles);
    }

    public static Icon LoadEmbeddedIcon(int width, int height)
    {
        try
        {
            IntPtr hMod = GetModuleHandle(null);
            if (hMod != IntPtr.Zero)
            {
                IntPtr hIcon = LoadImage(hMod, new IntPtr(32512), 1, width, height, 0);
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
        return Icon.ExtractAssociatedIcon(Assembly.GetExecutingAssembly().Location);
    }

    public static Bitmap LoadEmbeddedBitmap(int size, bool darkBackground = false)
    {
        if (darkBackground)
        {
            using (var source = Assembly.GetExecutingAssembly().GetManifestResourceStream("Auriga.White.ico"))
                if (source != null)
                    using (var white = new Icon(source, size, size)) return white.ToBitmap();
        }
        using (Icon ic = LoadEmbeddedIcon(size, size))
            return ic != null ? ic.ToBitmap() : null;
    }

    const uint DRIVE_FIXED = 3;

    static bool HasStdHandle(IntPtr handle)
    {
        return handle != IntPtr.Zero && handle != new IntPtr(-1);
    }

    static void AttachParentConsoleIfNeeded()
    {
        try
        {
            IntPtr origOut = GetStdHandle(StdOutputHandle);
            IntPtr origErr = GetStdHandle(StdErrorHandle);
            bool hasOut = HasStdHandle(origOut);
            bool hasErr = HasStdHandle(origErr);
            if (hasOut && hasErr) return;
            if (!AttachConsole(-1)) return;
            // Preserve whichever stream was explicitly redirected by the caller.
            if (hasOut) SetStdHandle(StdOutputHandle, origOut);
            if (hasErr) SetStdHandle(StdErrorHandle, origErr);
        }
        catch (Exception) { }
    }

    [STAThread]
    static int Main(string[] args)
    {
        ConfigurePaths();
        return Start(args);
    }

    public static void ConfigurePaths()
    {
        // csc targets Framework 4.0 by default. On Windows' Framework 4.6.2+
        // opt into modern System.IO before any path API caches the old defaults.
        // This is process-local; no registry or TEMP changes are required.
        AppContext.SetSwitch("Switch.System.IO.UseLegacyPathHandling", false);
        AppContext.SetSwitch("Switch.System.IO.BlockLongPaths", false);
    }

    public static bool IsElevated()
    {
        try { return GetElevation(); }
        catch (Exception) { return false; }
    }

    // Staging must not treat a token lookup failure as permission to use a per-user path.
    public static bool GetElevation()
    {
        using (var identity = WindowsIdentity.GetCurrent())
            return new WindowsPrincipal(identity).IsInRole(WindowsBuiltInRole.Administrator);
    }

    const int TokenIntegrityLevel = 25;
    const uint TokenQuery = 0x0008;
    const int ErrorInsufficientBuffer = 122;

    [StructLayout(LayoutKind.Sequential)]
    struct SidAndAttributes
    {
        public IntPtr Sid;
        public uint Attributes;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct TokenMandatoryLabel
    {
        public SidAndAttributes Label;
    }

    [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    static extern bool CloseHandle(IntPtr handle);
    [DllImport("advapi32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
    [DllImport("advapi32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    static extern bool GetTokenInformation(IntPtr token, int informationClass, IntPtr information,
        int informationLength, out int returnLength);

    // Read the process token, not administrator membership or TokenElevation.
    // Neither of those implies a Medium/High mandatory integrity label.
    public static int GetProcessIntegrityLevel()
    {
        IntPtr token;
        if (!OpenProcessToken(GetCurrentProcess(), TokenQuery, out token))
            throw new Win32Exception(Marshal.GetLastWin32Error());
        IntPtr buffer = IntPtr.Zero;
        try
        {
            int length;
            bool sized = GetTokenInformation(token, TokenIntegrityLevel, IntPtr.Zero, 0, out length);
            int error = Marshal.GetLastWin32Error();
            if (sized || error != ErrorInsufficientBuffer)
                throw new Win32Exception(error, "Cannot size TokenIntegrityLevel.");
            int headerLength = Marshal.SizeOf(typeof(TokenMandatoryLabel));
            if (length < headerLength || length > 65536)
                throw new InvalidDataException("Invalid TokenIntegrityLevel buffer length.");
            buffer = Marshal.AllocHGlobal(length);
            int returned;
            if (!GetTokenInformation(token, TokenIntegrityLevel, buffer, length, out returned))
                throw new Win32Exception(Marshal.GetLastWin32Error());
            if (returned < headerLength || returned > length)
                throw new InvalidDataException("Invalid TokenIntegrityLevel result length.");
            var label = (TokenMandatoryLabel)Marshal.PtrToStructure(buffer, typeof(TokenMandatoryLabel));
            long offset = label.Label.Sid.ToInt64() - buffer.ToInt64();
            // A mandatory integrity SID is S-1-16-RID: header + one subauthority.
            // Bound the pointer before dereferencing the variable-sized native SID.
            if (offset < headerLength || offset > returned - 12)
                throw new InvalidDataException("Invalid TokenIntegrityLevel SID pointer.");
            byte[] sid = new byte[12];
            Marshal.Copy(label.Label.Sid, sid, 0, sid.Length);
            if (sid[0] != 1 || sid[1] != 1 || sid[2] != 0 || sid[3] != 0 || sid[4] != 0
                || sid[5] != 0 || sid[6] != 0 || sid[7] != 16)
                throw new InvalidDataException("Invalid mandatory integrity SID.");
            uint rid = BitConverter.ToUInt32(sid, 8);
            if (rid > int.MaxValue) throw new InvalidDataException("Invalid integrity RID.");
            return (int)rid;
        }
        finally
        {
            if (buffer != IntPtr.Zero) Marshal.FreeHGlobal(buffer);
            CloseHandle(token);
        }
    }

    internal static void RequireInstallIntegrity(Func<int> readIntegrity)
    {
        bool en = DefaultUseEnglish();
        int integrity;
        try { integrity = readIntegrity(); }
        catch (Exception error)
        {
            throw new InvalidOperationException(en
                ? "Cannot read TokenIntegrityLevel of the setup process. Setup was rejected before creating logs or staging directories."
                : "无法读取安装进程的 TokenIntegrityLevel；为安全起见已拒绝安装，未创建日志或暂存目录。", error);
        }
        if (integrity < 8192)
            throw new InvalidOperationException(en
                ? "Setup process integrity level is too low (TokenIntegrityLevel=" + integrity
                    + ", at least Medium/8192 is required). Setup was rejected before creating logs or staging directories."
                : "安装进程完整性级别过低（TokenIntegrityLevel=" + integrity
                    + "，要求至少 Medium/8192），已拒绝安装，未创建日志或暂存目录。"
                    + "安装 EXE 继承 Low 强制完整性标签会使启动进程受到写入限制；管理员组成员身份或提升标志不代表高完整性。"
                    + "请由构建/发布维护者核查 EXE 的完整性标签及其继承来源。");
    }

    public static bool IsSafeVersionId(string id)
    {
        return !string.IsNullOrEmpty(id) && SafeVersionId.IsMatch(id);
    }

    public static string DefaultInstallDir()
    {
        return Path.Combine(SpecialDirectory(Environment.SpecialFolder.LocalApplicationData), "Programs", "AurigaDesktop");
    }

    public static string SanitizePathArgument(string path)
    {
        if (string.IsNullOrEmpty(path)) return path;
        string value = path.Trim();
        while (value.Length >= 2 &&
            ((value[0] == '"' && value[value.Length - 1] == '"') ||
             (value[0] == '\'' && value[value.Length - 1] == '\'')))
        {
            value = value.Substring(1, value.Length - 2).Trim();
        }
        value = value.Trim('"', '\'').Trim();
        if (value.Length == 0) return value;
        // Keep drive roots (C:\) and UNC share roots (\\server\share) intact.
        if (Regex.IsMatch(value, @"^[A-Za-z]:[\\/]?$") ||
            Regex.IsMatch(value, @"^[\\/]{2}[^\\/]+[\\/][^\\/]+[\\/]?$"))
            return value;
        return value.TrimEnd('\\', '/');
    }

    public static string DefaultDataHome()
    {
        string fromEnv = SanitizePathArgument(Environment.GetEnvironmentVariable("AURIGA_DATA_HOME"));
        if (!string.IsNullOrEmpty(fromEnv)) return fromEnv;
        return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "AurigaDesktop", "home");
    }

    public static string RegistryUninstallName()
    {
        string name = Environment.GetEnvironmentVariable("AURIGA_REGISTRY_KEY");
        return string.IsNullOrEmpty(name) ? "AurigaDesktop" : name;
    }

    /// Prefer an uninstall registry InstallLocation, then the previous Program Files
    /// default, so silent upgrades without -InstallDir keep the existing root.
    public static string FindExistingInstallRoot()
    {
        try
        {
            using (var key = Registry.CurrentUser.OpenSubKey(
                "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\" + RegistryUninstallName()))
            {
                if (key != null)
                {
                    string location = Convert.ToString(key.GetValue("InstallLocation", ""));
                    if (location.Length > 0 && File.Exists(Path.Combine(location, ".auriga-desktop-install")))
                        return Path.GetFullPath(location);
                }
            }
        }
        catch (Exception) { }
        try
        {
            // Tests may point AURIGA_TEST_PROGRAM_FILES at an isolated fixture root
            // so probes never create or delete the real %ProgramFiles%\Auriga DSH.
            string programFiles = Environment.GetEnvironmentVariable("AURIGA_TEST_PROGRAM_FILES");
            if (string.IsNullOrEmpty(programFiles))
                programFiles = Environment.Is64BitOperatingSystem && !Environment.Is64BitProcess
                    ? Environment.GetEnvironmentVariable("ProgramW6432")
                    : Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
            if (!string.IsNullOrEmpty(programFiles))
            {
                string legacy = Path.Combine(programFiles, FolderName);
                if (File.Exists(Path.Combine(legacy, ".auriga-desktop-install")))
                    return Path.GetFullPath(legacy);
            }
        }
        catch (Exception) { }
        return null;
    }

    public static string ExplicitInstallDir(string[] args)
    {
        if (args != null)
        {
            for (int i = 0; i < args.Length; i++)
            {
                string arg = args[i];
                if (arg.Equals("-InstallDir", StringComparison.OrdinalIgnoreCase))
                {
                    if (i + 1 >= args.Length) throw new ArgumentException("-InstallDir requires a path");
                    return SanitizePathArgument(args[i + 1]);
                }
                if (arg.StartsWith("-InstallDir:", StringComparison.OrdinalIgnoreCase))
                    return SanitizePathArgument(arg.Substring("-InstallDir:".Length));
            }
        }
        string fromEnv = SanitizePathArgument(Environment.GetEnvironmentVariable("AURIGA_INSTALL_DIR"));
        return string.IsNullOrEmpty(fromEnv) ? null : fromEnv;
    }

    public static string ResolveSilentInstallDir(string[] args)
    {
        return ExplicitInstallDir(args) ?? FindExistingInstallRoot() ?? DefaultInstallDir();
    }

    // Older unattended upgrade scripts asked setup to disable business plugins.
    // Reject that request before setup can stop the client or change files.
    // Consume explicit opt-outs here so neither native setup nor the
    // PowerShell fallback can reinterpret a retired switch or its value.
    internal static string[] FilterRetiredRecoveryArgs(string[] args)
    {
        var forwarded = new List<string>();
        for (int i = 0; i < args.Length; i++)
        {
            string arg = args[i];
            int separator = arg.IndexOfAny(new[] { ':', '=' });
            string key = separator < 0 ? arg : arg.Substring(0, separator);
            if (!key.Equals("-RecoverPluginProfile", StringComparison.OrdinalIgnoreCase)
                && !key.Equals("--recover-plugin-profile", StringComparison.OrdinalIgnoreCase))
            {
                forwarded.Add(arg);
                continue;
            }
            string value = separator >= 0 ? arg.Substring(separator + 1)
                : i + 1 < args.Length ? args[++i] : null;
            if (ParseSwitchInlineValue(value)) return null;
        }
        return forwarded.ToArray();
    }

    static int Start(string[] args)
    {
        bool silent = Array.Exists(args, a => a.Equals("/VERYSILENT", StringComparison.OrdinalIgnoreCase));
        args = FilterRetiredRecoveryArgs(args);
        if (args == null)
        {
            string message = DefaultUseEnglish()
                ? "Setup stopped. Upgrades no longer disable business plugins. Remove the recovery option and try again. [desktop.plugin_recovery_removed]"
                : "安装已停止。此版本不支持通过升级停用业务插件。请移除恢复参数后重试。[desktop.plugin_recovery_removed]";
            if (silent) { AttachParentConsoleIfNeeded(); Console.Error.WriteLine(message); }
            else MessageBox.Show(message, Brand, MessageBoxButtons.OK, MessageBoxIcon.Warning);
            return 1;
        }
        if (!silent)
        {
            // Writable per-user installations must not be pushed into the
            // elevated staging lane. An explicit OS Run as administrator still
            // uses that lane with all its privilege checks.
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            bool useEnglish = DefaultUseEnglish();
            if (!HasExplicitLanguageOverride(args))
            {
                using (var picker = new LanguagePickerDialog(useEnglish))
                {
                    if (picker.ShowDialog() != DialogResult.OK) return 2;
                    useEnglish = picker.UseEnglish;
                }
            }
            using (var wizard = new Wizard(useEnglish)) { Application.Run(wizard); return wizard.ExitCode; }
        }
        AttachParentConsoleIfNeeded();
        args = NormalizeSilentLanguageArgs(Array.FindAll(args, a =>
            !a.Equals("/VERYSILENT", StringComparison.OrdinalIgnoreCase) &&
            !a.Equals("/ELEVATED", StringComparison.OrdinalIgnoreCase) &&
            !a.Equals("/NOELEVATE", StringComparison.OrdinalIgnoreCase)));
        return Install(args);
    }

    public static Slice OpenPayload(out FileStream file)
    {
        byte[] ignored;
        return OpenPayload(out file, out ignored);
    }

    public static Slice OpenPayload(out FileStream file, out byte[] expectedSha256)
    {
        expectedSha256 = null;
        file = new FileStream(Assembly.GetExecutingAssembly().Location, FileMode.Open, FileAccess.Read, FileShare.Read);
        try
        {
            if (file.Length < 19) throw new IOException("Setup payload not found.");
            var trailer = new byte[16];
            file.Seek(-16, SeekOrigin.End);
            ReadExact(file, trailer, 0, 16);
            string magic = Encoding.ASCII.GetString(trailer, 0, 8);
            long length = BitConverter.ToInt64(trailer, 8);
            if (magic == "AURZIP02")
            {
                if (file.Length < 51 || length < 1 || length > file.Length - 50)
                    throw new IOException("Invalid setup payload length.");
                expectedSha256 = new byte[32];
                file.Seek(-48, SeekOrigin.End);
                ReadExact(file, expectedSha256, 0, 32);
                return new Slice(file, file.Length - 48 - length, length);
            }
            if (magic != "AURZIP01") throw new IOException("Setup payload not found.");
            if (length < 1 || length > file.Length - 18) throw new IOException("Invalid setup payload length.");
            return new Slice(file, file.Length - 16 - length, length);
        }
        catch
        {
            file.Dispose();
            file = null;
            throw;
        }
    }

    static void ReadExact(Stream stream, byte[] buffer, int offset, int count)
    {
        int total = 0;
        while (total < count)
        {
            int n = stream.Read(buffer, offset + total, count - total);
            if (n <= 0) throw new EndOfStreamException("Unexpected end of setup archive.");
            total += n;
        }
    }

    public static void VerifyPayloadHash(Slice payload, byte[] expectedSha256, Func<bool> cancelled)
    {
        if (expectedSha256 == null) return;
        payload.Seek(0, SeekOrigin.Begin);
        byte[] actual;
        using (var sha = SHA256.Create())
        {
            var buffer = new byte[1024 * 1024];
            int read;
            while ((read = payload.Read(buffer, 0, buffer.Length)) > 0)
            {
                if (cancelled()) throw new OperationCanceledException();
                sha.TransformBlock(buffer, 0, read, null, 0);
            }
            sha.TransformFinalBlock(new byte[0], 0, 0);
            actual = sha.Hash;
        }
        payload.Seek(0, SeekOrigin.Begin);
        if (actual == null || actual.Length != expectedSha256.Length)
            throw new IOException("安装包完整性校验失败，文件可能已损坏或下载不完整。");
        int diff = 0;
        for (int i = 0; i < actual.Length; i++) diff |= actual[i] ^ expectedSha256[i];
        if (diff != 0)
            throw new IOException("安装包完整性校验失败，文件可能已损坏或下载不完整。");
    }

    struct ExtractItem
    {
        public int Index;
        public string Name;
        public string TargetFsPath;
        public long Length;
    }

    public static void ExtractParallel(string exePath, long zipStart, long zipLength, ZipArchive zip, string package, Func<bool> cancelled, Action<string, long> progress)
    {
        string packageRoot = Path.GetFullPath(package).TrimEnd('\\') + "\\";
        var createdDirs = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var items = new List<ExtractItem>(zip.Entries.Count);
        for (int i = 0; i < zip.Entries.Count; i++)
        {
            var entry = zip.Entries[i];
            string name = EntryPath(entry);
            if (name == null) continue;
            string target = Path.GetFullPath(Path.Combine(package, name.Replace('/', '\\')));
            if (!target.StartsWith(packageRoot, StringComparison.OrdinalIgnoreCase))
                throw new IOException("unsafe package entry");
            string dir = Path.GetDirectoryName(target);
            if (createdDirs.Add(dir)) Directory.CreateDirectory(FileSystemPath(dir));
            items.Add(new ExtractItem { Index = i, Name = name, TargetFsPath = FileSystemPath(target), Length = entry.Length });
        }

        // Cap at 6 workers to balance parallel unpacking with Defender/EDR
        // CloseHandle scans and mechanical-disk random seeks.
        int workerCount = Math.Min(Math.Max(1, Environment.ProcessorCount), 6);
        if (items.Count <= 64 || workerCount <= 1 || string.IsNullOrEmpty(exePath))
        {
            long seqDone = 0;
            foreach (var item in items)
            {
                if (cancelled()) throw new OperationCanceledException();
                ExtractEntry(zip.Entries[item.Index], item.TargetFsPath, cancelled);
                seqDone += item.Length;
                progress(item.Name, seqDone);
            }
            return;
        }

        int cursor = -1;
        long done = 0;
        Exception firstError = null;
        int failed = 0;
        Func<bool> stopRequested = () => Volatile.Read(ref failed) != 0 || cancelled();
        var threads = new Thread[workerCount];
        for (int w = 0; w < workerCount; w++)
        {
            threads[w] = new Thread(() =>
            {
                try
                {
                    using (var fs = new FileStream(exePath, FileMode.Open, FileAccess.Read, FileShare.Read, 65536, FileOptions.RandomAccess))
                    using (var slice = new Slice(fs, zipStart, zipLength))
                    using (var localZip = new ZipArchive(slice, ZipArchiveMode.Read))
                    {
                        for (;;)
                        {
                            if (stopRequested()) return;
                            int next = Interlocked.Increment(ref cursor);
                            if (next >= items.Count) return;
                            var item = items[next];
                            ExtractEntry(localZip.Entries[item.Index], item.TargetFsPath, stopRequested);
                            long total = Interlocked.Add(ref done, item.Length);
                            progress(item.Name, total);
                        }
                    }
                }
                catch (Exception ex)
                {
                    Interlocked.CompareExchange(ref firstError, ex, null);
                    Volatile.Write(ref failed, 1);
                }
            }) { IsBackground = true };
            threads[w].Start();
        }
        foreach (var t in threads) t.Join();
        if (firstError != null) throw firstError;
        if (cancelled()) throw new OperationCanceledException();
    }

    /// Entry name inside the package, or null for directories and unsafe names.
    public static string EntryPath(ZipArchiveEntry entry)
    {
        string name = entry.FullName.Replace('\\', '/');
        while (name.StartsWith("./")) name = name.Substring(2);
        if (name.StartsWith("/") || name.Contains(":") || Array.IndexOf(name.Split('/'), "..") >= 0) throw new IOException("unsafe package entry");
        if (name.Length == 0 || name.EndsWith("/")) return null;
        return name;
    }

    // Shared by the wizard and /VERYSILENT: validate before creating any file.
    public static string FileSystemPath(string path)
    {
        string full = Path.GetFullPath(path);
        if (full.StartsWith("\\\\?\\")) return full;
        return full.StartsWith("\\\\") ? "\\\\?\\UNC\\" + full.Substring(2) : "\\\\?\\" + full;
    }

    public static void Extract(ZipArchive zip, string package, Func<bool> cancelled, Action<string, long> progress)
    {
        foreach (var entry in zip.Entries) EntryPath(entry);
        string packageRoot = Path.GetFullPath(package).TrimEnd('\\') + "\\";
        var createdDirs = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        long done = 0;
        foreach (var entry in zip.Entries)
        {
            if (cancelled()) throw new OperationCanceledException();
            string name = EntryPath(entry);
            if (name == null) continue;
            string target = Path.GetFullPath(Path.Combine(package, name.Replace('/', '\\')));
            if (!target.StartsWith(packageRoot, StringComparison.OrdinalIgnoreCase))
                throw new IOException("unsafe package entry");
            // Explicit extended syntax also works when Windows LongPathsEnabled
            // is off. Only validated, canonical paths reach these file APIs.
            string dir = Path.GetDirectoryName(target);
            if (createdDirs.Add(dir)) Directory.CreateDirectory(FileSystemPath(dir));
            ExtractEntry(entry, FileSystemPath(target), cancelled);
            done += entry.Length;
            progress(name, done);
        }
    }

    [ThreadStatic] static byte[] extractCopyBuffer;

    static void ExtractEntry(ZipArchiveEntry entry, string target, Func<bool> cancelled)
    {
        // Filter drivers can briefly hold just-created files. Retry only a
        // failed exclusive open; never overwrite an existing file, and never
        // retry a partial copy or a real access-denied result.
        FileStream output = null;
        for (int attempt = 0; ; attempt++)
        {
            if (cancelled()) throw new OperationCanceledException();
            try
            {
                output = new FileStream(target, FileMode.CreateNew, FileAccess.Write, FileShare.None, 65536);
                break;
            }
            catch (IOException error)
            {
                int code = error.HResult & 0xffff;
                if ((code != 32 && code != 33) || attempt >= 5) throw;
                Thread.Sleep(100 << attempt);
            }
        }
        // Installation integrity binds bytes, not archive timestamps. Do not
        // reopen the path for a timestamp update immediately after writing.
        using (output)
        using (var source = entry.Open())
        {
            byte[] buffer = extractCopyBuffer;
            if (buffer == null) extractCopyBuffer = buffer = new byte[131072];
            int read;
            while ((read = source.Read(buffer, 0, buffer.Length)) > 0)
                output.Write(buffer, 0, read);
        }
    }

    /// Quotes one command-line argument using the Windows (CommandLineToArgv) rules.
    /// A trailing backslash must be doubled, otherwise it escapes the closing quote and
    /// the argument swallows the rest of the command line.
    public static string Quote(string argument)
    {
        if (argument.Length == 0) return "\"\"";
        if (argument.IndexOfAny(new[] { ' ', '\t', '\n', '\v', '"' }) < 0) return argument;
        var builder = new StringBuilder("\"");
        int backslashes = 0;
        foreach (char c in argument)
        {
            if (c == '\\') { backslashes++; continue; }
            if (c == '"')
            {
                builder.Append('\\', backslashes * 2 + 1).Append('"');
                backslashes = 0;
                continue;
            }
            builder.Append('\\', backslashes).Append(c);
            backslashes = 0;
        }
        builder.Append('\\', backslashes * 2).Append('"');
        return builder.ToString();
    }

    static void WriteSetupLogLine(StreamWriter writer, object syncRoot, string line)
    {
        if (writer == null || line == null) return;
        lock (syncRoot)
        {
            try
            {
                writer.WriteLine(DateTime.Now.ToString("HH:mm:ss ") + Regex.Replace(line, "token=[A-Za-z0-9_\\-]+", "token=REDACTED"));
            }
            catch (Exception) { }
        }
    }

    public static string FormatFailureSummary(string firstError, string lastError, int exitCode, int maxLength = 800)
    {
        string first = string.IsNullOrWhiteSpace(firstError) ? null : firstError.Trim();
        string last = string.IsNullOrWhiteSpace(lastError) ? null : lastError.Trim();
        string summary;
        if (first != null && last != null && !string.Equals(first, last, StringComparison.Ordinal))
            summary = first + "\n...\n" + last;
        else
            summary = first ?? last ?? ("安装程序退出代码 " + exitCode);
        if (maxLength < 32) maxLength = 32;
        if (summary.Length <= maxLength) return summary;
        const string ellipsis = "\n...\n";
        int half = (maxLength - ellipsis.Length) / 2;
        int tail = maxLength - ellipsis.Length - half;
        return summary.Substring(0, half).TrimEnd() + ellipsis + summary.Substring(summary.Length - tail).TrimStart();
    }

    static int Install(string[] args)
    {
        string temp = null;
        StreamWriter logWriter = null;
        string logPath = null;
        var logLock = new object();
        var logFailures = new List<string>();
        Action<string> log = line => WriteSetupLogLine(logWriter, logLock, line);
        try
        {
            RequireInstallIntegrity(GetProcessIntegrityLevel);
            bool elevated = GetElevation();
            logWriter = OpenSetupLog(elevated, logFailures.Add, out logPath);
            // Resolve the install root before staging so a silent upgrade of the
            // previous Program Files default (or any registered location) keeps
            // that root instead of falling through to the new per-user default.
            string installRoot = ResolveSilentInstallDir(args);
            log("silent setup -> " + installRoot + " elevated=" + elevated);
            foreach (string item in logFailures) log(item);
            if (ExplicitInstallDir(args) == null)
            {
                var forwardedArgs = new List<string>(args ?? new string[0]);
                forwardedArgs.Insert(0, "-InstallDir");
                forwardedArgs.Insert(1, installRoot);
                args = forwardedArgs.ToArray();
            }
            bool upgrading = File.Exists(Path.Combine(installRoot, ".auriga-desktop-install"));
            log("stage: prepare-staging upgrading=" + upgrading);
            temp = PrepareUpgrade(
                () => CreateStagingDirectory(installRoot, elevated, line => { log(line); Console.Error.WriteLine(line); }),
                () =>
                {
                    if (!upgrading) return true;
                    log("stage: stop-running root=" + installRoot);
                    try
                    {
                        if (StopRunning(installRoot, 60))
                        {
                            log("stage: stop-running done");
                            return true;
                        }
                        string msg = Brand + " is still running and could not be stopped automatically.";
                        log("stage: stop-running timeout: " + msg);
                        Console.Error.WriteLine(msg);
                        return false;
                    }
                    catch (UnauthorizedAccessException ex)
                    {
                        string msg = "No permission to stop running " + Brand + ": " + ex.Message;
                        log("stage: stop-running denied: " + msg);
                        Console.Error.WriteLine(msg);
                        return false;
                    }
                },
                DeleteDirectoryBestEffort);
            if (temp == null)
            {
                if (!string.IsNullOrEmpty(logPath))
                    Console.Error.WriteLine("Setup log: " + logPath);
                return 1;
            }
            string package = Path.Combine(temp, "pkg");
            Directory.CreateDirectory(FileSystemPath(package));
            Console.WriteLine("Unpacking " + Brand + " setup...");
            FileStream file;
            byte[] expectedSha256;
            bool archiveVerified = false;
            using (var payload = OpenPayload(out file, out expectedSha256))
            using (file)
            {
                if (expectedSha256 != null)
                {
                    log("stage: verify-payload");
                    VerifyPayloadHash(payload, expectedSha256, () => false);
                    archiveVerified = true;
                }
                log("stage: extract-payload");
                using (var zip = new ZipArchive(payload, ZipArchiveMode.Read))
                    ExtractParallel(Assembly.GetExecutingAssembly().Location, payload.StartOffset, payload.PayloadLength, zip, package, () => false, (name, done) => { });
            }
            if (upgrading)
            {
                // A tray launched right before or during payload extraction (e.g. Windows
                // login autostart) may have created its instance lock after the initial check.
                log("stage: stop-running-post-extract root=" + installRoot);
                try
                {
                    if (!StopRunning(installRoot, 30))
                    {
                        string msg = Brand + " is still running and could not be stopped automatically.";
                        log("stage: stop-running-post-extract timeout: " + msg);
                        Console.Error.WriteLine(msg);
                        if (!string.IsNullOrEmpty(logPath))
                            Console.Error.WriteLine("Setup log: " + logPath);
                        return 1;
                    }
                }
                catch (UnauthorizedAccessException ex)
                {
                    string msg = "No permission to stop running " + Brand + ": " + ex.Message;
                    log("stage: stop-running-post-extract denied: " + msg);
                    Console.Error.WriteLine(msg);
                    if (!string.IsNullOrEmpty(logPath))
                        Console.Error.WriteLine("Setup log: " + logPath);
                    return 1;
                }
            }
            Console.WriteLine("Installing " + Brand + "...");
            Func<string, string, bool> isSwitch = (arg, name) =>
                arg.Equals(name, StringComparison.OrdinalIgnoreCase) ||
                arg.StartsWith(name + ":", StringComparison.OrdinalIgnoreCase);
            string[] sanitizedArgs = archiveVerified
                ? args
                : Array.FindAll(args, a => !isSwitch(a, "-ArchiveVerified"));
            bool hasMovePayload = Array.Exists(sanitizedArgs, a => isSwitch(a, "-MovePayload"));
            bool hasArchiveVerified = Array.Exists(sanitizedArgs, a => isSwitch(a, "-ArchiveVerified"));
            int exitCode;
            if (CanRunNativeInstall(package))
            {
                var nativeArgs = new List<string>(sanitizedArgs);
                if (!hasMovePayload) nativeArgs.Add("-MovePayload");
                if (archiveVerified && !hasArchiveVerified) nativeArgs.Add("-ArchiveVerified");
                log("stage: run-native-install");
                exitCode = RunNativeInstall(package, nativeArgs.ToArray(), temp, log, line =>
                {
                    log(line);
                    if (line.StartsWith("[stderr] ", StringComparison.Ordinal))
                        Console.Error.WriteLine(line.Substring(9));
                    else
                        Console.WriteLine(line);
                });
                log("stage: native-install-exit code=" + exitCode);
            }
            else
            {
                string extraFlags = (hasMovePayload ? "" : " -MovePayload") + (archiveVerified && !hasArchiveVerified ? " -ArchiveVerified" : "");
                string forwarded = string.Join(" ", Array.ConvertAll(sanitizedArgs, Quote));
                string psArgs = "-NoProfile -ExecutionPolicy Bypass -File " + Quote(Path.Combine(package, "install.ps1")) + extraFlags + " " + forwarded;
                log("stage: run-install-ps1");
                exitCode = Run(PowerShell, psArgs, line =>
                {
                    log(line);
                    if (line.StartsWith("[stderr] ", StringComparison.Ordinal))
                        Console.Error.WriteLine(line.Substring(9));
                    else
                        Console.WriteLine(line);
                }, temp);
                log("stage: install-ps1-exit code=" + exitCode);
            }
            if (exitCode != 0 && !string.IsNullOrEmpty(logPath))
                Console.Error.WriteLine("Setup log: " + logPath);
            return exitCode;
        }
        catch (Exception e)
        {
            log("error: " + DescribeFailure(e));
            Console.Error.WriteLine(e.Message);
            if (!string.IsNullOrEmpty(logPath))
                Console.Error.WriteLine("Setup log: " + logPath);
            return 1;
        }
        finally
        {
            lock (logLock)
            {
                try { if (logWriter != null) logWriter.Dispose(); } catch (Exception) { }
                logWriter = null;
            }
            DeleteDirectoryBestEffort(temp);
        }
    }

    static readonly SecurityIdentifier AdministratorsSid = new SecurityIdentifier(WellKnownSidType.BuiltinAdministratorsSid, null);
    static readonly SecurityIdentifier SystemSid = new SecurityIdentifier(WellKnownSidType.LocalSystemSid, null);
    static readonly SecurityIdentifier TrustedInstallerSid = new SecurityIdentifier("S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464");

    sealed class StagingPolicyException : IOException
    {
        public StagingPolicyException(string message) : base(message) { }
    }

    static bool IsTrustedDirectoryPrincipal(IdentityReference sid)
    {
        return AdministratorsSid.Equals(sid) || SystemSid.Equals(sid) || TrustedInstallerSid.Equals(sid);
    }

    static bool IsCurrentElevatedOwner(IdentityReference sid)
    {
        using (var identity = WindowsIdentity.GetCurrent())
            return identity.User != null && identity.User.Equals(sid)
                && new WindowsPrincipal(identity).IsInRole(WindowsBuiltInRole.Administrator);
    }

    static readonly SecurityIdentifier EveryoneSid = new SecurityIdentifier(WellKnownSidType.WorldSid, null);
    static readonly SecurityIdentifier AnonymousSid = new SecurityIdentifier(WellKnownSidType.AnonymousSid, null);
    static readonly SecurityIdentifier BuiltinUsersSid = new SecurityIdentifier(WellKnownSidType.BuiltinUsersSid, null);

    static bool IsBroadlyUntrustedPrincipal(SecurityIdentifier sid)
    {
        return EveryoneSid.Equals(sid) || AnonymousSid.Equals(sid) || BuiltinUsersSid.Equals(sid);
    }

    static bool IsStandardSystemDirectory(string path)
    {
        if (string.IsNullOrEmpty(path)) return false;
        string trimmed = Path.GetFullPath(path).TrimEnd('\\', '/');
        string[] roots = new[]
        {
            Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData),
            Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),
            Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86),
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Windows), "Logs"),
        };
        foreach (string r in roots)
        {
            if (string.IsNullOrEmpty(r)) continue;
            string norm = Path.GetFullPath(r).TrimEnd('\\', '/');
            if (trimmed.Equals(norm, StringComparison.OrdinalIgnoreCase)) return true;
        }
        return false;
    }

    static bool IsStandardRedirectAncestor(string path)
    {
        string trimmed = Path.GetFullPath(path).TrimEnd('\\', '/');
        string systemDrive = Environment.GetEnvironmentVariable("SystemDrive");
        if (string.IsNullOrEmpty(systemDrive)) systemDrive = "C:";
        return trimmed.Equals(systemDrive + "\\Users", StringComparison.OrdinalIgnoreCase)
            || trimmed.Equals(systemDrive + "\\ProgramData", StringComparison.OrdinalIgnoreCase);
    }

    static bool IsUnderUserProfile(string path)
    {
        if (string.IsNullOrEmpty(path)) return false;
        string trimmed = Path.GetFullPath(path).TrimEnd('\\', '/');
        string systemDrive = Environment.GetEnvironmentVariable("SystemDrive");
        if (string.IsNullOrEmpty(systemDrive)) systemDrive = "C:";
        string[] userRoots = new[]
        {
            Environment.GetFolderPath(Environment.SpecialFolder.UserProfile),
            Environment.GetEnvironmentVariable("USERPROFILE"),
            systemDrive + "\\Users",
        };
        foreach (string r in userRoots)
        {
            if (string.IsNullOrEmpty(r)) continue;
            string norm = Path.GetFullPath(r).TrimEnd('\\', '/');
            if (trimmed.Equals(norm, StringComparison.OrdinalIgnoreCase)
                || trimmed.StartsWith(norm + "\\", StringComparison.OrdinalIgnoreCase))
            {
                return true;
            }
        }
        return false;
    }

    // Validate that elevated staging stays on a local fixed drive and is not placed inside
    // a user-profile directory or world-writable/untrusted directory, while tolerating
    // enterprise dynamic volumes, VDI/ReFS layouts, default non-system drive root ACLs
    // (e.g. D:\ Authenticated Users), and domain ops groups on ProgramData/Program Files.
    internal static void CheckElevatedDirectory(string path, bool stagingLeaf)
    {
        string fullPath = Path.GetFullPath(path);
        string root = Path.GetPathRoot(fullPath);
        if (root == null || root.Length != 3 || root[1] != ':' || GetDriveTypeW(root) != DRIVE_FIXED)
            throw new StagingPolicyException("Elevated setup requires a local fixed drive.");

        var ancestry = new Stack<string>();
        for (string current = fullPath; current != null; current = Path.GetDirectoryName(current)) ancestry.Push(current);
        foreach (string current in ancestry)
        {
            string fsPath = FileSystemPath(current);
            var attributes = File.GetAttributes(fsPath);
            if ((attributes & FileAttributes.Directory) == 0)
                throw new IOException("Not a directory: " + current);
            bool isRoot = string.Equals(current, root, StringComparison.OrdinalIgnoreCase);
            bool leaf = stagingLeaf && string.Equals(current, fullPath, StringComparison.OrdinalIgnoreCase);
            if ((attributes & FileAttributes.ReparsePoint) != 0)
            {
                // Allow standard OS-level ancestor redirects (e.g. C:\Users junction),
                // but still reject reparse points on the staging parent/leaf itself.
                bool isAncestor = !string.Equals(current, fullPath, StringComparison.OrdinalIgnoreCase);
                if (!isAncestor || !IsStandardRedirectAncestor(current))
                    throw new StagingPolicyException("Elevated setup does not use a reparse point: " + current);
            }
            // Non-system fixed volume roots (e.g. D:\) default to Authenticated Users: Modify.
            // Skip ACL/owner enforcement on the volume root itself.
            if (isRoot) continue;

            // Elevated staging should fall back to machine-scoped ProgramData/ProgramFiles
            // rather than staging executable payloads under a user profile (e.g. user TEMP).
            if (IsUnderUserProfile(fullPath))
                throw new StagingPolicyException("Elevated setup does not stage under a user profile directory: " + fullPath);

            var acl = Directory.GetAccessControl(fsPath, AccessControlSections.Owner | AccessControlSections.Access);
            IdentityReference owner = acl.GetOwner(typeof(SecurityIdentifier));
            bool isStandardMachineDir = IsStandardSystemDirectory(current);
            if (!isStandardMachineDir && !IsTrustedDirectoryPrincipal(owner) && !(leaf && IsCurrentElevatedOwner(owner)))
                throw new StagingPolicyException("Untrusted directory owner: " + current);

            var descriptor = new RawSecurityDescriptor(acl.GetSecurityDescriptorBinaryForm(), 0);
            if (descriptor.DiscretionaryAcl == null)
                throw new StagingPolicyException("Unrestricted directory ACL: " + current);

            int unsafeRights = (int)(FileSystemRights.Delete | FileSystemRights.DeleteSubdirectoriesAndFiles
                | FileSystemRights.ChangePermissions | FileSystemRights.TakeOwnership) | 0x50000000; // GENERIC_ALL / GENERIC_WRITE
            if (leaf) unsafeRights |= (int)FileSystemRights.Write;
            foreach (GenericAce ace in descriptor.DiscretionaryAcl)
            {
                var rule = ace as QualifiedAce;
                if (rule == null) continue;
                if (rule.AceQualifier != AceQualifier.AccessAllowed || (rule.AccessMask & unsafeRights) == 0 ||
                    (!leaf && (rule.AceFlags & AceFlags.InheritOnly) != 0) ||
                    IsTrustedDirectoryPrincipal(rule.SecurityIdentifier) ||
                    (leaf && IsCurrentElevatedOwner(rule.SecurityIdentifier))) continue;
                if ((rule.AceFlags & AceFlags.InheritOnly) != 0 && rule.SecurityIdentifier.IsWellKnown(WellKnownSidType.CreatorOwnerSid)) continue;
                // On standard machine directories (ProgramData, Program Files, Windows\Logs),
                // only reject broadly untrusted principals (Everyone / Anonymous / Builtin Users)
                // so domain ops groups or enterprise EDR service accounts do not block install.
                if (isStandardMachineDir && !IsBroadlyUntrustedPrincipal(rule.SecurityIdentifier)) continue;
                // On non-leaf directories, only reject broadly untrusted principals (Everyone/Users/Anonymous),
                // tolerating enterprise domain admin/ops groups and Authenticated Users inherited from D:\.
                if (!leaf && !IsBroadlyUntrustedPrincipal(rule.SecurityIdentifier)) continue;
                throw new StagingPolicyException("Directory ACL grants untrusted write/control: " + current + " (" + rule.SecurityIdentifier + ")");
            }
        }
    }

    public static string DescribeFailure(Exception error)
    {
        var native = error as Win32Exception;
        int? code = native != null ? native.NativeErrorCode :
            ((error.HResult & unchecked((int)0xFFFF0000)) == unchecked((int)0x80070000) ? (int?)(error.HResult & 0xFFFF) : null);
        return error.GetType().Name + " HRESULT=0x" + error.HResult.ToString("X8")
            + (code.HasValue ? " Win32=" + code.Value : "") + ": " + error.Message;
    }

    static string SpecialDirectory(Environment.SpecialFolder folder)
    {
        string path = Environment.GetFolderPath(folder);
        if (string.IsNullOrEmpty(path) || !Path.IsPathRooted(path))
            throw new DirectoryNotFoundException("Windows special folder unavailable: " + folder);
        return path;
    }

    static string InstallParent(string installRoot)
    {
        string full = Path.GetFullPath(installRoot);
        string root = Path.GetPathRoot(full);
        if (string.Equals(full, root, StringComparison.OrdinalIgnoreCase))
            throw new DirectoryNotFoundException("An install root at a volume root has no sibling.");
        return Path.GetDirectoryName(full.TrimEnd('\\', '/'));
    }

    /// Prefer an install-root sibling so same-volume moves stay possible. Always
    /// create exactly one new directory (never accept a pre-existing leaf).
    public static string CreateStagingDirectory(string installRoot, bool elevated, Action<string> report)
    {
        string suffix = "auriga-desktop-setup-" + Guid.NewGuid().ToString("N");
        var failures = new List<string>();
        var tried = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        Func<string, Func<string>, string> attempt = (label, parentPath) =>
        {
            string candidate = "(unresolved)";
            string phase = "resolve";
            try
            {
                candidate = Path.GetFullPath(Path.Combine(parentPath(), suffix));
                if (!tried.Add(candidate)) return null;
                report("staging candidate=" + label + " path=" + candidate);
                string parent = Path.GetDirectoryName(candidate);
                phase = "check-parent";
                if (elevated) CheckElevatedDirectory(parent, false);
                phase = "create-directory";
                if (!CreateDirectory(FileSystemPath(candidate), IntPtr.Zero))
                    throw new Win32Exception(Marshal.GetLastWin32Error());
                if (elevated)
                {
                    phase = "check-created-directory";
                    try { CheckElevatedDirectory(candidate, true); }
                    catch (Exception)
                    {
                        // Fresh and empty; never recurse into a candidate we rejected.
                        try { Directory.Delete(FileSystemPath(candidate), false); } catch (Exception) { }
                        throw;
                    }
                }
                report("staging selected=" + label + " path=" + candidate);
                return candidate;
            }
            catch (Exception error)
            {
                string failure = "staging failed candidate=" + label + " path=" + candidate
                    + " phase=" + phase + " " + DescribeFailure(error);
                failures.Add(failure);
                report(failure);
                return null;
            }
        };
        string selected = string.IsNullOrEmpty(installRoot) ? null : attempt("install-sibling", () => InstallParent(installRoot));
        selected = selected ?? attempt("TEMP", Path.GetTempPath);
        if (elevated)
        {
            // User-profile TEMP usually fails the elevated ACL walk. Prefer
            // machine-scoped parents that Administrators already own.
            selected = selected
                ?? attempt("ProgramData", () => SpecialDirectory(Environment.SpecialFolder.CommonApplicationData))
                ?? attempt("ProgramFiles", NativeProgramFiles);
        }
        else selected = selected ?? attempt("LocalAppData", () => SpecialDirectory(Environment.SpecialFolder.LocalApplicationData));
        if (selected == null) throw new IOException(string.Join(Environment.NewLine, failures.ToArray()));
        return selected;
    }

    // Prepare staging before asking the current application to stop. The caller
    // owns the staging directory only after both steps succeed.
    internal static string PrepareUpgrade(Func<string> prepare, Func<bool> stopExisting, Action<string> cleanup)
    {
        string directory = prepare();
        bool ready = false;
        try
        {
            ready = stopExisting();
            return ready ? directory : null;
        }
        finally { if (!ready) cleanup(directory); }
    }

    public static void DeleteDirectoryBestEffort(string path)
    {
        if (string.IsNullOrEmpty(path)) return;
        // Check/delete both the caller path and the \\?\ form. After legacy
        // System.IO defaults are cached, Directory.Exists("\\?\...") can report
        // false for a directory that still exists at the unprefixed path.
        string original = Path.GetFullPath(path);
        string fsPath = FileSystemPath(original);
        for (int attempt = 0; attempt < 10; attempt++)
        {
            bool present = Directory.Exists(original) || Directory.Exists(fsPath);
            if (!present) return;
            try { if (Directory.Exists(fsPath)) Directory.Delete(fsPath, true); }
            catch (Exception) { }
            try { if (Directory.Exists(original)) Directory.Delete(original, true); }
            catch (Exception) { }
            if (!Directory.Exists(original) && !Directory.Exists(fsPath)) return;
            // AV/search indexers can briefly lock a fresh staging leaf. Move it
            // aside so the original path is free, then keep deleting the rename.
            try
            {
                string live = Directory.Exists(original) ? original
                    : Directory.Exists(fsPath) ? fsPath : null;
                if (live != null)
                {
                    string moved = live.TrimEnd('\\', '/') + ".trash-" + Guid.NewGuid().ToString("N");
                    Directory.Move(live, moved);
                    original = moved.StartsWith("\\\\?\\", StringComparison.Ordinal) ? moved.Substring(4) : moved;
                    fsPath = FileSystemPath(original);
                }
            }
            catch (Exception) { }
            if (attempt < 9) Thread.Sleep(100 * (attempt + 1));
        }
    }

    // Start native PowerShell so install.ps1 sees the same system paths as earlier x64 installs.
    public static string PowerShell { get {
        string system = Environment.Is64BitOperatingSystem && !Environment.Is64BitProcess
            ? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Windows), "Sysnative") : Environment.SystemDirectory;
        return Path.Combine(system, "WindowsPowerShell", "v1.0", "powershell.exe");
    } }

    // Open a unique log before staging. Prefer machine-scoped folders when elevated,
    // then gracefully fall back to %LOCALAPPDATA%\AurigaDesktop\logs -> %TEMP%\AurigaDesktop-logs
    // -> %TEMP% so setup never runs as a black box without a log file.
    public static StreamWriter OpenSetupLog(bool elevated, Action<string> report, out string path)
    {
        path = null;
        var candidates = new List<KeyValuePair<bool, Func<string>>>();
        if (elevated)
        {
            candidates.Add(new KeyValuePair<bool, Func<string>>(true, () => Path.Combine(NativeProgramFiles(), "AurigaDesktop Setup Logs")));
            candidates.Add(new KeyValuePair<bool, Func<string>>(true, () => Path.Combine(SpecialDirectory(Environment.SpecialFolder.Windows), "Logs", "AurigaDesktop")));
            candidates.Add(new KeyValuePair<bool, Func<string>>(true, () => Path.Combine(SpecialDirectory(Environment.SpecialFolder.CommonApplicationData), "AurigaDesktop", "logs")));
        }
        candidates.Add(new KeyValuePair<bool, Func<string>>(false, () => Path.Combine(SpecialDirectory(Environment.SpecialFolder.LocalApplicationData), "AurigaDesktop", "logs")));
        candidates.Add(new KeyValuePair<bool, Func<string>>(false, () => Path.Combine(Path.GetTempPath(), "AurigaDesktop-logs")));
        candidates.Add(new KeyValuePair<bool, Func<string>>(false, Path.GetTempPath));

        string name = "setup-" + DateTime.Now.ToString("yyyyMMdd-HHmmss") + "-" + Guid.NewGuid().ToString("N") + ".log";
        foreach (var entry in candidates)
        {
            string candidate = "(unresolved)";
            try
            {
                string parent = Path.GetFullPath(entry.Value());
                candidate = Path.Combine(parent, name);
                if (entry.Key)
                {
                    string grandParent = Path.GetDirectoryName(parent);
                    if (!string.IsNullOrEmpty(grandParent) && Directory.Exists(FileSystemPath(grandParent)))
                        CheckElevatedDirectory(grandParent, false);
                    Directory.CreateDirectory(FileSystemPath(parent));
                }
                else
                {
                    Directory.CreateDirectory(FileSystemPath(parent));
                }
                var stream = new FileStream(FileSystemPath(candidate), FileMode.CreateNew, FileAccess.Write, FileShare.Read);
                try
                {
                    var writer = new StreamWriter(stream, Encoding.UTF8) { AutoFlush = true };
                    path = candidate;
                    return writer;
                }
                catch (Exception) { stream.Dispose(); throw; }
            }
            catch (Exception error) { report("log failed path=" + candidate + " " + DescribeFailure(error)); }
        }
        return null;
    }

    static readonly object ChildEnvironmentLock = new object();

    static Process StartWithScratch(ProcessStartInfo info, string scratch)
    {
        // Framework's ProcessStartInfo.EnvironmentVariables throws when the incoming
        // environment contains case-duplicate names (seen with NO_PROXY/no_proxy).
        // Let Windows inherit that environment natively; restore this process's two
        // TEMP variables as soon as the child has inherited its own environment block.
        lock (ChildEnvironmentLock)
        {
            string oldTemp = Environment.GetEnvironmentVariable("TEMP");
            string oldTmp = Environment.GetEnvironmentVariable("TMP");
            try
            {
                Environment.SetEnvironmentVariable("TEMP", scratch);
                Environment.SetEnvironmentVariable("TMP", scratch);
                return Process.Start(info);
            }
            finally
            {
                Environment.SetEnvironmentVariable("TMP", oldTmp);
                Environment.SetEnvironmentVariable("TEMP", oldTemp);
            }
        }
    }

    public static int Run(string file, string arguments, Action<string> onLine, string staging)
    {
        var info = new ProcessStartInfo(file, arguments)
        {
            UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true, RedirectStandardError = true,
            StandardOutputEncoding = Encoding.UTF8, StandardErrorEncoding = Encoding.UTF8,
        };
        // PowerShell, Node and the install smoke check must not reuse a rejected
        // user TEMP. Leave the caller's and machine's environment unchanged.
        string scratch = Path.Combine(staging, "scratch");
        Directory.CreateDirectory(FileSystemPath(scratch));
        using (var p = StartWithScratch(info, scratch))
        {
            p.OutputDataReceived += delegate (object sender, DataReceivedEventArgs e) { if (e.Data == null) return; if (onLine != null) onLine(e.Data); else Console.WriteLine(e.Data); };
            p.ErrorDataReceived += delegate (object sender, DataReceivedEventArgs e) { if (e.Data == null) return; if (onLine != null) onLine("[stderr] " + e.Data); else Console.Error.WriteLine(e.Data); };
            p.BeginOutputReadLine();
            p.BeginErrorReadLine();
            p.WaitForExit();
            return p.ExitCode;
        }
    }

    static readonly Regex SafeRegistryKeyRegex = new Regex("^[A-Za-z0-9._-]{1,64}$");
    static readonly Regex SafeIconNameRegex = new Regex("^auriga(-icon-[0-9a-f]{64})?\\.ico$");

    public static bool CanRunNativeInstall(string package)
    {
        if (string.Equals(Environment.GetEnvironmentVariable("AURIGA_SETUP_USE_POWERSHELL"), "1", StringComparison.Ordinal))
            return false;
        string payload = Path.Combine(package, "payload");
        return File.Exists(FileSystemPath(Path.Combine(payload, "upstream", "node", "node.exe")))
            && File.Exists(FileSystemPath(Path.Combine(payload, "auriga", "runtime", "cli.mjs")));
    }

    public static string ResolveFullPathArg(string path)
    {
        if (string.IsNullOrEmpty(path)) return path;
        string clean = SanitizePathArgument(path);
        if (string.IsNullOrEmpty(clean)) return clean;
        string full = Path.GetFullPath(clean);
        string root = Path.GetPathRoot(full);
        return string.Equals(full, root, StringComparison.OrdinalIgnoreCase) ? full : full.TrimEnd('\\');
    }

    static bool ParseSwitchInlineValue(string inlineVal)
    {
        if (inlineVal == null) return true;
        string trimmed = inlineVal.Trim();
        if (trimmed.Equals("$false", StringComparison.OrdinalIgnoreCase)
            || trimmed.Equals("false", StringComparison.OrdinalIgnoreCase)
            || trimmed == "0")
            return false;
        return true;
    }

    static string NormalizeComparePath(string path)
    {
        if (string.IsNullOrEmpty(path)) return "";
        try
        {
            string clean = SanitizePathArgument(path);
            if (string.IsNullOrEmpty(clean) || !Path.IsPathRooted(clean)) return "";
            string full = Path.GetFullPath(clean);
            string root = Path.GetPathRoot(full);
            return string.Equals(full, root, StringComparison.OrdinalIgnoreCase) ? full : full.TrimEnd('\\');
        }
        catch (Exception) { return ""; }
    }

    static bool SameWindowsPath(string a, string b)
    {
        string na = NormalizeComparePath(a);
        string nb = NormalizeComparePath(b);
        return na.Length > 0 && string.Equals(na, nb, StringComparison.OrdinalIgnoreCase);
    }

    static bool IsLauncherTarget(string target, string root)
    {
        if (string.IsNullOrEmpty(target) || string.IsNullOrEmpty(root)) return false;
        return SameWindowsPath(target, Path.Combine(root, "bin", "AurigaDesktop.exe"))
            || SameWindowsPath(target, Path.Combine(root, "bin", "auriga-desktop.cmd"));
    }

    static string RootHashSuffix(string root)
    {
        string canonical = NormalizeComparePath(root).ToLowerInvariant();
        using (var sha = SHA256.Create())
            return BitConverter.ToString(sha.ComputeHash(Encoding.UTF8.GetBytes(canonical)), 0, 8).Replace("-", "");
    }

    static string InstalledIcon(string helper, string installDir, string surface)
    {
        if (!string.IsNullOrEmpty(helper) && File.Exists(FileSystemPath(helper)))
        {
            string name;
            if (RunHelperCapture(helper, new[] { "shortcut-icon", installDir, surface }, out name) == 0 &&
                SafeIconNameRegex.IsMatch(name.Trim()))
                return Path.Combine(installDir, "bin", name.Trim());
        }
        return Path.Combine(installDir, "bin", "auriga.ico");
    }

    static int RunHelperCapture(string helperExe, string[] helperArgs, out string stdout, int timeoutMs = 60000)
    {
        stdout = "";
        if (string.IsNullOrEmpty(helperExe) || !File.Exists(FileSystemPath(helperExe))) return -1;
        var info = new ProcessStartInfo(helperExe, string.Join(" ", Array.ConvertAll(helperArgs, Quote)))
        {
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            StandardOutputEncoding = Encoding.UTF8,
            StandardErrorEncoding = Encoding.UTF8,
        };
        using (var p = Process.Start(info))
        {
            var outBuf = new StringBuilder();
            p.OutputDataReceived += (s, e) => { if (e.Data != null) outBuf.AppendLine(e.Data); };
            p.ErrorDataReceived += (s, e) => { };
            p.BeginOutputReadLine();
            p.BeginErrorReadLine();
            if (!p.WaitForExit(timeoutMs))
            {
                try { p.Kill(); } catch (Exception) { }
                return -1;
            }
            p.WaitForExit();
            stdout = outBuf.ToString();
            return p.ExitCode;
        }
    }

    static Dictionary<string, object> ReadJsonObject(string path)
    {
        if (string.IsNullOrEmpty(path) || !File.Exists(FileSystemPath(path))) return null;
        string raw = File.ReadAllText(FileSystemPath(path), Encoding.UTF8);
        if (raw.Length > 0 && raw[0] == '\uFEFF') raw = raw.Substring(1);
        var serializer = new JavaScriptSerializer { MaxJsonLength = 33554432 };
        return serializer.Deserialize<Dictionary<string, object>>(raw);
    }

    static string GetStringField(Dictionary<string, object> map, string key)
    {
        object value;
        if (map == null || !map.TryGetValue(key, out value) || value == null) return null;
        return Convert.ToString(value);
    }

    static List<string> GetStringListField(Dictionary<string, object> map, string key)
    {
        var result = new List<string>();
        object value;
        if (map == null || !map.TryGetValue(key, out value) || value == null) return result;
        if (value is string)
        {
            result.Add((string)value);
            return result;
        }
        var arr = value as object[];
        if (arr != null)
        {
            foreach (object item in arr)
            {
                string s = item as string;
                if (!string.IsNullOrEmpty(s)) result.Add(s);
            }
            return result;
        }
        var list = value as System.Collections.ArrayList;
        if (list != null)
        {
            foreach (object item in list)
            {
                string s = item as string;
                if (!string.IsNullOrEmpty(s)) result.Add(s);
            }
        }
        return result;
    }

    static string ReadShortcutTargetViaHelper(string helperExe, string linkPath)
    {
        string output;
        if (RunHelperCapture(helperExe, new[] { "shortcut-get", linkPath }, out output) == 0)
            return output.Trim();
        return "";
    }

    static string FindShortcutPathViaHelper(string helperExe, string dir, string label, string root, string suffix)
    {
        string available = null;
        foreach (string name in new[] { label + ".lnk", label + " (" + suffix + ").lnk" })
        {
            string candidate = Path.Combine(dir, name);
            string fsCandidate = FileSystemPath(candidate);
            if (!File.Exists(fsCandidate) && !Directory.Exists(fsCandidate))
            {
                if (available == null) available = candidate;
                continue;
            }
            if (File.Exists(fsCandidate))
            {
                string existingTarget = ReadShortcutTargetViaHelper(helperExe, candidate);
                if (IsLauncherTarget(existingTarget, root)) return candidate;
            }
        }
        if (available != null) return available;
        throw new IOException("Desktop shortcut name already belongs to another application.");
    }

    static void WithShellIntegrationLock(Action action)
    {
        Mutex mutex = null;
        bool held = false;
        try
        {
            using (var identity = WindowsIdentity.GetCurrent())
            {
                string sid = identity.User != null ? identity.User.Value : "";
                if (!string.IsNullOrEmpty(sid))
                {
                    mutex = new Mutex(false, "Global\\AurigaDesktop-ShellIntegration-" + sid);
                    try { held = mutex.WaitOne(15000); }
                    catch (AbandonedMutexException) { held = true; }
                }
            }
        }
        catch (Exception)
        {
            if (mutex != null) { mutex.Dispose(); mutex = null; }
            held = false;
        }
        try
        {
            action();
        }
        finally
        {
            if (mutex != null)
            {
                if (held) { try { mutex.ReleaseMutex(); } catch (Exception) { } }
                mutex.Dispose();
            }
        }
    }

    static string ResolveDesktopStartupCommand(string root)
    {
        string currentFile = Path.Combine(root, "current.txt");
        if (File.Exists(FileSystemPath(currentFile)))
        {
            string[] lines = File.ReadAllLines(FileSystemPath(currentFile), Encoding.UTF8);
            string ver = lines.Length > 0 ? lines[0].TrimStart('\uFEFF').Trim() : null;
            if (IsSafeVersionId(ver))
            {
                string tray = Path.Combine(root, "versions", ver, "auriga", "tray", "AurigaDesktop.exe");
                if (File.Exists(FileSystemPath(tray))) return "\"" + tray + "\" /autostart";
            }
        }
        string entry = Path.Combine(root, "bin", "auriga-autostart.ps1");
        return "\"" + PowerShell + "\" -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File \"" + entry + "\"";
    }

    static string GetRegisteredUninstallLocation(string registryKey)
    {
        using (var hkcu = RegistryKey.OpenBaseKey(RegistryHive.CurrentUser, RegistryView.Registry64))
        using (var key = hkcu.OpenSubKey("Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\" + registryKey))
        {
            if (key == null) return null;
            return Convert.ToString(key.GetValue("InstallLocation", ""));
        }
    }

    /// Native PowerShell-free installation path: invokes bundled node.exe + cli.mjs directly
    /// and performs post-install ACL/shortcuts/registry integration via auriga-win-helper.exe
    /// and .NET Registry APIs. Avoids spawning powershell.exe -ExecutionPolicy Bypass.
    public static int RunNativeInstall(string package, string[] args, string staging, Action<string> log, Action<string> onLine)
    {
        string payload = Path.Combine(package, "payload");
        string nodeExe = Path.Combine(payload, "upstream", "node", "node.exe");
        string cliMjs = Path.Combine(payload, "auriga", "runtime", "cli.mjs");

        string installDir = null;
        string dataHome = null;
        bool explicitDataHome = false;
        string platformOrigin = Environment.GetEnvironmentVariable("AURIGA_PLATFORM_ORIGIN");
        string platformAccessMode = null;
        string confirmPlatformOrigin = null;
        string startMenuDir = SanitizePathArgument(Environment.GetEnvironmentVariable("AURIGA_START_MENU_DIR"));
        string desktopDir = SanitizePathArgument(Environment.GetEnvironmentVariable("AURIGA_DESKTOP_DIR"));
        string registryKey = RegistryUninstallName();
        string locale = Environment.GetEnvironmentVariable("AURIGA_INSTALL_LOCALE");
        string cancelFile = null;
        bool noDesktopShortcut = false;
        bool explicitNoDesktopShortcut = false;
        bool noShortcuts = false;
        bool autostart = false;
        bool noAutostart = false;
        bool progress = false;
        bool movePayload = false;
        bool archiveVerified = false;

        if (args != null)
        {
            for (int i = 0; i < args.Length; i++)
            {
                string raw = args[i] ?? "";
                string key = raw;
                string inlineVal = null;
                int colon = raw.IndexOf(':');
                if (colon > 1 && raw.StartsWith("-", StringComparison.Ordinal))
                {
                    key = raw.Substring(0, colon);
                    inlineVal = raw.Substring(colon + 1);
                }
                Func<string> nextVal = () =>
                {
                    if (inlineVal != null) return inlineVal;
                    if (i + 1 < args.Length) return args[++i];
                    return "";
                };
                if (key.Equals("-InstallDir", StringComparison.OrdinalIgnoreCase)) installDir = SanitizePathArgument(nextVal());
                else if (key.Equals("-DataHome", StringComparison.OrdinalIgnoreCase)) { dataHome = SanitizePathArgument(nextVal()); explicitDataHome = true; }
                else if (key.Equals("-PlatformOrigin", StringComparison.OrdinalIgnoreCase)) platformOrigin = nextVal();
                else if (key.Equals("-PlatformAccessMode", StringComparison.OrdinalIgnoreCase)) platformAccessMode = nextVal();
                else if (key.Equals("-ConfirmPlatformOrigin", StringComparison.OrdinalIgnoreCase)) confirmPlatformOrigin = nextVal();
                else if (key.Equals("-StartMenuDir", StringComparison.OrdinalIgnoreCase)) startMenuDir = SanitizePathArgument(nextVal());
                else if (key.Equals("-DesktopDir", StringComparison.OrdinalIgnoreCase)) desktopDir = SanitizePathArgument(nextVal());
                else if (key.Equals("-RegistryKey", StringComparison.OrdinalIgnoreCase)) registryKey = nextVal();
                else if (key.Equals("-Locale", StringComparison.OrdinalIgnoreCase)) locale = nextVal();
                else if (key.Equals("-CancelFile", StringComparison.OrdinalIgnoreCase)) cancelFile = nextVal();
                else if (key.Equals("-NoDesktopShortcut", StringComparison.OrdinalIgnoreCase)) { noDesktopShortcut = ParseSwitchInlineValue(inlineVal); explicitNoDesktopShortcut = true; }
                else if (key.Equals("-NoShortcuts", StringComparison.OrdinalIgnoreCase)) noShortcuts = ParseSwitchInlineValue(inlineVal);
                else if (key.Equals("-Autostart", StringComparison.OrdinalIgnoreCase)) autostart = ParseSwitchInlineValue(inlineVal);
                else if (key.Equals("-NoAutostart", StringComparison.OrdinalIgnoreCase)) noAutostart = ParseSwitchInlineValue(inlineVal);
                else if (key.Equals("-Progress", StringComparison.OrdinalIgnoreCase)) progress = ParseSwitchInlineValue(inlineVal);
                else if (key.Equals("-MovePayload", StringComparison.OrdinalIgnoreCase)) movePayload = ParseSwitchInlineValue(inlineVal);
                else if (key.Equals("-ArchiveVerified", StringComparison.OrdinalIgnoreCase)) archiveVerified = ParseSwitchInlineValue(inlineVal);
            }
        }

        if (string.IsNullOrEmpty(installDir))
            installDir = ResolveSilentInstallDir(null);
        installDir = ResolveFullPathArg(installDir);

        string stateFile = Path.Combine(installDir, "install.json");
        bool upgrading = File.Exists(FileSystemPath(stateFile));

        if (string.IsNullOrEmpty(dataHome))
        {
            string envDataHome = SanitizePathArgument(Environment.GetEnvironmentVariable("AURIGA_DATA_HOME"));
            if (!string.IsNullOrEmpty(envDataHome)) dataHome = envDataHome;
        }
        if (upgrading && !explicitDataHome && string.IsNullOrEmpty(Environment.GetEnvironmentVariable("AURIGA_DATA_HOME")))
        {
            var oldState = ReadJsonObject(stateFile);
            string prevDataHome = GetStringField(oldState, "dataHome");
            if (!string.IsNullOrEmpty(prevDataHome)) dataHome = prevDataHome;
        }
        if (string.IsNullOrEmpty(dataHome)) dataHome = DefaultDataHome();
        dataHome = ResolveFullPathArg(dataHome);

        if (string.IsNullOrEmpty(startMenuDir))
            startMenuDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "Microsoft", "Windows", "Start Menu", "Programs");
        startMenuDir = ResolveFullPathArg(startMenuDir);

        if (string.IsNullOrEmpty(desktopDir))
            desktopDir = Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory);
        if (!string.IsNullOrEmpty(desktopDir))
            desktopDir = ResolveFullPathArg(desktopDir);

        var cliArgs = new List<string> { cliMjs, "install", "--payload", payload, "--root", installDir, "--data-home", dataHome };
        if (progress) cliArgs.Add("--progress");
        if (movePayload) cliArgs.Add("--move-payload");
        if (archiveVerified) cliArgs.Add("--archive-verified");
        if (!string.IsNullOrEmpty(cancelFile)) { cliArgs.Add("--cancel-file"); cliArgs.Add(cancelFile); }
        if (!string.IsNullOrEmpty(platformOrigin)) { cliArgs.Add("--platform-origin"); cliArgs.Add(platformOrigin); }
        if (!string.IsNullOrEmpty(platformAccessMode)) { cliArgs.Add("--platform-access-mode"); cliArgs.Add(platformAccessMode); }
        if (!string.IsNullOrEmpty(confirmPlatformOrigin)) { cliArgs.Add("--confirm-platform-origin"); cliArgs.Add(confirmPlatformOrigin); }
        if (!string.IsNullOrEmpty(locale)) { cliArgs.Add("--locale"); cliArgs.Add(locale); }

        string nodeArgLine = string.Join(" ", Array.ConvertAll(cliArgs.ToArray(), Quote));
        int exitCode = Run(nodeExe, nodeArgLine, onLine, staging);
        if (exitCode == 2 && !string.IsNullOrEmpty(cancelFile)) return 2;
        if (exitCode != 0) return exitCode;

        // Post-install ACL maintenance (best-effort)
        string currentVersion = null;
        string installedHelper = null;
        try
        {
            var installedState = ReadJsonObject(stateFile);
            currentVersion = GetStringField(installedState, "current");
            if (IsSafeVersionId(currentVersion))
            {
                installedHelper = Path.Combine(installDir, "versions", currentVersion, "auriga", "runtime", "auriga-win-helper.exe");
                if (File.Exists(FileSystemPath(installedHelper)))
                {
                    foreach (string p in new[] { installDir, dataHome })
                    {
                        if (string.IsNullOrEmpty(p) || !Directory.Exists(FileSystemPath(p))) continue;
                        string ignored;
                        int rc = RunHelperCapture(installedHelper, new[] { "grant-modify", p }, out ignored);
                        if (rc != 0) log("warn: auriga-win-helper grant-modify returned " + rc + " for " + p);
                    }
                }
            }
        }
        catch (Exception ex)
        {
            log("warn: Failed to grant user maintenance permissions: " + DescribeFailure(ex));
        }

        // Shell integration (best-effort: core installation already succeeded)
        WithShellIntegrationLock(() =>
        {
        try
        {
            if (!IsSafeVersionId(currentVersion))
            {
                var installedState = ReadJsonObject(stateFile);
                currentVersion = GetStringField(installedState, "current");
            }
            if (!IsSafeVersionId(currentVersion))
                throw new InvalidOperationException("Invalid installed version id in install.json.");
            if (string.IsNullOrEmpty(installedHelper))
                installedHelper = Path.Combine(installDir, "versions", currentVersion, "auriga", "runtime", "auriga-win-helper.exe");
            string versionDir = Path.Combine(installDir, "versions", currentVersion);
            var manifest = ReadJsonObject(Path.Combine(versionDir, "manifest.json"));
            string ico = InstalledIcon(installedHelper, installDir, "shell");
            string appIcon = InstalledIcon(installedHelper, installDir, "apps");
            string exeLauncher = Path.Combine(installDir, "bin", "AurigaDesktop.exe");
            string launcher = File.Exists(FileSystemPath(exeLauncher))
                ? exeLauncher
                : Path.Combine(installDir, "bin", "auriga-desktop.cmd");
            string removeTarget = Path.Combine(installDir, "bin", "uninstall.cmd");
            string suffix = RootHashSuffix(installDir);
            var links = new List<string>();
            Dictionary<string, object> oldShell = null;
            if (upgrading)
            {
                // Only this optional inventory is recoverable. Read it after
                // the core switch, under the same lock as shell.json writes.
                try { oldShell = ReadJsonObject(Path.Combine(installDir, "shell.json")); }
                catch (Exception) { log("warn: Checking existing shortcuts by target (unreadable shell.json)."); }
                try
                {
                    string output;
                    string[] request = { "shortcut-integrate", installDir, startMenuDir, desktopDir ?? "" };
                    if (RunHelperCapture(installedHelper, request, out output, 5000) == 0)
                    {
                        var found = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(output);
                        links.AddRange(GetStringListField(found, "shortcuts"));
                    }
                    else log("warn: Shortcut refresh deferred until tray startup.");
                }
                catch (Exception) { log("warn: Could not recover previous shortcut locations."); }
            }

            if (oldShell != null)
            {
                foreach (string existingLink in GetStringListField(oldShell, "shortcuts"))
                {
                    if (!existingLink.EndsWith(".lnk", StringComparison.OrdinalIgnoreCase)) continue;
                    if (!File.Exists(FileSystemPath(existingLink)) || links.Exists(x => SameWindowsPath(x, existingLink))) continue;
                    string target = ReadShortcutTargetViaHelper(installedHelper, existingLink);
                    if (IsLauncherTarget(target, installDir))
                    {
                        if (!links.Exists(x => SameWindowsPath(x, existingLink))) links.Add(existingLink);
                    }
                    else if (SameWindowsPath(target, removeTarget))
                    {
                        try { File.Delete(FileSystemPath(existingLink)); } catch (Exception) { }
                        if (File.Exists(FileSystemPath(existingLink)) && !links.Exists(x => SameWindowsPath(x, existingLink)))
                            links.Add(existingLink);
                    }
                }
            }

            if (upgrading && !explicitNoDesktopShortcut && !string.IsNullOrEmpty(desktopDir))
                noDesktopShortcut = !links.Exists(link => SameWindowsPath(Path.GetDirectoryName(link), desktopDir));

            if (!noShortcuts && !string.IsNullOrEmpty(installedHelper) && File.Exists(FileSystemPath(installedHelper)))
            {
                try
                {
                    var shortcutDirs = new List<string> { startMenuDir };
                    if (!noDesktopShortcut && !string.IsNullOrEmpty(desktopDir)) shortcutDirs.Add(desktopDir);
                    foreach (string dir in shortcutDirs)
                    {
                        Directory.CreateDirectory(FileSystemPath(dir));
                        string linkPath = FindShortcutPathViaHelper(installedHelper, dir, Brand, installDir, suffix);
                        string ignored;
                        int scRc = RunHelperCapture(installedHelper, new[] { "shortcut-save", linkPath, launcher, installDir, Brand, ico }, out ignored);
                        if (scRc != 0) throw new IOException("shortcut-save exited with " + scRc);
                        string oldPath = Path.Combine(dir, "Auriga Desktop.lnk");
                        if (File.Exists(FileSystemPath(oldPath)))
                        {
                            string oldTarget = ReadShortcutTargetViaHelper(installedHelper, oldPath);
                            if (IsLauncherTarget(oldTarget, installDir))
                                try { File.Delete(FileSystemPath(oldPath)); } catch (Exception) { }
                        }
                        if (!links.Exists(x => SameWindowsPath(x, linkPath))) links.Add(linkPath);
                    }
                    string removeLabel = "\u5378\u8f7d " + Brand;
                    foreach (string legacyName in new[] { removeLabel + ".lnk", removeLabel + " (" + suffix + ").lnk" })
                    {
                        string legacyLink = Path.Combine(startMenuDir, legacyName);
                        if (File.Exists(FileSystemPath(legacyLink))
                            && SameWindowsPath(ReadShortcutTargetViaHelper(installedHelper, legacyLink), removeTarget))
                        {
                            try { File.Delete(FileSystemPath(legacyLink)); } catch (Exception) { }
                        }
                    }
                }
                catch (Exception ex)
                {
                    log("warn: Shortcut creation failed (non-fatal; continuing registration): " + DescribeFailure(ex));
                }
            }

            try
            {
                string oldRegKey = GetStringField(oldShell, "registryKey");
                if (!string.IsNullOrEmpty(oldRegKey) && SafeRegistryKeyRegex.IsMatch(oldRegKey))
                    registryKey = oldRegKey;
                if (string.IsNullOrEmpty(registryKey) || !SafeRegistryKeyRegex.IsMatch(registryKey))
                    throw new InvalidOperationException("Invalid Desktop registry key.");
                string existingLoc = GetRegisteredUninstallLocation(registryKey);
                if (!string.IsNullOrEmpty(existingLoc) && !SameWindowsPath(existingLoc, installDir))
                {
                    registryKey = "AurigaDesktop-" + suffix;
                    existingLoc = GetRegisteredUninstallLocation(registryKey);
                    if (!string.IsNullOrEmpty(existingLoc) && !SameWindowsPath(existingLoc, installDir))
                        throw new InvalidOperationException("Desktop registry key already belongs to another install.");
                }
                string uninstallCmd = "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File \"" + Path.Combine(installDir, "bin", "uninstall.ps1") + "\"";
                long totalBytes = 0;
                object filesObj;
                if (manifest != null && manifest.TryGetValue("files", out filesObj))
                {
                    var filesArr = filesObj as System.Collections.IEnumerable;
                    if (filesArr != null)
                    {
                        foreach (object item in filesArr)
                        {
                            var entry = item as Dictionary<string, object>;
                            object sz;
                            if (entry != null && entry.TryGetValue("size", out sz) && sz != null)
                                totalBytes += Convert.ToInt64(sz, CultureInfo.InvariantCulture);
                        }
                    }
                }
                object sizeObj;
                if (manifest != null && manifest.TryGetValue("size", out sizeObj))
                {
                    var sizeMap = sizeObj as Dictionary<string, object>;
                    object afterTrim;
                    if (sizeMap != null && sizeMap.TryGetValue("afterTrim", out afterTrim) && afterTrim != null)
                        totalBytes += Convert.ToInt64(afterTrim, CultureInfo.InvariantCulture);
                }
                using (var hkcu = RegistryKey.OpenBaseKey(RegistryHive.CurrentUser, RegistryView.Registry64))
                {
                    using (var unKey = hkcu.CreateSubKey("Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\" + registryKey))
                    {
                        unKey.SetValue("DisplayName", Brand, RegistryValueKind.String);
                        unKey.SetValue("DisplayVersion", GetStringField(manifest, "bundleVersion") ?? "", RegistryValueKind.String);
                        unKey.SetValue("Publisher", Publisher, RegistryValueKind.String);
                        unKey.SetValue("DisplayIcon", appIcon, RegistryValueKind.String);
                        unKey.SetValue("InstallDate", DateTime.Now.ToString("yyyyMMdd", CultureInfo.InvariantCulture), RegistryValueKind.String);
                        unKey.SetValue("InstallLocation", installDir, RegistryValueKind.String);
                        unKey.SetValue("UninstallString", uninstallCmd, RegistryValueKind.String);
                        unKey.SetValue("QuietUninstallString", uninstallCmd + " -Quiet", RegistryValueKind.String);
                        unKey.SetValue("EstimatedSize", (int)Math.Min(int.MaxValue, totalBytes / 1024), RegistryValueKind.DWord);
                        unKey.SetValue("NoModify", 1, RegistryValueKind.DWord);
                        unKey.SetValue("NoRepair", 1, RegistryValueKind.DWord);
                    }
                    if (autostart)
                    {
                        using (var runKey = hkcu.CreateSubKey("Software\\Microsoft\\Windows\\CurrentVersion\\Run"))
                            runKey.SetValue(registryKey, ResolveDesktopStartupCommand(installDir), RegistryValueKind.String);
                    }
                    else if (noAutostart)
                    {
                        using (var runKey = hkcu.OpenSubKey("Software\\Microsoft\\Windows\\CurrentVersion\\Run", true))
                        {
                            if (runKey != null)
                            {
                                string existingAuto = Convert.ToString(runKey.GetValue(registryKey, ""));
                                if (!string.IsNullOrEmpty(existingAuto) && OwnsStartupCommand(existingAuto, installDir))
                                    runKey.DeleteValue(registryKey, false);
                            }
                        }
                    }
                }
            }
            finally
            {
                var shellDoc = new Dictionary<string, object>
                {
                    { "shortcuts", links.ToArray() },
                    { "registryKey", registryKey },
                };
                string shellJson = new JavaScriptSerializer().Serialize(shellDoc);
                string shellJsonPath = FileSystemPath(Path.Combine(installDir, "shell.json"));
                for (int attempt = 0; attempt < 6; attempt++)
                {
                    try
                    {
                        File.WriteAllText(shellJsonPath, shellJson, new UTF8Encoding(false));
                        break;
                    }
                    catch (Exception ex)
                    {
                        if (!(ex is IOException || ex is UnauthorizedAccessException) || attempt >= 5) throw;
                        Thread.Sleep(150 * (attempt + 1));
                    }
                }
            }
            try { SHChangeNotify(0x08000000, 0x0000, IntPtr.Zero, IntPtr.Zero); } catch (Exception) { }
        }
        catch (Exception ex)
        {
            string warn = "WARNING: Shell integration failed (non-fatal; core install succeeded): " + ex.Message;
            log(warn);
            if (onLine != null) onLine("[stderr] " + warn);
        }
        });

        string doneLine = "Installed " + Brand + " to " + installDir + ". Start with: " + Path.Combine(installDir, "bin", "auriga-desktop.cmd");
        if (onLine != null) onLine(doneLine);
        return 0;
    }

    /// Same instance names as the tray: Local\AurigaDesktop-<16 hex of SHA-256(lower root)>.
    public static string Key(string root)
    {
        string normal = Path.GetFullPath(root).TrimEnd('\\').ToLowerInvariant();
        using (var sha = SHA256.Create())
            return "Local\\AurigaDesktop-" + BitConverter.ToString(sha.ComputeHash(Encoding.UTF8.GetBytes(normal)), 0, 8).Replace("-", "");
    }

    /// Ask a running tray of this root to exit (it stops DSH) and wait for its lock.
    public static bool StopRunning(string root, int seconds)
    {
        return StopRunning(root, seconds, null);
    }

    public static bool StopRunning(string root, int seconds, Func<bool> cancelled)
    {
        if (cancelled != null && cancelled()) throw new OperationCanceledException();
        string key = Key(root);
        EventWaitHandle exit;
        if (EventWaitHandle.TryOpenExisting(key + "-exit", EventWaitHandleRights.Modify, out exit))
            using (exit) exit.Set();
        DateTime until = DateTime.UtcNow.AddSeconds(seconds);
        for (;;)
        {
            if (cancelled != null && cancelled()) throw new OperationCanceledException();
            Mutex trayLock;
            if (!Mutex.TryOpenExisting(key, MutexRights.Synchronize | MutexRights.Modify, out trayLock))
                return true;
            using (var mutex = trayLock)
            {
                bool owned;
                try { owned = mutex.WaitOne(0); } catch (AbandonedMutexException) { owned = true; }
                if (owned) { mutex.ReleaseMutex(); break; }
            }
            if (DateTime.UtcNow >= until) return false;
            Thread.Sleep(250);
        }
        // The installer core checks the legacy session and writer identities.
        return true;
    }

    public static bool OwnsStartupCommand(string command, string root)
    {
        if (string.IsNullOrEmpty(command) || string.IsNullOrEmpty(root)) return false;
        string canonical = Path.GetFullPath(root).TrimEnd('\\');
        string script = Path.Combine(canonical, "bin", "auriga-autostart.ps1");
        if (command.IndexOf("\"" + script + "\"", StringComparison.OrdinalIgnoreCase) >= 0) return true;
        string versions = Regex.Escape(Path.Combine(canonical, "versions").TrimEnd('\\'));
        return Regex.IsMatch(command, "^\"(" + versions + "\\\\[A-Za-z0-9._-]+\\\\auriga\\\\tray\\\\AurigaDesktop\\.exe)\" /autostart$", RegexOptions.IgnoreCase);
    }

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

    /// Strip --lang= / /LANG= so they are never bound positionally to install.ps1's
    /// $DataHome parameter, and forward them as -Locale when -Locale is not already set.
    public static string[] NormalizeSilentLanguageArgs(string[] args)
    {
        var output = new List<string>();
        bool hasExplicitLocale = false;
        string fromLangFlag = null;
        if (args != null)
        {
            for (int i = 0; i < args.Length; i++)
            {
                string arg = args[i];
                if (arg.Equals("-Locale", StringComparison.OrdinalIgnoreCase))
                {
                    hasExplicitLocale = true;
                    output.Add(arg);
                    if (i + 1 < args.Length) output.Add(args[++i]);
                    continue;
                }
                if (arg.StartsWith("-Locale:", StringComparison.OrdinalIgnoreCase))
                {
                    hasExplicitLocale = true;
                    output.Add(arg);
                    continue;
                }
                if (arg.StartsWith("--lang=", StringComparison.OrdinalIgnoreCase) ||
                    arg.StartsWith("/LANG=", StringComparison.OrdinalIgnoreCase))
                {
                    string parsed = NormalizeLocaleTag(arg.Substring(arg.IndexOf('=') + 1));
                    if (parsed != null) fromLangFlag = parsed;
                    continue;
                }
                output.Add(arg);
            }
        }
        if (!hasExplicitLocale)
        {
            string resolved = fromLangFlag ?? NormalizeLocaleTag(Environment.GetEnvironmentVariable("AURIGA_SETUP_LANG"));
            if (resolved != null)
            {
                output.Add("-Locale");
                output.Add(resolved);
            }
        }
        return output.ToArray();
    }

    public static string ExtractLocaleFromPatch(string source)
    {
        if (string.IsNullOrEmpty(source)) return null;
        string trimmed = source.TrimStart();
        if (trimmed.StartsWith("[", StringComparison.Ordinal))
        {
            try
            {
                var serializer = new JavaScriptSerializer();
                var list = serializer.Deserialize<object[]>(trimmed);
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

    public static string ReadInstalledLocalePreference()
    {
        try
        {
            string dataHome = null;
            string existing = FindExistingInstallRoot();
            if (!string.IsNullOrEmpty(existing))
            {
                string stateFile = Path.Combine(existing, "install.json");
                if (File.Exists(stateFile))
                {
                    var state = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(
                        File.ReadAllText(stateFile, Encoding.UTF8));
                    object dh;
                    if (state != null && state.TryGetValue("dataHome", out dh) && dh != null)
                        dataHome = Convert.ToString(dh);
                }
            }
            if (string.IsNullOrEmpty(dataHome)) dataHome = DefaultDataHome();
            string patchFile = Path.Combine(dataHome, "cordis.patch.yml");
            if (!File.Exists(patchFile)) return null;
            return ExtractLocaleFromPatch(File.ReadAllText(patchFile, Encoding.UTF8));
        }
        catch (Exception) { return null; }
    }

    public static bool HasExplicitLanguageOverride(string[] args)
    {
        string envLang = Environment.GetEnvironmentVariable("AURIGA_SETUP_LANG");
        if (NormalizeLocaleTag(envLang) != null) return true;
        if (args != null)
        {
            for (int i = 0; i < args.Length; i++)
            {
                string arg = args[i];
                if (arg.StartsWith("--lang=", StringComparison.OrdinalIgnoreCase) ||
                    arg.StartsWith("/LANG=", StringComparison.OrdinalIgnoreCase))
                {
                    if (NormalizeLocaleTag(arg.Substring(arg.IndexOf('=') + 1)) != null) return true;
                }
                if (arg.Equals("-Locale", StringComparison.OrdinalIgnoreCase) && i + 1 < args.Length)
                {
                    if (NormalizeLocaleTag(args[i + 1]) != null) return true;
                }
            }
        }
        return false;
    }

    public static bool DefaultUseEnglish()
    {
        try
        {
            string envLang = NormalizeLocaleTag(Environment.GetEnvironmentVariable("AURIGA_SETUP_LANG"));
            if (envLang != null) return envLang == "en";
            string[] cliArgs = Environment.GetCommandLineArgs();
            for (int i = 0; i < cliArgs.Length; i++)
            {
                string arg = cliArgs[i];
                if (arg.StartsWith("--lang=", StringComparison.OrdinalIgnoreCase) ||
                    arg.StartsWith("/LANG=", StringComparison.OrdinalIgnoreCase))
                {
                    string parsed = NormalizeLocaleTag(arg.Substring(arg.IndexOf('=') + 1));
                    if (parsed != null) return parsed == "en";
                }
                if (arg.Equals("-Locale", StringComparison.OrdinalIgnoreCase) && i + 1 < cliArgs.Length)
                {
                    string parsed = NormalizeLocaleTag(cliArgs[i + 1]);
                    if (parsed != null) return parsed == "en";
                }
            }
            string installed = ReadInstalledLocalePreference();
            if (installed != null) return installed == "en";
            return !CultureInfo.CurrentUICulture.TwoLetterISOLanguageName.Equals("zh", StringComparison.OrdinalIgnoreCase);
        }
        catch (Exception) { return false; }
    }

    public static string LicenseAndNoticeText()
    {
        return LicenseAndNoticeText(false);
    }

    public static string LicenseAndNoticeText(bool en)
    {
        if (en)
        {
            return string.Join("\r\n", new[]
            {
                "Auriga DSH Software License Agreement & Usage Notice",
                "============================================================",
                "",
                "Please read the following license agreement and product notice carefully before installing or using the Auriga DSH desktop client (the \"Software\"). Selecting \"I accept the agreement\" and continuing indicates that you have read, understood, and agree to these terms.",
                "",
                "1. Software License",
                "1) Auriga is dual-licensed:",
                "   - The Auriga core codebase is licensed under the GNU Affero General Public License v3.0 (AGPL-3.0);",
                "   - The client plugin (auriga-dsh) is licensed under the MIT License;",
                "   - For commercial closed-source integration or custom delivery, please contact the copyright holder for a commercial license.",
                "2) Embedded third-party runtimes and components (including Node.js, the read-only Python runtime, and the DSH runtime) are governed by their respective open-source licenses, deployed alongside the installation.",
                "",
                "2. Permissions & System Changes",
                "1) Setup runs as the current user by default and installs into your user application directory; existing writable installations can be upgraded in place. System-protected locations require an administrator according to organizational policy.",
                "2) During installation, Setup will:",
                "   - Deploy application files and bundled runtimes to the selected folder and grant the current user maintenance access (the bundled Python runtime remains read-only for integrity);",
                "   - Create Start Menu shortcuts (including Uninstall), and optionally create a Desktop shortcut or enable launch at sign-in;",
                "   - Register an uninstall entry in Windows \"Apps & features\" for clean removal at any time.",
                "3) The Software does not modify the system PATH or overwrite your existing ~/.dsh directory; personal settings, sessions, and credentials are stored separately in the user data directory.",
                "",
                "3. Data Ownership, Network Communication & Update Security",
                "1) Local workspace settings and session data are stored in your local user data directory and preserved by default on uninstall.",
                "2) The Software only contacts your configured enterprise/team platform origin when you sign in or check for updates.",
                "3) Online update packages are verified with the bundled Ed25519 release public key for integrity and authenticity, rejecting tampered packages and version rollbacks.",
                "",
                "4. Disclaimer",
                "THE SOFTWARE IS PROVIDED \"AS IS\", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE, AND NONINFRINGEMENT. TO THE MAXIMUM EXTENT PERMITTED BY APPLICABLE LAW, THE COPYRIGHT HOLDERS AND CONTRIBUTORS SHALL NOT BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, OR CONSEQUENTIAL DAMAGES ARISING FROM THE USE OF THIS SOFTWARE."
            });
        }
        return string.Join("\r\n", new[]
        {
            "Auriga DSH 软件许可协议与使用声明",
            "============================================================",
            "",
            "在安装或使用 Auriga DSH 桌面客户端（以下简称“本软件”）前，请仔细阅读以下许可协议与产品声明。选择“我已阅读并同意”并继续安装，即表示您已阅读、理解并同意遵守以下条款。",
            "",
            "一、软件许可协议",
            "1. Auriga 项目采用双重许可模式：",
            "   - Auriga 主体代码依据 GNU Affero General Public License v3.0 (AGPL-3.0) 开源协议授权；",
            "   - 客户端插件（auriga-dsh）依据 MIT 开源协议授权；",
            "   - 如需用于商业闭源集成或定制交付，可联系版权方获取商业授权。",
            "2. 本安装包内嵌的第三方运行时及组件（包括 Node.js、只读 Python 运行环境、DSH 运行时等）分别遵循其各自的开源许可证，完整许可文本随安装包部署在程序目录中。",
            "",
            "二、管理员权限与系统变更说明",
            "1. 本安装程序默认以当前用户身份运行，新安装默认位于个人应用目录；已安装的可写目录可以原位升级。受系统保护的位置须由管理员按组织策略处理。",
            "2. 安装过程中会执行以下操作：",
            "   - 将本软件程序文件及内置运行环境部署到您选择的目标目录，并为当前用户授予该目录的必要维护权限（内置 Python 运行时目录保持只读防篡改保护）；",
            "   - 创建开始菜单快捷方式（含卸载入口），并按您的选择创建桌面快捷方式或设置开机自动启动；",
            "   - 在 Windows“应用和功能”中登记卸载信息，方便随时完整卸载。",
            "3. 本软件不会修改系统全局 PATH 环境变量，也不会覆盖或改动您已有的 ~/.dsh 目录；您的个人配置、会话记录与凭据将独立保存在用户数据目录中。",
            "",
            "三、数据归属、网络通信与更新安全声明",
            "1. 您的本地工作空间配置与会话数据默认保存在本机用户数据目录内，卸载时默认保留，您可自行选择是否一并清除。",
            "2. 仅当您主动登录企业/团队平台或启用检查更新时，本软件才会与您所配置的平台地址通信。",
            "3. 客户端在线更新包均通过安装包内置的发行公钥（Ed25519）进行完整性与来源签名校验，并拒绝版本回退或篡改包。",
            "",
            "四、免责声明与版权信息",
            "本软件按“现状（AS IS）”提供，不附带任何明示或暗示的担保（包括但不限于适销性、特定用途适用性及不侵权担保）。在适用法律允许的最大范围内，版权持有人及贡献者不对因使用或无法使用本软件而导致的任何直接、间接、附带或后果性损失承担责任。",
            "",
            "Copyright (c) Auriga Contributors. All rights reserved."
        });
    }
}

sealed class LanguagePickerDialog : Form
{
    readonly PictureBox iconBox = new PictureBox { Left = 20, Top = 18, Width = 36, Height = 36, SizeMode = PictureBoxSizeMode.Zoom };
    readonly Label promptLabel = new Label { Left = 68, Top = 18, Width = 266, Height = 38 };
    readonly ComboBox langCombo = new ComboBox { Left = 68, Top = 66, Width = 260, DropDownStyle = ComboBoxStyle.DropDownList };
    readonly Label syncHint = new Label { Left = 68, Top = 96, Width = 266, Height = 34, ForeColor = Color.FromArgb(95, 105, 118), Font = new Font("Microsoft YaHei UI", 8.25f) };
    readonly Button okButton = new Button { Width = 84, Height = 28, DialogResult = DialogResult.OK, FlatStyle = FlatStyle.System };
    readonly Button cancelButton = new Button { Width = 84, Height = 28, DialogResult = DialogResult.Cancel, FlatStyle = FlatStyle.System };

    public bool UseEnglish { get { return langCombo.SelectedIndex == 1; } }

    public LanguagePickerDialog(bool initialEnglish)
    {
        AutoScaleDimensions = new SizeF(96F, 96F);
        AutoScaleMode = AutoScaleMode.Dpi;
        ClientSize = new Size(354, 184);
        FormBorderStyle = FormBorderStyle.FixedDialog;
        MaximizeBox = false;
        MinimizeBox = false;
        StartPosition = FormStartPosition.CenterScreen;
        Font = new Font("Microsoft YaHei UI", 9);
        try
        {
            Icon = Setup.LoadEmbeddedIcon(32, 32);
            iconBox.Image = Setup.LoadEmbeddedBitmap(64);
        }
        catch (Exception) { }

        langCombo.Items.AddRange(new object[] { "简体中文 (Simplified Chinese)", "English" });
        langCombo.SelectedIndex = initialEnglish ? 1 : 0;
        langCombo.SelectedIndexChanged += delegate { UpdateLabels(); };

        okButton.Location = new Point(154, 142);
        cancelButton.Location = new Point(244, 142);
        AcceptButton = okButton;
        CancelButton = cancelButton;
        Controls.AddRange(new Control[] { iconBox, promptLabel, langCombo, syncHint, okButton, cancelButton });
        UpdateLabels();
    }

    void UpdateLabels()
    {
        bool en = UseEnglish;
        Text = en ? "Select Setup Language" : "选择安装语言";
        promptLabel.Text = en
            ? "Select the language to use during installation:"
            : "选择安装过程中使用的语言：";
        syncHint.Text = en
            ? "This language will also be applied to " + Setup.Brand + "."
            : "所选语言也将同步应用到 " + Setup.Brand + "。";
        okButton.Text = en ? "OK" : "确定";
        cancelButton.Text = en ? "Cancel" : "取消";
    }
}

sealed class Wizard : Form
{
    const int W = 660, H = 470;
    const int SidebarW = 196;
    const int HeaderH = 76;
    const int FooterH = 54;

    const int PageWelcome = 0;
    const int PageLicense = 1;
    const int PageLocation = 2;
    const int PageTasks = 3;
    const int PageReady = 4;
    const int PageProgress = 5;
    const int PageFinish = 6;

    static readonly Color BrandDark = Color.FromArgb(22, 35, 58);
    static readonly Color BorderGray = Color.FromArgb(220, 224, 232);
    static readonly Color FooterBg = Color.FromArgb(245, 246, 248);
    static readonly Color TitleText = Color.FromArgb(24, 30, 42);
    static readonly Color BodyText = Color.FromArgb(52, 60, 72);
    static readonly Color MutedText = Color.FromArgb(92, 102, 118);
    static readonly Color DangerText = Color.FromArgb(196, 43, 28);

    public int ExitCode = 2;

    // Chrome panels
    readonly Panel sidebar = new Panel { Left = 0, Top = 0, Width = SidebarW, Height = H - FooterH, BackColor = BrandDark };
    readonly PictureBox sideLogo = new PictureBox { Left = 28, Top = 36, Width = 56, Height = 56, SizeMode = PictureBoxSizeMode.Zoom, BackColor = Color.Transparent };
    readonly Label sideTitle = new Label { Left = 28, Top = 104, Width = SidebarW - 44, Height = 30, ForeColor = Color.White, Font = new Font("Microsoft YaHei UI", 14, FontStyle.Bold), Text = Setup.Brand };
    readonly Label sideVersion = new Label { Left = 28, Top = 136, Width = SidebarW - 44, Height = 22, ForeColor = Color.FromArgb(176, 196, 226), Font = new Font("Microsoft YaHei UI", 9) };
    readonly Label sideDesc = new Label { Left = 28, Top = 176, Width = SidebarW - 44, Height = 140, ForeColor = Color.FromArgb(154, 174, 204), Font = new Font("Microsoft YaHei UI", 8.5f), Text = "桌面工作空间与插件运行时\n\n· 独立运行环境\n· 签名校验与安全更新\n· 原子安装与自动回滚" };

    readonly Panel header = new Panel { Left = 0, Top = 0, Width = W, Height = HeaderH, BackColor = Color.White };
    readonly Label heading = new Label { Left = 24, Top = 14, Width = 540, Height = 26, Font = new Font("Microsoft YaHei UI", 11.5f, FontStyle.Bold), ForeColor = TitleText };
    readonly Label subheading = new Label { Left = 26, Top = 43, Width = 540, Height = 22, ForeColor = MutedText };
    readonly PictureBox logo = new PictureBox { Left = W - 62, Top = 18, Width = 36, Height = 36, SizeMode = PictureBoxSizeMode.Zoom, Anchor = AnchorStyles.Top | AnchorStyles.Right };
    readonly Panel headerLine = new Panel { Left = 0, Top = HeaderH, Width = W, Height = 1, BackColor = BorderGray };

    // Keep `body` (full-width pages 1..5) and `sidebarBody` (sidebar pages 0, 6) separate
    // so switching between sidebar and full-width pages never resizes hidden panels' Anchors.
    readonly Panel body = new Panel { Left = 0, Top = HeaderH + 1, Width = W, Height = H - HeaderH - 1 - FooterH, BackColor = SystemColors.Control };
    readonly Panel sidebarBody = new Panel { Left = SidebarW, Top = 0, Width = W - SidebarW, Height = H - FooterH, BackColor = Color.White, Visible = false };

    readonly Panel footerLine = new Panel { Left = 0, Top = H - FooterH, Width = W, Height = 1, BackColor = BorderGray };
    readonly Panel footerPanel = new Panel { Left = 0, Top = H - FooterH + 1, Width = W, Height = FooterH - 1, BackColor = FooterBg };
    readonly Label footerBrand = new Label { Left = 20, Top = 18, Width = 175, Height = 20, ForeColor = Color.FromArgb(140, 148, 160), Font = new Font("Microsoft YaHei UI", 8.5f), Text = Setup.Brand + " 安装向导" };
    readonly LinkLabel langToggle = new LinkLabel { Left = 200, Top = 18, AutoSize = true, Font = new Font("Microsoft YaHei UI", 8.5f), LinkBehavior = LinkBehavior.HoverUnderline, Text = "English" };
    readonly Button back = new Button { Text = "< 上一步(&B)", Width = 98, Height = 29, FlatStyle = FlatStyle.System };
    readonly Button next = new Button { Text = "下一步(&N) >", Width = 98, Height = 29, FlatStyle = FlatStyle.System };
    readonly Button cancel = new Button { Text = "取消", Width = 88, Height = 29, FlatStyle = FlatStyle.System };

    // All 7 page containers are pre-mounted inside `body` before Initialize ends so
    // WinForms AutoScaleMode.Dpi scales every page's controls consistently at 125%/150%/200% DPI.
    readonly Panel[] pagePanels = new Panel[7];

    // Welcome controls (hosted in a single-column auto-sizing TableLayoutPanel so text
    // wraps cleanly to the live panel width and never clips or overlaps at any DPI)
    readonly Label welcomeTitle = new Label { AutoSize = true, Dock = DockStyle.Fill, Margin = new Padding(0, 0, 0, 14), Font = new Font("Microsoft YaHei UI", 14, FontStyle.Bold), ForeColor = TitleText };
    readonly Label welcomeIntro = new Label { AutoSize = true, Dock = DockStyle.Fill, Margin = new Padding(0, 0, 0, 18), ForeColor = BodyText };
    readonly Label welcomeHint = new Label { AutoSize = true, Dock = DockStyle.Fill, Margin = new Padding(0, 0, 0, 0), ForeColor = MutedText };

    // License controls
    readonly TextBox licenseBox = new TextBox
    {
        Left = 28, Top = 16, Width = W - 56, Height = 224,
        Multiline = true, ReadOnly = true, ScrollBars = ScrollBars.Vertical,
        BackColor = Color.White, BorderStyle = BorderStyle.FixedSingle,
        Font = new Font("Microsoft YaHei UI", 9), TabStop = false,
        Anchor = AnchorStyles.Top | AnchorStyles.Left | AnchorStyles.Right | AnchorStyles.Bottom
    };
    readonly RadioButton acceptLicense = new RadioButton { Left = 28, Top = 252, Width = W - 56, Height = 28, Text = "我已阅读并同意上述许可协议与使用声明(&A)", Anchor = AnchorStyles.Bottom | AnchorStyles.Left | AnchorStyles.Right };
    readonly RadioButton declineLicense = new RadioButton { Left = 28, Top = 284, Width = W - 56, Height = 28, Text = "我不同意此协议(&D)", Checked = true, Anchor = AnchorStyles.Bottom | AnchorStyles.Left | AnchorStyles.Right };

    // Location controls (keep field name `folder` for test harness compatibility)
    readonly Label locationPrompt = new Label { Left = 28, Top = 24, Width = W - 56, Height = 28, ForeColor = TitleText, Anchor = AnchorStyles.Top | AnchorStyles.Left | AnchorStyles.Right };
    readonly TextBox folder = new TextBox { Left = 28, Top = 58, Width = 492, Height = 24, Anchor = AnchorStyles.Top | AnchorStyles.Left | AnchorStyles.Right };
    readonly Button browse = new Button { Text = "浏览(&R)…", Left = 530, Top = 56, Width = 102, Height = 28, FlatStyle = FlatStyle.System, Anchor = AnchorStyles.Top | AnchorStyles.Right };
    readonly Label spaceInfo = new Label { Left = 28, Top = 98, Width = W - 56, Height = 56, ForeColor = MutedText, Anchor = AnchorStyles.Top | AnchorStyles.Left | AnchorStyles.Right };
    readonly Label dataHomeInfo = new Label { Left = 28, Top = 164, Width = W - 56, Height = 84, ForeColor = MutedText, Anchor = AnchorStyles.Top | AnchorStyles.Left | AnchorStyles.Right };

    // Tasks controls
    readonly Label tasksShortcutHeading = new Label { Left = 28, Top = 26, Width = W - 56, Height = 24, Font = new Font("Microsoft YaHei UI", 9, FontStyle.Bold), ForeColor = TitleText, Text = "快捷方式：", Anchor = AnchorStyles.Top | AnchorStyles.Left | AnchorStyles.Right };
    readonly CheckBox desktopLink = new CheckBox { Left = 44, Top = 58, Width = W - 72, Height = 28, Text = "创建桌面快捷方式(&D)", Checked = true, Anchor = AnchorStyles.Top | AnchorStyles.Left | AnchorStyles.Right };
    readonly CheckBox startMenuLink = new CheckBox { Left = 44, Top = 92, Width = W - 72, Height = 28, Text = "创建开始菜单快捷方式及卸载入口（默认启用）", Checked = true, Enabled = false, Anchor = AnchorStyles.Top | AnchorStyles.Left | AnchorStyles.Right };
    readonly Label tasksStartupHeading = new Label { Left = 28, Top = 136, Width = W - 56, Height = 24, Font = new Font("Microsoft YaHei UI", 9, FontStyle.Bold), ForeColor = TitleText, Text = "启动选项：", Anchor = AnchorStyles.Top | AnchorStyles.Left | AnchorStyles.Right };
    readonly CheckBox autostartBox = new CheckBox { Left = 44, Top = 168, Width = W - 72, Height = 28, Text = "开机时自动启动 " + Setup.Brand + "(&S)", Anchor = AnchorStyles.Top | AnchorStyles.Left | AnchorStyles.Right };
    readonly Label tasksHint = new Label { Left = 28, Top = 208, Width = W - 56, Height = 66, ForeColor = MutedText, Anchor = AnchorStyles.Top | AnchorStyles.Left | AnchorStyles.Right };

    // Ready summary controls
    readonly Label readyPrompt = new Label { Left = 28, Top = 18, Width = W - 56, Height = 26, ForeColor = TitleText, Anchor = AnchorStyles.Top | AnchorStyles.Left | AnchorStyles.Right };
    readonly TextBox summaryBox = new TextBox
    {
        Left = 28, Top = 50, Width = W - 56, Height = 244,
        Multiline = true, ReadOnly = true, ScrollBars = ScrollBars.Vertical,
        BackColor = Color.White, BorderStyle = BorderStyle.FixedSingle,
        Font = new Font("Microsoft YaHei UI", 9), TabStop = false,
        Anchor = AnchorStyles.Top | AnchorStyles.Left | AnchorStyles.Right | AnchorStyles.Bottom
    };

    // Progress controls (keep field names `bar` for test harness compatibility)
    readonly Label stepLabel = new Label { Left = 28, Top = 24, Width = W - 56, Height = 26, Font = new Font("Microsoft YaHei UI", 9.5f, FontStyle.Bold), Anchor = AnchorStyles.Top | AnchorStyles.Left | AnchorStyles.Right };
    readonly ProgressBar bar = new ProgressBar { Left = 28, Top = 56, Width = W - 56, Height = 22, Maximum = 1000, Anchor = AnchorStyles.Top | AnchorStyles.Left | AnchorStyles.Right };
    readonly Label percentLabel = new Label { Left = 28, Top = 86, Width = W - 56, Height = 22, ForeColor = MutedText, Anchor = AnchorStyles.Top | AnchorStyles.Left | AnchorStyles.Right };
    readonly TextBox progressDetail = new TextBox
    {
        Left = 28, Top = 118, Width = W - 56, Height = 196,
        Multiline = true, ReadOnly = true, ScrollBars = ScrollBars.Vertical,
        BackColor = Color.White, BorderStyle = BorderStyle.FixedSingle,
        Font = new Font("Consolas", 8.5f), TabStop = false,
        Anchor = AnchorStyles.Top | AnchorStyles.Left | AnchorStyles.Right | AnchorStyles.Bottom
    };

    // Finish controls (keep field names `finishText`, `openLog` for test harness compatibility)
    readonly Label finishTitle = new Label { AutoSize = true, Dock = DockStyle.Fill, Margin = new Padding(0, 0, 0, 14), Font = new Font("Microsoft YaHei UI", 14, FontStyle.Bold), ForeColor = TitleText };
    readonly Label finishText = new Label { AutoSize = true, Dock = DockStyle.Fill, Margin = new Padding(0, 0, 0, 16), ForeColor = BodyText };
    readonly CheckBox launch = new CheckBox { AutoSize = true, Margin = new Padding(0, 0, 0, 8), Text = "立即启动 " + Setup.Brand + "(&L)", Checked = true };
    readonly LinkLabel openLog = new LinkLabel { AutoSize = true, Margin = new Padding(0, 0, 0, 8), Text = "打开安装日志", Visible = false };

    readonly object logLock = new object();
    StreamWriter logWriter;
    int page;
    bool en = Setup.DefaultUseEnglish();
    string version = "?", existingRoot, existingVersion = "", logFile, cancelFile, temp;
    long unpackedBytes;
    volatile bool cancelRequested, canCancel = true;
    bool installing, succeeded;
    string lastDetailStage;
    int lastFinishCode;
    string lastFinishFailure;

    string T(string zh, string enText) { return en ? enText : zh; }

    void ApplyLocale()
    {
        Text = Setup.Brand + T(" 安装程序", " Setup");
        sideVersion.Text = T("版本 ", "Version ") + version;
        sideDesc.Text = T(
            "桌面工作空间与插件运行时\n\n· 独立运行环境\n· 签名校验与安全更新\n· 原子安装与自动回滚",
            "Desktop workspace & plugin runtime\n\n· Isolated runtime environment\n· Signed & verified updates\n· Atomic install with rollback");
        footerBrand.Text = Setup.Brand + T(" 安装向导", " Setup Wizard");
        langToggle.Text = en ? "简体中文" : "English";
        langToggle.Enabled = !installing;
        back.Text = T("< 上一步(&B)", "< &Back");
        cancel.Text = T("取消", "Cancel");
        acceptLicense.Text = T("我已阅读并同意上述许可协议与使用声明(&A)", "I &accept the license agreement and usage notice");
        declineLicense.Text = T("我不同意此协议(&D)", "I &do not accept the agreement");
        browse.Text = T("浏览(&R)…", "B&rowse...");
        tasksShortcutHeading.Text = T("快捷方式：", "Shortcuts:");
        startMenuLink.Text = T("创建开始菜单快捷方式及卸载入口（默认启用）", "Create Start Menu shortcuts and Uninstall entry (default)");
        tasksStartupHeading.Text = T("启动选项：", "Startup Options:");
        autostartBox.Text = T("开机时自动启动 " + Setup.Brand + "(&S)", "&Start " + Setup.Brand + " automatically at sign-in");
        launch.Text = T("立即启动 " + Setup.Brand + "(&L)", "&Launch " + Setup.Brand + " now");
        openLog.Text = T("打开安装日志", "Open setup log");
        licenseBox.Text = Setup.LicenseAndNoticeText(en);
        if (page == PageFinish) UpdateFinishText();
        Show(page);
    }

    public Wizard() : this(Setup.DefaultUseEnglish()) { }

    public Wizard(bool initialEnglish)
    {
        en = initialEnglish;
        SuspendLayout();
        Text = Setup.Brand + " 安装程序";
        AutoScaleDimensions = new SizeF(96F, 96F);
        AutoScaleMode = AutoScaleMode.Dpi;
        ClientSize = new Size(W, H);
        FormBorderStyle = FormBorderStyle.FixedDialog;
        MaximizeBox = false;
        StartPosition = FormStartPosition.CenterScreen;
        Font = new Font("Microsoft YaHei UI", 9);

        try
        {
            Icon = Setup.LoadEmbeddedIcon(32, 32);
            logo.Image = Setup.LoadEmbeddedBitmap(128);
            sideLogo.Image = Setup.LoadEmbeddedBitmap(128, true);
        }
        catch (Exception) { }

        sidebar.Controls.AddRange(new Control[] { sideLogo, sideTitle, sideVersion, sideDesc });
        header.Controls.AddRange(new Control[] { heading, subheading, logo });

        back.Location = new Point(W - 322, 12);
        next.Location = new Point(W - 214, 12);
        cancel.Location = new Point(W - 106, 12);
        footerPanel.Controls.AddRange(new Control[] { footerBrand, langToggle, back, next, cancel });

        for (int i = 0; i < pagePanels.Length; i++)
        {
            bool withSidebar = i == PageWelcome || i == PageFinish;
            pagePanels[i] = new Panel
            {
                Size = withSidebar ? new Size(W - SidebarW, H - FooterH) : new Size(W, H - HeaderH - 1 - FooterH),
                Dock = DockStyle.Fill,
                BackColor = withSidebar ? Color.White : SystemColors.Control,
                Visible = false
            };
        }

        pagePanels[PageWelcome].Controls.Add(MakeVerticalStack(welcomeTitle, welcomeIntro, welcomeHint));
        pagePanels[PageLicense].Controls.AddRange(new Control[] { licenseBox, acceptLicense, declineLicense });
        pagePanels[PageLocation].Controls.AddRange(new Control[] { locationPrompt, folder, browse, spaceInfo, dataHomeInfo });
        pagePanels[PageTasks].Controls.AddRange(new Control[] { tasksShortcutHeading, desktopLink, startMenuLink, tasksStartupHeading, autostartBox, tasksHint });
        pagePanels[PageReady].Controls.AddRange(new Control[] { readyPrompt, summaryBox });
        pagePanels[PageProgress].Controls.AddRange(new Control[] { stepLabel, bar, percentLabel, progressDetail });
        pagePanels[PageFinish].Controls.Add(MakeVerticalStack(finishTitle, finishText, openLog, launch));
        sidebarBody.Controls.AddRange(new Control[] { pagePanels[PageWelcome], pagePanels[PageFinish] });
        body.Controls.AddRange(new Control[] { pagePanels[PageLicense], pagePanels[PageLocation], pagePanels[PageTasks], pagePanels[PageReady], pagePanels[PageProgress] });

        back.Click += delegate { if (page > PageWelcome && page <= PageReady) Show(page - 1); };
        next.Click += delegate { Next(); };
        cancel.Click += delegate { Cancel(); };
        langToggle.LinkClicked += delegate { if (!installing) { en = !en; ApplyLocale(); } };

        acceptLicense.CheckedChanged += delegate { if (page == PageLicense) next.Enabled = acceptLicense.Checked; };
        declineLicense.CheckedChanged += delegate { if (page == PageLicense) next.Enabled = acceptLicense.Checked; };
        licenseBox.Text = Setup.LicenseAndNoticeText();

        folder.TextChanged += delegate { if (page == PageLocation) UpdateSpaceInfo(); };
        browse.Click += delegate
        {
            using (var dialog = new FolderBrowserDialog { Description = T("选择 " + Setup.Brand + " 的安装位置", "Select the destination folder for " + Setup.Brand), ShowNewFolderButton = true })
            {
                string current = folder.Text.Trim();
                dialog.SelectedPath = Directory.Exists(current)
                    ? current
                    : Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
                if (dialog.ShowDialog(this) == DialogResult.OK)
                {
                    string selected = dialog.SelectedPath;
                    bool nonEmptyOther = false;
                    try
                    {
                        nonEmptyOther = Directory.Exists(selected)
                            && Directory.GetFileSystemEntries(selected).Length > 0
                            && !File.Exists(Path.Combine(selected, ".auriga-desktop-install"));
                    }
                    catch (Exception) { nonEmptyOther = true; }
                    folder.Text = nonEmptyOther ? Path.Combine(selected, Setup.FolderName) : selected;
                }
            }
        };

        Controls.AddRange(new Control[] { sidebar, sidebarBody, header, headerLine, body, footerLine, footerPanel });
        AcceptButton = next;
        CancelButton = cancel;
        FormClosing += delegate (object s, FormClosingEventArgs e) { if (installing) { e.Cancel = true; Cancel(); } };
        openLog.LinkClicked += delegate { OpenLog(); };

        ReadPackage();
        DetectExisting();
        folder.Text = existingRoot ?? Setup.DefaultInstallDir();

        ResumeLayout(false);
        PerformLayout();
        page = PageWelcome;
        ApplyLocale();
    }

    void ReadPackage()
    {
        try
        {
            FileStream file;
            using (var payload = Setup.OpenPayload(out file))
            using (file)
            using (var zip = new ZipArchive(payload, ZipArchiveMode.Read))
            {
                foreach (var entry in zip.Entries)
                {
                    unpackedBytes += entry.Length;
                    if (Setup.EntryPath(entry) == "payload/manifest.json")
                        using (var reader = new StreamReader(entry.Open(), Encoding.UTF8))
                        {
                            var match = Regex.Match(reader.ReadToEnd(), "\"bundleVersion\"\\s*:\\s*\"([^\"]+)\"");
                            if (match.Success) version = match.Groups[1].Value;
                        }
                }
            }
        }
        catch (Exception) { }
    }

    static string RegistryName { get { return Setup.RegistryUninstallName(); } }

    void DetectExisting()
    {
        try
        {
            existingRoot = Setup.FindExistingInstallRoot();
            existingVersion = "";
            if (existingRoot == null) return;
            using (var key = Registry.CurrentUser.OpenSubKey(
                "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\" + RegistryName))
            {
                if (key != null)
                    existingVersion = Convert.ToString(key.GetValue("DisplayVersion", "")) ?? "";
            }
            // Legacy Program Files installs may exist without an uninstall entry.
            if (existingVersion.Length == 0)
            {
                try
                {
                    string state = File.ReadAllText(Path.Combine(existingRoot, "install.json"));
                    var match = Regex.Match(state, "\"current\"\\s*:\\s*\"([^\"]+)\"");
                    if (match.Success) existingVersion = match.Groups[1].Value;
                }
                catch (Exception) { }
            }
            using (var run = Registry.CurrentUser.OpenSubKey("Software\\Microsoft\\Windows\\CurrentVersion\\Run"))
            {
                if (run != null)
                {
                    string val = Convert.ToString(run.GetValue(RegistryName, ""));
                    if (Setup.OwnsStartupCommand(val, existingRoot))
                        autostartBox.Checked = true;
                }
            }
        }
        catch (Exception) { }
    }

    static TableLayoutPanel MakeVerticalStack(params Control[] controls)
    {
        var table = new TableLayoutPanel
        {
            Dock = DockStyle.Fill,
            AutoScroll = true,
            ColumnCount = 1,
            RowCount = controls.Length + 1,
            Padding = new Padding(24, 24, 24, 16),
            BackColor = Color.White
        };
        table.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100F));
        for (int i = 0; i < controls.Length; i++)
        {
            table.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            table.Controls.Add(controls[i], 0, i);
        }
        table.RowStyles.Add(new RowStyle(SizeType.Percent, 100F));
        return table;
    }

    protected override void OnLoad(EventArgs e)
    {
        base.OnLoad(e);
        ApplyChrome(page == PageWelcome || page == PageFinish);
    }

    protected override void OnResize(EventArgs e)
    {
        base.OnResize(e);
        if (IsHandleCreated) ApplyChrome(page == PageWelcome || page == PageFinish);
    }

    void Header(string title, string sub) { heading.Text = title; subheading.Text = sub; }

    void ApplyChrome(bool useSidebar)
    {
        sidebar.Visible = useSidebar;
        sidebarBody.Visible = useSidebar;
        header.Visible = !useSidebar;
        headerLine.Visible = !useSidebar;
        body.Visible = !useSidebar;
        // Derive bounds from live scaled chrome controls so 125%/150%/200% DPI never clips.
        int contentBottom = footerLine.Top;
        int sideLeft = sidebar.Right;
        sidebarBody.Bounds = new Rectangle(sideLeft, 0, Math.Max(0, ClientSize.Width - sideLeft), Math.Max(0, contentBottom));
        header.Width = ClientSize.Width;
        int logoSize = Math.Max(24, Math.Min(48, (int)Math.Round(header.ClientSize.Height * 0.56)));
        int logoTop = Math.Max(4, (header.ClientSize.Height - logoSize) / 2);
        int logoRightPad = Math.Max(16, logoSize / 2);
        logo.Bounds = new Rectangle(
            Math.Max(0, header.ClientSize.Width - logoSize - logoRightPad),
            logoTop,
            logoSize,
            logoSize);
        heading.Width = Math.Max(120, logo.Left - heading.Left - 16);
        subheading.Width = Math.Max(120, logo.Left - subheading.Left - 16);
        headerLine.Width = ClientSize.Width;
        headerLine.Top = header.Bottom;
        int fullTop = headerLine.Bottom;
        body.Bounds = new Rectangle(0, fullTop, ClientSize.Width, Math.Max(0, contentBottom - fullTop));
    }

    long RequiredBytes()
    {
        return Math.Max(unpackedBytes * 2, 1024 * 1024);
    }

    void UpdateSpaceInfo()
    {
        long neededBytes = RequiredBytes();
        double requiredMb = Math.Max(1.0, neededBytes / 1048576.0);
        string path = folder.Text.Trim();
        try
        {
            if (path.Length > 0 && Path.IsPathRooted(path) && !path.StartsWith("\\\\"))
            {
                string root = Path.GetPathRoot(Path.GetFullPath(path));
                var drive = new DriveInfo(root);
                if (drive.IsReady)
                {
                    double availGb = drive.AvailableFreeSpace / 1073741824.0;
                    bool enough = drive.AvailableFreeSpace >= neededBytes;
                    spaceInfo.ForeColor = enough ? MutedText : DangerText;
                    spaceInfo.Text = string.Format(
                        T(
                            "至少需要可用磁盘空间：约 {0:0} MB\n目标磁盘（{1}）当前可用空间：{2:0.00} GB{3}",
                            "At least ~{0:0} MB of free disk space is required.\nAvailable space on {1}: {2:0.00} GB{3}"),
                        requiredMb, root.TrimEnd('\\'), availGb, enough ? "" : T("（空间不足）", " (insufficient space)"));
                    return;
                }
            }
        }
        catch (Exception) { }
        spaceInfo.ForeColor = MutedText;
        spaceInfo.Text = string.Format(T("至少需要可用磁盘空间：约 {0:0} MB", "At least ~{0:0} MB of free disk space is required."), requiredMb);
    }

    string BuildSummary()
    {
        var lines = new List<string>();
        lines.Add(T("安装模式：", "Setup Mode:"));
        lines.Add(existingRoot != null
            ? T("    升级现有安装（", "    Upgrade existing installation (") + (existingVersion.Length > 0 ? existingVersion + " -> " : "") + version + T("）", ")")
            : T("    全新安装 ", "    Fresh install ") + Setup.Brand + " " + version);
        lines.Add("");
        lines.Add(T("目标位置：", "Destination Folder:"));
        lines.Add("    " + folder.Text.Trim());
        lines.Add("");
        lines.Add(T("用户数据目录（配置、会话与登录状态）：", "User Data Directory (settings, sessions, and sign-in state):"));
        lines.Add("    " + Setup.DefaultDataHome());
        lines.Add("");
        lines.Add(T("语言设置：", "Language:"));
        lines.Add(en
            ? "    English (will also be applied to " + Setup.Brand + ")"
            : "    简体中文（安装后同步应用到 " + Setup.Brand + "）");
        lines.Add("");
        lines.Add(T("附加任务：", "Additional Tasks:"));
        lines.Add(T("    · 创建开始菜单快捷方式及卸载入口", "    - Create Start Menu shortcuts and Uninstall entry"));
        if (existingRoot != null)
            lines.Add(T("    · 桌面快捷方式：沿用现有设置", "    - Desktop shortcut: keep existing setting"));
        else if (desktopLink.Checked)
            lines.Add(T("    · 创建桌面快捷方式", "    - Create a Desktop shortcut"));
        else
            lines.Add(T("    · 不创建桌面快捷方式", "    - Do not create a Desktop shortcut"));
        lines.Add(autostartBox.Checked
            ? T("    · 开机时自动启动 ", "    - Launch at sign-in: ") + Setup.Brand
            : T("    · 不开启开机自动启动", "    - Do not launch automatically at sign-in"));
        lines.Add("");
        lines.Add(string.Format(T("至少需要可用磁盘空间：约 {0:0} MB", "At least ~{0:0} MB of free disk space is required."), Math.Max(1.0, RequiredBytes() / 1048576.0)));
        return string.Join("\r\n", lines.ToArray());
    }

    void Show(int target)
    {
        page = target;
        back.Visible = page >= PageLicense && page <= PageReady;
        next.Enabled = true;
        cancel.Enabled = true;

        bool useSidebar = page == PageWelcome || page == PageFinish;
        ApplyChrome(useSidebar);

        for (int i = 0; i < pagePanels.Length; i++)
            pagePanels[i].Visible = (i == page);

        langToggle.Enabled = !installing;
        if (page == PageWelcome)
        {
            welcomeTitle.Text = existingRoot != null
                ? T("欢迎升级 " + Setup.Brand, "Welcome to " + Setup.Brand + " Upgrade")
                : T("欢迎使用 " + Setup.Brand + " 安装向导", "Welcome to the " + Setup.Brand + " Setup Wizard");
            welcomeIntro.Text = existingRoot != null
                ? T(
                    "检测到您的计算机已安装 " + Setup.Brand + (existingVersion.Length > 0 ? " " + existingVersion : "") + "。\n\n本向导将把现有安装升级至 " + version + "，并完整保留您的个人配置、历史会话和登录状态。安装开始前会自动安全退出正在运行的 " + Setup.Brand + "。",
                    "An existing installation of " + Setup.Brand + (existingVersion.Length > 0 ? " " + existingVersion : "") + " was detected on your computer.\n\nThis wizard will upgrade it to " + version + " while preserving your settings, session history, and sign-in state. Any running " + Setup.Brand + " instance will be closed safely before upgrading.")
                : T(
                    "本向导将在您的计算机上安装 " + Setup.Brand + " " + version + "。\n\n" + Setup.Brand + " 内置本地 DSH 工作空间、Auriga 插件、Node.js 以及只读保护的 Python 运行环境，安装完成后可通过开始菜单、桌面快捷方式或系统托盘启动。",
                    "This wizard will install " + Setup.Brand + " " + version + " on your computer.\n\n" + Setup.Brand + " bundles the local DSH workspace, Auriga plugin, Node.js, and a read-only Python runtime. Once installed, you can launch it from the Start Menu, Desktop shortcut, or system tray.");
            welcomeHint.Text = T(
                "建议在继续之前关闭其他正在运行的 " + Setup.Brand + " 窗口。\n\n单击“下一步”继续，或单击“取消”退出安装向导。",
                "It is recommended to close other " + Setup.Brand + " windows before continuing.\n\nClick Next to continue, or Cancel to exit Setup.");
            next.Text = T("下一步(&N) >", "&Next >");
        }
        else if (page == PageLicense)
        {
            Header(T("许可协议与使用声明", "License Agreement & Notice"), T("在继续安装前，请仔细阅读以下重要信息。", "Please read the following important information before continuing."));
            next.Text = T("下一步(&N) >", "&Next >");
            next.Enabled = acceptLicense.Checked;
        }
        else if (page == PageLocation)
        {
            Header(T("选择目标位置", "Select Destination Location"), existingRoot != null
                ? T("升级将沿用当前安装位置，以保持配置与快捷方式一致。", "Upgrading keeps the existing installation folder to preserve shortcuts and configuration.")
                : T("选择 " + Setup.Brand + " 的安装目录，支持安装在系统盘或其他本地磁盘。", "Choose where " + Setup.Brand + " should be installed on your local drive."));
            locationPrompt.Text = existingRoot != null
                ? T("将升级以下位置的现有安装：", "The existing installation at the following folder will be upgraded:")
                : T("将 " + Setup.Brand + " 安装到以下文件夹（点击“浏览”可选择其他盘符或目录）：", "Install " + Setup.Brand + " into the following folder (click Browse to choose another folder):");
            folder.Enabled = browse.Enabled = existingRoot == null;
            UpdateSpaceInfo();
            dataHomeInfo.Text = T(
                "用户数据目录：" + Setup.DefaultDataHome() + "\n（个人配置、会话与登录凭据独立存放于此，不与程序目录混淆，卸载时默认保留。）",
                "User data directory: " + Setup.DefaultDataHome() + "\n(Settings, sessions, and sign-in credentials are stored here separately and preserved on uninstall.)");
            next.Text = T("下一步(&N) >", "&Next >");
        }
        else if (page == PageTasks)
        {
            Header(T("选择附加任务", "Select Additional Tasks"), T("选择安装 " + Setup.Brand + " 时希望同时执行的附加选项。", "Select the additional options you would like Setup to perform."));
            desktopLink.Enabled = existingRoot == null;
            tasksHint.Text = existingRoot != null
                ? T(
                    "升级会保留业务插件及其配置。启动后可在工作台管理插件。",
                    "Upgrades keep your business plugins and their settings. You can manage plugins in the workspace after launch.")
                : T(
                    "以上启动选项在安装完成后可通过系统托盘调整。",
                    "You can change startup options anytime later from the system tray.");
            desktopLink.Text = existingRoot != null
                ? T("桌面快捷方式（升级时沿用现有设置）", "Desktop shortcut (kept as-is during upgrade)")
                : T("创建桌面快捷方式(&D)", "Create a &Desktop shortcut");
            next.Text = T("下一步(&N) >", "&Next >");
        }
        else if (page == PageReady)
        {
            Header(T("准备安装", "Ready to Install"), existingRoot != null
                ? T("安装向导现已准备好在您的计算机上升级 " + Setup.Brand + "。", "Setup is now ready to upgrade " + Setup.Brand + " on your computer.")
                : T("安装向导现已准备好在您的计算机上安装 " + Setup.Brand + "。", "Setup is now ready to install " + Setup.Brand + " on your computer."));
            readyPrompt.Text = existingRoot != null
                ? T("请确认以下安装设置。单击“升级”开始，或单击“上一步”修改设置：", "Review your settings below. Click Upgrade to begin, or Back to make changes:")
                : T("请确认以下安装设置。单击“安装”开始，或单击“上一步”修改设置：", "Review your settings below. Click Install to begin, or Back to make changes:");
            summaryBox.Text = BuildSummary();
            next.Text = existingRoot != null ? T("升级(&U)", "&Upgrade") : T("安装(&I)", "&Install");
        }
        else if (page == PageProgress)
        {
            Header(existingRoot != null ? T("正在升级", "Upgrading") : T("正在安装", "Installing"), T("请稍候，安装向导正在将 " + Setup.Brand + " 部署到您的计算机。", "Please wait while Setup deploys " + Setup.Brand + " on your computer."));
            back.Visible = false;
            next.Enabled = false;
            next.Text = T("下一步(&N) >", "&Next >");
        }
        else
        {
            finishTitle.Text = succeeded
                ? T("已完成 " + Setup.Brand + " 安装向导", "Completing the " + Setup.Brand + " Setup Wizard")
                : (ExitCode == 2 ? T("安装已取消", "Setup Cancelled") : T("安装未能完成", "Setup Could Not Complete"));
            openLog.Visible = !succeeded && ExitCode != 2 && !string.IsNullOrEmpty(logFile) && File.Exists(logFile);
            launch.Visible = succeeded;
            next.Text = T("完成(&F)", "&Finish");
            next.Enabled = true;
            cancel.Enabled = false;
            back.Visible = false;
        }
    }

    void Next()
    {
        if (page == PageWelcome) { Show(PageLicense); return; }
        if (page == PageLicense)
        {
            if (!acceptLicense.Checked) return;
            Show(PageLocation);
            return;
        }
        if (page == PageLocation)
        {
            if (ValidateLocation()) Show(PageTasks);
            return;
        }
        if (page == PageTasks) { Show(PageReady); return; }
        if (page == PageReady)
        {
            if (ValidateLocation()) StartInstall();
            return;
        }
        if (page == PageFinish)
        {
            if (succeeded && launch.Checked) LaunchInstalled(folder.Text);
            Close();
        }
    }

    bool Fail(string message) { MessageBox.Show(this, message, Setup.Brand, MessageBoxButtons.OK, MessageBoxIcon.Warning); return false; }

    bool ValidateLocation()
    {
        string path = folder.Text.Trim();
        try
        {
            if (path.Length == 0 || !Path.IsPathRooted(path)) return Fail(T("请选择一个完整的本机安装路径。", "Please select a full local installation path."));
            if (path.StartsWith("\\\\")) return Fail(T("不支持网络路径，请选择本机磁盘上的文件夹。", "Network paths are not supported. Please choose a folder on a local drive."));
            path = Path.GetFullPath(path);
            if (path.StartsWith("\\\\")) return Fail(T("不支持网络路径，请选择本机磁盘上的文件夹。", "Network paths are not supported. Please choose a folder on a local drive."));
            if (Path.GetPathRoot(path).TrimEnd('\\').Equals(path.TrimEnd('\\'), StringComparison.OrdinalIgnoreCase))
                return Fail(T("不能直接安装到磁盘根目录，请选择或输入一个子文件夹（例如 D:\\Auriga DSH）。", "Cannot install directly to a drive root. Please choose a subfolder (for example, D:\\Auriga DSH)."));

            var drive = new DriveInfo(Path.GetPathRoot(path));
            if (drive.DriveType == DriveType.Network)
                return Fail(T("不支持网络映射盘，请选择本机固定磁盘上的文件夹。", "Mapped network drives are not supported. Please choose a local fixed drive."));

            if (Directory.Exists(path) && Directory.GetFileSystemEntries(path).Length > 0 && !File.Exists(Path.Combine(path, ".auriga-desktop-install")))
                return Fail(T("该文件夹不是空的，也不是 " + Setup.Brand + " 的安装位置。请选择空文件夹或新文件夹。", "This folder is not empty and is not an existing " + Setup.Brand + " installation. Please choose an empty or new folder."));

            string driveRoot = Path.GetPathRoot(path);
            if (string.IsNullOrEmpty(driveRoot) || !Directory.Exists(driveRoot))
                return Fail(T("目标驱动器不存在或不可访问，请检查路径是否正确。", "The destination drive does not exist or is inaccessible. Please verify the path."));

            // Do not write a synthetic dot-file probe from the unsigned setup stub:
            // enterprise EDR / controlled-folder policies often block unsigned stubs from
            // creating hidden dot-files on secondary drives while allowing the elevated
            // install.ps1 (PowerShell + signed Node) transactional install to succeed.
            long needed = RequiredBytes();
            if (drive.AvailableFreeSpace < needed)
                return Fail(string.Format(T("目标磁盘空间不足：至少需要 {0:0} MB 可用空间。", "Insufficient free disk space: at least {0:0} MB is required."), needed / 1048576.0));
        }
        catch (UnauthorizedAccessException e)
        {
            return Fail(Setup.IsElevated()
                ? T("当前已以管理员身份运行，但无法访问目标位置：" + path + "\n\n（" + e.Message + "）请检查目录权限或更换其他路径。", "Running as administrator, but cannot access: " + path + "\n\n(" + e.Message + ") Please check folder permissions or choose another path.")
                : T("当前用户无法访问目标位置：" + path + "\n\n新安装请选择个人可写目录；升级现有安装请保留原路径并联系管理员处理权限。", "Current user cannot access: " + path + "\n\nFor a new install, choose a user-writable folder; for an upgrade, keep the original folder and contact your administrator."));
        }
        catch (Exception e) { return Fail(T("无法使用该安装位置：", "Cannot use this destination folder: ") + e.Message); }

        folder.Text = path;
        // A legacy installation may lack this user's shell registration.
        if (existingRoot == null && File.Exists(Path.Combine(path, ".auriga-desktop-install")) &&
            File.Exists(Path.Combine(path, "install.json")))
        {
            existingRoot = path;
            existingVersion = "";
        }
        return true;
    }

    bool StopExistingForUpgrade()
    {
        if (existingRoot == null) return true;
        string retry = T("请先从托盘菜单选择“退出”（旧版本请关闭其命令行窗口），再点击“升级”。", "Please choose Exit from the system tray menu (or close its console window for older versions), then click Upgrade again.");
        try
        {
            if (Setup.StopRunning(existingRoot, 120)) return true;
            return Fail(Setup.Brand + T(" 正在运行，无法自动退出。", " is currently running and could not be closed automatically. ") + retry);
        }
        catch (UnauthorizedAccessException)
        {
            return Fail(T("安装程序没有权限请求 " + Setup.Brand + " 退出。", "Setup does not have permission to ask " + Setup.Brand + " to exit. ") + retry);
        }
    }

    void AppendDetail(string text)
    {
        if (IsDisposed || string.IsNullOrEmpty(text)) return;
        BeginInvoke((Action)delegate
        {
            if (progressDetail.TextLength > 0) progressDetail.AppendText("\r\n");
            progressDetail.AppendText(DateTime.Now.ToString("HH:mm:ss ") + text);
        });
    }

    void Report(string step, double fraction)
    {
        if (IsDisposed) return;
        BeginInvoke((Action)delegate
        {
            stepLabel.Text = step;
            int value = (int)Math.Round(Math.Max(0, Math.Min(1, fraction)) * 1000);
            if (value > bar.Value) bar.Value = value;
            percentLabel.Text = T("总进度：", "Progress: ") + (bar.Value / 10) + "%";
        });
    }

    void Log(string line)
    {
        lock (logLock)
        {
            try
            {
                if (logWriter != null)
                    logWriter.WriteLine(DateTime.Now.ToString("HH:mm:ss ") + Regex.Replace(line, "token=[A-Za-z0-9_\\-]+", "token=REDACTED"));
            }
            catch (Exception) { }
        }
    }

    void CloseLog()
    {
        lock (logLock)
        {
            try { if (logWriter != null) logWriter.Dispose(); } catch (Exception) { }
            logWriter = null;
        }
    }

    static readonly Dictionary<string, double[]> Stages = new Dictionary<string, double[]>
    {
        { "verify", new[] { 0.36, 0.40 } }, { "copy", new[] { 0.40, 0.70 } }, { "verify-copy", new[] { 0.70, 0.82 } },
        { "wait-files", new[] { 0.82, 0.82 } }, { "profile-backup", new[] { 0.82, 0.82 } },
        { "profile", new[] { 0.82, 0.85 } }, { "smoke", new[] { 0.85, 0.95 } }, { "commit", new[] { 0.95, 0.97 } }, { "done", new[] { 0.97, 0.97 } },
    };
    static readonly Dictionary<string, string> StageText = new Dictionary<string, string>
    {
        { "verify", "正在校验安装包签名清单与文件摘要…" }, { "copy", "正在复制程序文件…" }, { "verify-copy", "正在校验已复制的文件…" },
        { "wait-files", "正在等待系统释放文件占用，最多等待 30 秒…" },
        { "profile-backup", "正在备份用户配置与插件…" },
        { "profile", "正在配置用户环境与 Auriga 插件…" }, { "smoke", "正在进行启动自检…" }, { "commit", "正在提交安装事务…" },
        { "done", "正在创建快捷方式并登记到“应用和功能”…" },
    };
    static readonly Dictionary<string, string> StageTextEn = new Dictionary<string, string>
    {
        { "wait-files", "Waiting for files to be released (up to 30 seconds)..." },
        { "profile-backup", "Backing up settings and plugins..." },
        { "verify", "Verifying package signature manifest and checksums..." }, { "copy", "Copying application files..." }, { "verify-copy", "Verifying copied files..." },
        { "profile", "Configuring user environment and Auriga plugin..." }, { "smoke", "Running startup self-check..." }, { "commit", "Committing installation transaction..." },
        { "done", "Creating shortcuts and registering in Apps & features..." },
    };
    string StageLabel(string stage)
    {
        string text;
        if (en && StageTextEn.TryGetValue(stage, out text)) return text;
        return StageText.TryGetValue(stage, out text) ? text : stage;
    }

    void StartInstall()
    {
        // Reject before opening a log, preparing staging, or stopping a client.
        try { Setup.RequireInstallIntegrity(Setup.GetProcessIntegrityLevel); }
        catch (Exception error) { Fail(error.Message); return; }
        var logFailures = new List<string>();
        try
        {
            bool elevated = Setup.GetElevation();
            logWriter = Setup.OpenSetupLog(elevated, logFailures.Add, out logFile);
            Log("setup " + version + " -> " + folder.Text + " elevated=" + elevated);
            foreach (string line in logFailures) Log(line);
            temp = Setup.PrepareUpgrade(
                () => Setup.CreateStagingDirectory(folder.Text, elevated, Log),
                StopExistingForUpgrade, Setup.DeleteDirectoryBestEffort);
        }
        catch (Exception e)
        {
            Log("staging aborted: " + Setup.DescribeFailure(e));
            CloseLog();
            string where = logFile ?? (T("（未能创建日志文件）", "(Could not create log file)") + Environment.NewLine + string.Join(Environment.NewLine, logFailures.ToArray()));
            Fail(T("无法准备临时安装目录：\n", "Could not prepare temporary staging folder:\n") + e.Message + T("\n\n安装日志：", "\n\nSetup log: ") + where);
            return;
        }
        if (temp == null)
        {
            CloseLog();
            return;
        }
        cancelFile = Path.Combine(temp, "decision");
        installing = true;
        lastDetailStage = null;
        progressDetail.Clear();
        Show(PageProgress);
        AppendDetail((existingRoot != null ? T("开始升级 ", "Starting upgrade of ") : T("开始安装 ", "Starting installation of ")) + Setup.Brand + " " + version);
        AppendDetail(T("目标位置：", "Destination: ") + folder.Text);

        string root = folder.Text;
        bool desktop = desktopLink.Checked;
        bool autostart = autostartBox.Checked;
        bool upgrade = existingRoot != null;
        var worker = new Thread(() =>
        {
            int code = 1;
            string failure = null;
            try
            {
                string package = Path.Combine(temp, "pkg");
                Directory.CreateDirectory(Setup.FileSystemPath(package));
                Log("setup " + version + " -> " + root + (upgrade ? " (upgrade)" : ""));
                AppendDetail(T("正在校验安装包完整性…", "Verifying package integrity..."));
                FileStream file;
                byte[] expectedSha256;
                bool archiveVerified = false;
                using (var payload = Setup.OpenPayload(out file, out expectedSha256))
                using (file)
                {
                    if (expectedSha256 != null)
                    {
                        Log("stage: verify-payload");
                        Report(T("正在校验安装包完整性…", "Verifying package integrity..."), 0.02);
                        Setup.VerifyPayloadHash(payload, expectedSha256, () => cancelRequested);
                        archiveVerified = true;
                    }
                    Log("stage: extract-payload");
                    AppendDetail(T("正在解包安装文件…", "Extracting installation files..."));
                    using (var zip = new ZipArchive(payload, ZipArchiveMode.Read))
                    {
                        long lastReportTicks = 0;
                        const long ReportIntervalTicks = 80 * TimeSpan.TicksPerMillisecond;
                        Setup.ExtractParallel(Assembly.GetExecutingAssembly().Location, payload.StartOffset, payload.PayloadLength, zip, package, () => cancelRequested, (name, done) =>
                        {
                            long now = DateTime.UtcNow.Ticks;
                            long prev = Interlocked.Read(ref lastReportTicks);
                            if (done < unpackedBytes && now - prev < ReportIntervalTicks) return;
                            if (Interlocked.CompareExchange(ref lastReportTicks, now, prev) != prev && done < unpackedBytes) return;
                            Report(T("正在解包安装文件… ", "Extracting files... ") + Path.GetFileName(name), 0.03 + 0.32 * done / Math.Max(1, unpackedBytes));
                        });
                    }
                }
                if (cancelRequested) throw new OperationCanceledException();
                if (upgrade)
                {
                    Log("stage: stop-running-post-extract root=" + root);
                    try
                    {
                        if (!Setup.StopRunning(root, 30, () => cancelRequested))
                            throw new IOException(T(Setup.Brand + " 仍在运行且无法自动退出，请先退出托盘程序后重试。",
                                Setup.Brand + " is still running and could not be stopped automatically."));
                    }
                    catch (UnauthorizedAccessException ex)
                    {
                        Log("stage: stop-running-post-extract denied: " + ex.Message);
                        throw new IOException(T("无权自动退出正在运行的 " + Setup.Brand + "，请先从托盘菜单退出后重试。",
                            "No permission to stop the running " + Setup.Brand + ". Exit it from the tray menu and retry."), ex);
                    }
                    if (cancelRequested) throw new OperationCanceledException();
                }
                string lastError = null;
                string firstError = null;
                string fallbackError = null;
                Action<string> handleLine = line =>
                {
                    Log(line);
                    if (line.StartsWith("@@progress "))
                    {
                        var m = Regex.Match(line, "\"stage\":\"([a-z-]+)\",\"fraction\":([0-9.eE-]+)");
                        if (!m.Success) return;
                        string stage = m.Groups[1].Value;
                        double fraction = double.Parse(m.Groups[2].Value, System.Globalization.CultureInfo.InvariantCulture);
                        double[] range;
                        if (!Stages.TryGetValue(stage, out range)) return;
                        if (stage == "commit" || stage == "done") canCancel = false;
                        if (lastDetailStage != stage)
                        {
                            lastDetailStage = stage;
                            AppendDetail(StageLabel(stage));
                        }
                        Report(StageLabel(stage) + (stage == "copy" ? " " + (int)(fraction * 100) + "%" : ""), range[0] + (range[1] - range[0]) * fraction);
                    }
                    else if (line.StartsWith("[stderr] ") && line.Trim().Length > 9)
                    {
                        // Keep both first and last meaningful stderr lines so the user sees
                        // both the root exception and the final error context instead of a black box.
                        string error = line.Substring(9).Trim();
                        if (error.Length > 0 && !error.StartsWith("+"))
                        {
                            if (firstError == null) firstError = error;
                            lastError = error;
                        }
                        else if (error.Length > 0 && fallbackError == null)
                        {
                            fallbackError = error;
                        }
                    }
                };
                if (Setup.CanRunNativeInstall(package))
                {
                    var nativeArgs = new List<string>
                    {
                        "-InstallDir", root,
                        "-Progress", "-MovePayload",
                        "-CancelFile", cancelFile,
                        "-Locale", en ? "en" : "zh",
                    };
                    if (archiveVerified) nativeArgs.Add("-ArchiveVerified");
                    if (!desktop && !upgrade) nativeArgs.Add("-NoDesktopShortcut");
                    nativeArgs.Add(autostart ? "-Autostart" : "-NoAutostart");
                    Log("stage: run-native-install");
                    code = Setup.RunNativeInstall(package, nativeArgs.ToArray(), temp, Log, handleLine);
                    Log("stage: native-install-exit code=" + code);
                }
                else
                {
                    string arguments = "-NoProfile -ExecutionPolicy Bypass -File " + Setup.Quote(Path.Combine(package, "install.ps1"))
                        + " -InstallDir " + Setup.Quote(root)
                        + " -Progress -MovePayload"
                        + (archiveVerified ? " -ArchiveVerified" : "")
                        + " -CancelFile " + Setup.Quote(cancelFile)
                        + " -Locale " + (en ? "en" : "zh")
                        + (desktop || upgrade ? "" : " -NoDesktopShortcut")
                        + (autostart ? " -Autostart" : " -NoAutostart");
                    Log("stage: run-install-ps1");
                    code = Setup.Run(Setup.PowerShell, arguments, handleLine, temp);
                    Log("stage: install-ps1-exit code=" + code);
                }
                if (code != 0)
                    failure = Setup.FormatFailureSummary(firstError ?? fallbackError, lastError, code, 800);
                else
                {
                    AppendDetail(T("安装完成。", "Installation complete."));
                    Report(T("安装完成", "Installation complete"), 1);
                }
            }
            catch (OperationCanceledException) { code = 2; }
            catch (Exception e) { failure = e.Message; code = 1; Log("error " + e); }
            finally
            {
                canCancel = false;
                Setup.DeleteDirectoryBestEffort(temp);
            }
            BeginInvoke((Action)delegate { Finished(code, failure); });
        }) { IsBackground = true };
        worker.Start();
    }

    void UpdateFinishText()
    {
        if (lastFinishCode == 2)
            finishText.Text = T(
                "安装已取消，已回滚所有更改" + (existingRoot != null ? "，原版本保持可用" : "") + "。",
                "Setup was cancelled and all changes were rolled back" + (existingRoot != null ? ". Your previous version remains usable." : "."));
        else if (!succeeded)
        {
            // Show where the log actually is; an empty path left the user with nothing to send us.
            string where = string.IsNullOrEmpty(logFile) ? T("（未能创建日志文件）", "(Could not create log file)") : logFile;
            finishText.Text = T("安装失败：", "Setup failed: ") + (string.IsNullOrEmpty(lastFinishFailure) ? T("未知错误", "Unknown error") : lastFinishFailure)
                + T("\n\n已自动回滚，" + (existingRoot != null ? "原版本保持可用，数据未受影响。" : "没有留下半装的文件。"),
                    "\n\nChanges were automatically rolled back. " + (existingRoot != null ? "Your previous version and data remain intact." : "No partial files were left behind."))
                + T("\n安装日志：", "\nSetup log: ") + where;
            openLog.Visible = !string.IsNullOrEmpty(logFile) && File.Exists(logFile);
        }
        else
            finishText.Text = Setup.Brand + " " + version + (existingRoot != null ? T(" 已升级到：\n", " has been upgraded at:\n") : T(" 已安装到：\n", " has been installed to:\n")) + folder.Text
                + T("\n\n您可从开始菜单或桌面快捷方式启动 " + Setup.Brand + "；运行时右下角系统托盘图标提供打开、检查更新、设置和退出功能。",
                    "\n\nYou can launch " + Setup.Brand + " from the Start Menu or Desktop shortcut. While running, the system tray icon provides Open, Check for Updates, Settings, and Exit.");
    }

    void Finished(int code, string failure)
    {
        installing = false;
        ExitCode = code;
        lastFinishCode = code;
        lastFinishFailure = failure;
        succeeded = code == 0;
        Log("exit " + code);
        CloseLog();
        UpdateFinishText();
        Show(PageFinish);
    }

    void Cancel()
    {
        if (!installing) { ExitCode = 2; Close(); return; }
        if (cancelRequested) return;
        if (!canCancel) { MessageBox.Show(this, T("正在完成最后的步骤，无法取消，请稍候。", "Finishing the final steps. Setup cannot be cancelled right now—please wait."), Setup.Brand); return; }
        if (MessageBox.Show(this, T("确定要取消安装吗？已完成的步骤会被回滚。", "Are you sure you want to cancel Setup? Completed steps will be rolled back."), Setup.Brand, MessageBoxButtons.YesNo, MessageBoxIcon.Question) != DialogResult.Yes) return;
        try
        {
            using (File.Open(cancelFile, FileMode.CreateNew, FileAccess.Write)) { }
        }
        catch (Exception e)
        {
            string message = !canCancel || File.Exists(cancelFile)
                ? T("正在完成最后的步骤，无法取消，请稍候。", "Finishing the final steps. Setup cannot be cancelled right now—please wait.")
                : T("未能提交取消请求：", "Could not submit cancellation request: ") + e.Message;
            MessageBox.Show(this, message, Setup.Brand);
            return;
        }
        cancelRequested = true;
        cancel.Enabled = false;
        stepLabel.Text = T("正在取消并回滚，请稍候…", "Cancelling and rolling back, please wait...");
        AppendDetail(T("用户取消安装，正在回滚…", "Setup cancelled by user; rolling back..."));
    }

    void OpenLog()
    {
        if (string.IsNullOrEmpty(logFile) || !File.Exists(logFile)) return;
        try { Process.Start(new ProcessStartInfo(logFile) { UseShellExecute = true }); }
        catch (Exception e) { MessageBox.Show(this, T("未能打开日志：", "Could not open setup log: ") + e.Message + T("\n\n请手动打开：\n", "\n\nPlease open it manually:\n") + logFile, Setup.Brand); }
    }

    static void LaunchInstalled(string root)
    {
        try
        {
            string current = File.ReadAllText(Path.Combine(root, "current.txt")).Trim();
            string tray = Setup.IsSafeVersionId(current)
                ? Path.Combine(root, "versions", current, "auriga", "tray", "AurigaDesktop.exe")
                : "";
            string target = tray.Length > 0 && File.Exists(tray) ? tray : Path.Combine(root, "bin", "auriga-desktop.cmd");
            if (Setup.IsElevated())
            {
                // Delegate launch through explorer.exe so the tray runs at the desktop user's
                // standard (non-elevated) integrity level rather than inheriting setup elevation.
                // Always wrap in quotes so paths with commas are not parsed as explorer switches.
                string explorer = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Windows), "explorer.exe");
                if (File.Exists(explorer))
                {
                    Process.Start(new ProcessStartInfo(explorer, "\"" + target + "\"") { UseShellExecute = false });
                    return;
                }
            }
            if (tray.Length > 0 && File.Exists(tray))
                Process.Start(new ProcessStartInfo(tray) { UseShellExecute = false, WorkingDirectory = root });
            else
                Process.Start(new ProcessStartInfo(target) { UseShellExecute = true, WindowStyle = ProcessWindowStyle.Minimized });
        }
        catch (Exception) { }
    }
}
