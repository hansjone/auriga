using System;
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
        const int SW_SHOWMINNOACTIVE = 7;
        const uint SHCNE_UPDATEITEM = 0x00002000;
        const uint SHCNF_PATHW = 0x0005;
        const uint SHCNF_FLUSHNOWAIT = 0x2000;

        [DllImport("shell32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
        static extern void SHChangeNotify(uint eventId, uint flags, string item1, IntPtr item2);

        public static string UninstallLabel(string name)
        {
            return "\u5378\u8f7d " + name;
        }

        // Explorer caches icons by location. Keep one persistent icon per distinct
        // image, including across rollbacks and pruning of version directories.
        public static string CacheIcon(string root)
        {
            string source = Path.Combine(root, "bin", "auriga.ico");
            if (!File.Exists(source)) return source;
            try
            {
                byte[] image = File.ReadAllBytes(source);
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
            var link = (IShellLinkW)new ShellLink();
            try
            {
                var file = (IPersistFile)link;
                if (File.Exists(path)) file.Load(path, 0);
                link.SetPath(target);
                link.SetWorkingDirectory(directory);
                link.SetShowCmd(SW_SHOWMINNOACTIVE);
                link.SetDescription(description);
                if (File.Exists(icon)) link.SetIconLocation(icon, 0);
                file.Save(path, true);
                SHChangeNotify(SHCNE_UPDATEITEM, SHCNF_PATHW | SHCNF_FLUSHNOWAIT, path, IntPtr.Zero);
            }
            finally { Marshal.FinalReleaseComObject(link); }
        }

        public static void SetIcon(string path, string expectedTarget, string icon)
        {
            var link = (IShellLinkW)new ShellLink();
            try
            {
                var file = (IPersistFile)link;
                file.Load(path, 0);
                if (!String.Equals(PathFrom(link), expectedTarget, StringComparison.OrdinalIgnoreCase)) return;
                if (String.Equals(IconFrom(link), icon + ",0", StringComparison.OrdinalIgnoreCase)) return;
                link.SetIconLocation(icon, 0);
                file.Save(path, true);
                SHChangeNotify(SHCNE_UPDATEITEM, SHCNF_PATHW | SHCNF_FLUSHNOWAIT, path, IntPtr.Zero);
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
            var target = new StringBuilder(260);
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
