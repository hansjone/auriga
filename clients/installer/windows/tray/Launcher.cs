// Lightweight native launcher placed in <InstallDir>\bin\AurigaDesktop.exe.
// Gives Start menu and desktop shortcuts a stable .exe target with an embedded
// icon so Windows shows standard app actions (Pin to taskbar, Run as
// administrator, Uninstall) and refreshes icons cleanly across upgrades.
using System;
using System.Collections.Generic;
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

            string ver = ReadCurrentVersion(root);
            if (string.IsNullOrEmpty(ver)) return 1;

            string versionDir = Path.Combine(root, "versions", ver);
            string trayExe = Path.Combine(versionDir, "auriga", "tray", "AurigaDesktop.exe");
            if (File.Exists(trayExe))
            {
                var info = new ProcessStartInfo
                {
                    FileName = trayExe,
                    Arguments = JoinArgs(args),
                    WorkingDirectory = root,
                    UseShellExecute = false
                };
                using (Process p = Process.Start(info)) { }
                return 0;
            }

            // Fallback for older versions without a tray executable: invoke bundled node.exe
            // directly with UseShellExecute=false so user arguments never pass through cmd.exe.
            string nodeExe = Path.Combine(versionDir, "upstream", "node", "node.exe");
            string cliScript = Path.Combine(versionDir, "auriga", "runtime", "cli.mjs");
            if (File.Exists(nodeExe) && File.Exists(cliScript))
            {
                var nodeArgs = new List<string> { cliScript, "launch", "--root", root, "--" };
                if (args != null) nodeArgs.AddRange(args);
                var info = new ProcessStartInfo
                {
                    FileName = nodeExe,
                    Arguments = JoinArgs(nodeArgs.ToArray()),
                    WorkingDirectory = root,
                    UseShellExecute = false,
                    CreateNoWindow = true,
                    WindowStyle = ProcessWindowStyle.Hidden
                };
                using (Process p = Process.Start(info)) { }
                return 0;
            }

            return 1;
        }
        catch
        {
            return 1;
        }
    }

    static string ReadCurrentVersion(string root)
    {
        string currentFile = Path.Combine(root, "current.txt");
        if (!File.Exists(currentFile)) return null;
        string firstLine;
        using (var reader = new StreamReader(currentFile, Encoding.UTF8, true))
        {
            firstLine = reader.ReadLine();
        }
        if (string.IsNullOrEmpty(firstLine)) return null;
        string ver = firstLine.TrimStart('\uFEFF').Trim();
        return SafeVersion.IsMatch(ver) ? ver : null;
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
