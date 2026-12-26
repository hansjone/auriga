// Lightweight native launcher placed in <InstallDir>\bin\AurigaDesktop.exe.
// Gives Start menu and desktop shortcuts a stable .exe target with an embedded
// icon so Windows shows standard app actions (Pin to taskbar, Run as
// administrator, Uninstall) and refreshes icons cleanly across upgrades.
using System;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Text.RegularExpressions;

static class Program
{
    static readonly Regex SafeVersion = new Regex(@"^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$", RegexOptions.Compiled);

    [STAThread]
    static int Main(string[] args)
    {
        try
        {
            string exeDir = Path.GetDirectoryName(typeof(Program).Assembly.Location);
            if (string.IsNullOrEmpty(exeDir)) return 1;
            string root = Directory.GetParent(exeDir) != null
                ? Directory.GetParent(exeDir).FullName
                : exeDir;

            string trayExe = ResolveTrayExe(root);
            if (!string.IsNullOrEmpty(trayExe))
            {
                var info = new ProcessStartInfo
                {
                    FileName = trayExe,
                    Arguments = JoinArgs(args),
                    WorkingDirectory = root,
                    UseShellExecute = false
                };
                Process.Start(info);
                return 0;
            }

            string cmd = Path.Combine(exeDir, "auriga-desktop.cmd");
            if (File.Exists(cmd))
            {
                string comspec = Environment.GetEnvironmentVariable("ComSpec");
                if (string.IsNullOrEmpty(comspec))
                    comspec = Path.Combine(Environment.SystemDirectory, "cmd.exe");
                string forwarded = JoinArgs(args);
                string cmdArgs = string.IsNullOrEmpty(forwarded)
                    ? "/c \"\"" + cmd + "\"\""
                    : "/c \"\"" + cmd + "\" " + forwarded + "\"";
                var info = new ProcessStartInfo
                {
                    FileName = comspec,
                    Arguments = cmdArgs,
                    WorkingDirectory = root,
                    UseShellExecute = false,
                    CreateNoWindow = true,
                    WindowStyle = ProcessWindowStyle.Hidden
                };
                Process.Start(info);
                return 0;
            }

            return 1;
        }
        catch
        {
            return 1;
        }
    }

    static string ResolveTrayExe(string root)
    {
        string currentFile = Path.Combine(root, "current.txt");
        if (!File.Exists(currentFile)) return null;
        string raw = File.ReadAllText(currentFile, Encoding.UTF8);
        if (string.IsNullOrEmpty(raw)) return null;
        int nl = raw.IndexOfAny(new[] { '\r', '\n' });
        string ver = (nl >= 0 ? raw.Substring(0, nl) : raw).Trim().TrimStart('\uFEFF');
        if (!SafeVersion.IsMatch(ver)) return null;
        string candidate = Path.Combine(root, "versions", ver, "auriga", "tray", "AurigaDesktop.exe");
        return File.Exists(candidate) ? candidate : null;
    }

    static string JoinArgs(string[] args)
    {
        if (args == null || args.Length == 0) return "";
        var sb = new StringBuilder();
        for (int i = 0; i < args.Length; i++)
        {
            if (i > 0) sb.Append(' ');
            sb.Append(QuoteArg(args[i] ?? ""));
        }
        return sb.ToString();
    }

    static string QuoteArg(string arg)
    {
        if (arg.Length == 0) return "\"\"";
        bool needsQuotes = false;
        for (int i = 0; i < arg.Length; i++)
        {
            char c = arg[i];
            if (c == ' ' || c == '\t' || c == '"')
            {
                needsQuotes = true;
                break;
            }
        }
        if (!needsQuotes) return arg;
        var sb = new StringBuilder();
        sb.Append('"');
        int backslashes = 0;
        for (int i = 0; i < arg.Length; i++)
        {
            char c = arg[i];
            if (c == '\\')
            {
                backslashes++;
            }
            else if (c == '"')
            {
                sb.Append('\\', backslashes * 2 + 1);
                sb.Append('"');
                backslashes = 0;
            }
            else
            {
                if (backslashes > 0)
                {
                    sb.Append('\\', backslashes);
                    backslashes = 0;
                }
                sb.Append(c);
            }
        }
        if (backslashes > 0) sb.Append('\\', backslashes * 2);
        sb.Append('"');
        return sb.ToString();
    }
}
