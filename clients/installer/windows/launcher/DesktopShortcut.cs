using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
using System.Security.Cryptography;
using System.Text;

namespace Auriga.Windows
{
    // WScript.Shell converts shortcut paths through the process ANSI code page.
    // Both IShellLinkW and IPersistFile use UTF-16 paths.
    public static class DesktopShortcut
    {
        const uint SLGP_RAWPATH = 4;
        const int SW_SHOWNORMAL = 1;
        const int SW_SHOWMINNOACTIVE = 7;
        const uint SHCNE_UPDATEITEM = 0x00002000;
        const uint SHCNE_ASSOCCHANGED = 0x08000000;
        const uint SHCNF_IDLIST = 0x0000;
        const uint SHCNF_PATHW = 0x0005;
        const uint SHCNF_FLUSHNOWAIT = 0x2000;

        [DllImport("shell32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
        static extern void SHChangeNotify(uint eventId, uint flags, string item1, IntPtr item2);

        [DllImport("shell32.dll", EntryPoint = "SHChangeNotify", ExactSpelling = true)]
        static extern void SHChangeNotifyRaw(uint eventId, uint flags, IntPtr item1, IntPtr item2);

        static void NotifyShellUpdated(string path, bool refreshAssoc)
        {
            SHChangeNotify(SHCNE_UPDATEITEM, SHCNF_PATHW | SHCNF_FLUSHNOWAIT, path, IntPtr.Zero);
            if (refreshAssoc)
                SHChangeNotifyRaw(SHCNE_ASSOCCHANGED, SHCNF_IDLIST | SHCNF_FLUSHNOWAIT, IntPtr.Zero, IntPtr.Zero);
        }

        static bool SamePath(string a, string b)
        {
            if (string.IsNullOrEmpty(a) || string.IsNullOrEmpty(b)) return false;
            try
            {
                return string.Equals(
                    Path.GetFullPath(a).TrimEnd('\\', '/'),
                    Path.GetFullPath(b).TrimEnd('\\', '/'),
                    StringComparison.OrdinalIgnoreCase);
            }
            catch
            {
                return string.Equals(a.TrimEnd('\\', '/'), b.TrimEnd('\\', '/'), StringComparison.OrdinalIgnoreCase);
            }
        }

        static int ShowCmdForTarget(string target)
        {
            if (!string.IsNullOrEmpty(target) &&
                (target.EndsWith(".cmd", StringComparison.OrdinalIgnoreCase) ||
                 target.EndsWith(".bat", StringComparison.OrdinalIgnoreCase)))
                return SW_SHOWMINNOACTIVE;
            return SW_SHOWNORMAL;
        }

        public static string UninstallLabel(string name)
        {
            return "\u5378\u8f7d " + name;
        }

        // Start and the notification area follow the Windows shell theme,
        // which can be different from the user's app theme.
        public static bool DarkShell()
        {
            return DarkTheme("SystemUsesLightTheme");
        }

        // The installed-apps list belongs to Settings, not Explorer.
        public static bool DarkApps()
        {
            return DarkTheme("AppsUseLightTheme");
        }

        static bool DarkTheme(string setting)
        {
            try
            {
                return object.Equals(Microsoft.Win32.Registry.GetValue(
                    @"HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize",
                    setting, 1), 0);
            }
            catch (System.Security.SecurityException) { return false; }
            catch (UnauthorizedAccessException) { return false; }
            catch (IOException) { return false; }
        }

        // Explorer caches icons by location. Keep one persistent icon per distinct
        // image, including across rollbacks and pruning of version directories.
        public static string CacheIcon(string root)
        {
            return CacheIconForTheme(root, DarkShell());
        }

        public static string CacheAppIcon(string root)
        {
            return CacheIconForTheme(root, DarkApps());
        }

        internal static string CacheIconForTheme(string root, bool darkBackground)
        {
            string source = Path.Combine(root, "bin", "auriga.ico");
            if (!File.Exists(source)) return source;
            try
            {
                string white = Path.Combine(root, "bin", "auriga-white.ico");
                byte[] image = File.ReadAllBytes(darkBackground && File.Exists(white) ? white : source);
                using (var sha = SHA256.Create())
                {
                    string hash = BitConverter.ToString(sha.ComputeHash(image)).Replace("-", "").ToLowerInvariant();
                    string path = Path.Combine(root, "bin", "auriga-icon-" + hash + ".ico");
                    if (!File.Exists(path) || BitConverter.ToString(sha.ComputeHash(File.ReadAllBytes(path))).Replace("-", "").ToLowerInvariant() != hash)
                        File.WriteAllBytes(path, image);
                    return path;
                }
            }
            catch (IOException) { return source; }
            catch (UnauthorizedAccessException) { return source; }
        }

        public static string GetTarget(string path)
        {
            var link = (IShellLinkW)new ShellLink();
            try
            {
                ((IPersistFile)link).Load(path, 0);
                return PathFrom(link);
            }
            catch (COMException)
            {
                return "";
            }
            catch (IOException)
            {
                return "";
            }
            catch (UnauthorizedAccessException)
            {
                return "";
            }
            finally { Marshal.FinalReleaseComObject(link); }
        }

        public static void Save(string path, string target, string directory, string description, string icon)
        {
            bool existed = File.Exists(path);
            string prevTarget = existed ? GetTarget(path) : "";
            string prevIcon = "";
            if (existed)
            {
                try { prevIcon = GetIcon(path); }
                catch (COMException) { }
                catch (IOException) { }
                catch (UnauthorizedAccessException) { }
            }
            var link = (IShellLinkW)new ShellLink();
            try
            {
                var file = (IPersistFile)link;
                link.SetPath(target);
                link.SetWorkingDirectory(directory);
                link.SetShowCmd(ShowCmdForTarget(target));
                link.SetDescription(description);
                bool hasIcon = !string.IsNullOrEmpty(icon) && File.Exists(icon);
                if (hasIcon) link.SetIconLocation(icon, 0);
                else link.SetIconLocation("", 0);
                file.Save(path, true);
                bool iconChanged = hasIcon
                    ? !string.Equals(prevIcon, icon + ",0", StringComparison.OrdinalIgnoreCase)
                    : !string.IsNullOrEmpty(prevIcon) && !string.Equals(prevIcon, ",0", StringComparison.OrdinalIgnoreCase);
                bool changed = !existed || !SamePath(prevTarget, target) || iconChanged;
                NotifyShellUpdated(path, changed);
            }
            finally { Marshal.FinalReleaseComObject(link); }
        }

        // A previous installer can have lost shell.json or recorded only the
        // desktop link. Also inspect the two standard, per-user locations.
        // Discovery is not ownership: never repair by filename alone.
        static void FindBrandLinks(HashSet<string> links, string setting, Environment.SpecialFolder folder)
        {
            string dir = Environment.GetEnvironmentVariable(setting);
            if (string.IsNullOrEmpty(dir)) dir = Environment.GetFolderPath(folder);
            if (string.IsNullOrEmpty(dir) || !Path.IsPathRooted(dir) || !Directory.Exists(dir)) return;
            try
            {
                foreach (string path in Directory.GetFiles(dir, "Auriga*.lnk", SearchOption.TopDirectoryOnly))
                    if (System.Text.RegularExpressions.Regex.IsMatch(Path.GetFileName(path),
                        @"^Auriga (DSH|Desktop)( \([0-9a-f]{16}\))?\.lnk$",
                        System.Text.RegularExpressions.RegexOptions.IgnoreCase | System.Text.RegularExpressions.RegexOptions.CultureInvariant))
                        links.Add(path);
            }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
        }

        public static List<string> RecordedLinks(object raw)
        {
            var links = new List<string>();
            if (raw is string) links.Add((string)raw);
            else if (raw is System.Collections.IEnumerable)
                foreach (object entry in (System.Collections.IEnumerable)raw)
                    if (entry is string) links.Add((string)entry);
            return links;
        }

        // Called after an upgrade/rollback commits and on tray startup or a
        // theme change. Only the icon is updated. No creation, retargeting or
        // removal is allowed here, even when registration is missing.
        public static string RefreshIcons(string root, List<string> recorded, Action<string> warn, List<string> owned = null)
        {
            string icon = CacheIcon(root);
            if (!File.Exists(icon)) return icon;
            string exe = Path.Combine(root, "bin", "AurigaDesktop.exe");
            string cmd = Path.Combine(root, "bin", "auriga-desktop.cmd");
            var links = new HashSet<string>(recorded, StringComparer.OrdinalIgnoreCase);
            FindBrandLinks(links, "AURIGA_START_MENU_DIR", Environment.SpecialFolder.Programs);
            FindBrandLinks(links, "AURIGA_DESKTOP_DIR", Environment.SpecialFolder.DesktopDirectory);
            foreach (string path in links)
            {
                try
                {
                    if (string.IsNullOrEmpty(path) || !path.EndsWith(".lnk", StringComparison.OrdinalIgnoreCase) ||
                        !Path.IsPathRooted(path) || !File.Exists(path) ||
                        (File.GetAttributes(path) & FileAttributes.ReparsePoint) != 0) continue;
                    if (SetIcon(path, exe, cmd, icon) && owned != null) owned.Add(path);
                }
                catch (Exception e) { warn("shortcut icon refresh failed: " + e.Message); }
            }
            return icon;
        }

        static bool SetIcon(string path, string exe, string cmd, string icon)
        {
            var link = (IShellLinkW)new ShellLink();
            try
            {
                var file = (IPersistFile)link;
                file.Load(path, 0);
                string target = PathFrom(link);
                if (!Path.IsPathRooted(target) || (!SamePath(target, exe) && !SamePath(target, cmd))) return false;
                if (String.Equals(IconFrom(link), icon + ",0", StringComparison.OrdinalIgnoreCase)) return true;
                link.SetIconLocation(icon, 0);
                file.Save(path, true);
                NotifyShellUpdated(path, true);
                return true;
            }
            finally { Marshal.FinalReleaseComObject(link); }
        }

        public static string GetIcon(string path)
        {
            var link = (IShellLinkW)new ShellLink();
            try
            {
                ((IPersistFile)link).Load(path, 0);
                return IconFrom(link);
            }
            finally { Marshal.FinalReleaseComObject(link); }
        }

        static string IconFrom(IShellLinkW link)
        {
            var icon = new StringBuilder(32768);
            int index;
            link.GetIconLocation(icon, icon.Capacity, out index);
            return icon.ToString() + "," + index.ToString(System.Globalization.CultureInfo.InvariantCulture);
        }

        static string PathFrom(IShellLinkW link)
        {
            var target = new StringBuilder(32768);
            link.GetPath(target, target.Capacity, IntPtr.Zero, SLGP_RAWPATH);
            var path = target.ToString();
            return path.StartsWith("%", StringComparison.Ordinal) ? Environment.ExpandEnvironmentVariables(path) : path;
        }

        [ComImport, Guid("00021401-0000-0000-C000-000000000046")]
        class ShellLink { }

        // Keep the method order from the Windows SDK's IShellLinkW definition.
        [ComImport, Guid("000214F9-0000-0000-C000-000000000046")]
        [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface IShellLinkW
        {
            void GetPath([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder path, int count, IntPtr data, uint flags);
            void GetIDList(out IntPtr idList);
            void SetIDList(IntPtr idList);
            void GetDescription([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder description, int count);
            void SetDescription([MarshalAs(UnmanagedType.LPWStr)] string description);
            void GetWorkingDirectory([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder path, int count);
            void SetWorkingDirectory([MarshalAs(UnmanagedType.LPWStr)] string path);
            void GetArguments([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder arguments, int count);
            void SetArguments([MarshalAs(UnmanagedType.LPWStr)] string arguments);
            void GetHotkey(out ushort hotkey);
            void SetHotkey(ushort hotkey);
            void GetShowCmd(out int command);
            void SetShowCmd(int command);
            void GetIconLocation([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder path, int count, out int index);
            void SetIconLocation([MarshalAs(UnmanagedType.LPWStr)] string path, int index);
            void SetRelativePath([MarshalAs(UnmanagedType.LPWStr)] string path, uint reserved);
            void Resolve(IntPtr window, uint flags);
            void SetPath([MarshalAs(UnmanagedType.LPWStr)] string path);
        }
    }
}
