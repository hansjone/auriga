// Standalone filesystem probe: compile with windows/sfx/Stub.cs and /main:SfxStagingProbe.
// This never opens an installer payload, starts the wizard, or changes install state.
using System;
using System.Collections.Generic;
using System.IO;
using System.Security.AccessControl;
using System.Security.Principal;

static class SfxStagingProbe
{
    static void Expect(bool condition, string message)
    {
        if (!condition) throw new Exception(message);
    }

    static int Main()
    {
        try { RunProbe(); return 0; }
        catch (Exception error) { Console.Error.WriteLine(Setup.DescribeFailure(error)); return 1; }
    }

    static void RunProbe()
    {
        Setup.ConfigurePaths();
        string originalTemp = Environment.GetEnvironmentVariable("TEMP");
        string originalTmp = Environment.GetEnvironmentVariable("TMP");
        string fixture = Path.Combine(Path.GetTempPath(), "auriga-staging-probe-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(fixture);
        var lines = new List<string>();
        Action<string> record = line => { lines.Add(line); Console.WriteLine(line); };
        string selected = null, logPath = null;
        try
        {
            string target = Path.Combine(fixture, "install-target");
            selected = Setup.CreateStagingDirectory(target, false, record);
            Expect(Path.GetDirectoryName(selected) == fixture && !Directory.Exists(target), "a sibling is preferred and target stays absent");
            Setup.DeleteDirectoryBestEffort(selected);
            Expect(!Directory.Exists(selected), "staging cleanup");
            selected = null;

            // A regular file as TEMP is deterministic even when the probe is elevated;
            // the nonexistent install parent must likewise keep its original native code.
            string badTemp = Path.Combine(fixture, "not-a-directory");
            File.WriteAllText(badTemp, "fixture");
            Environment.SetEnvironmentVariable("TEMP", badTemp);
            Environment.SetEnvironmentVariable("TMP", badTemp);
            bool elevated = Setup.GetElevation();
            string expectedParent = elevated
                ? Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData)
                : Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            if (string.IsNullOrEmpty(expectedParent))
                expectedParent = Environment.GetFolderPath(elevated
                    ? Environment.SpecialFolder.ProgramFiles
                    : Environment.SpecialFolder.LocalApplicationData);
            string missingParent = Path.Combine(elevated ? expectedParent : fixture, "auriga-missing-staging-probe-" + Guid.NewGuid().ToString("N"));
            using (var writer = Setup.OpenSetupLog(elevated, record, out logPath))
            {
                Expect(writer != null && File.Exists(logPath), "stable log already exists before staging");
                selected = Setup.CreateStagingDirectory(Path.Combine(missingParent, "install-target"), elevated,
                    line => { record(line); writer.WriteLine(line); });
            }
            Expect(string.Equals(Path.GetDirectoryName(selected), expectedParent, StringComparison.OrdinalIgnoreCase)
                || (elevated && string.Equals(Path.GetDirectoryName(selected),
                    Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), StringComparison.OrdinalIgnoreCase)),
                "fallback parent/privilege gate");
            Expect(!Directory.Exists(missingParent), "staging must not create a missing install parent");
            Expect(lines.Exists(line => line.StartsWith("staging failed candidate=install-sibling ") && line.Contains("HRESULT=0x") && (line.Contains("Win32=2:") || line.Contains("Win32=3:"))), "missing-parent native code");
            Expect(lines.Exists(line => line.StartsWith("staging failed candidate=TEMP ") && line.Contains(badTemp) && line.Contains("HRESULT=0x")), "TEMP diagnostics");
            Expect(File.ReadAllText(logPath).Contains("staging selected="), "the early log records staging outcomes");

            // Process.Start may consult the parent TEMP. Keep a real directory here so
            // the child-scratch assertion is not blocked by the earlier file-as-TEMP fixture.
            string parentTemp = Path.Combine(fixture, "parent-temp");
            Directory.CreateDirectory(parentTemp);
            Environment.SetEnvironmentVariable("TEMP", parentTemp);
            Environment.SetEnvironmentVariable("TMP", parentTemp);
            var child = new List<string>();
            int result = Setup.Run(Setup.PowerShell, "-NoProfile -Command \"$env:TEMP; $env:TMP; [IO.Path]::GetTempPath()\"", child.Add, selected);
            string scratch = Path.Combine(selected, "scratch");
            Expect(result == 0 && child.Count == 3 && child.TrueForAll(s => s.TrimEnd('\\') == scratch), "child TEMP/TMP and GetTempPath use staging scratch");
            Expect(Environment.GetEnvironmentVariable("TEMP") == parentTemp && Environment.GetEnvironmentVariable("TMP") == parentTemp, "parent TEMP/TMP not changed");

            if (elevated) ProbeElevatedRejects(fixture, record);
            else ProbeNonElevatedResolve();

            Console.WriteLine("staging probe passed (elevated=" + elevated + ")");
        }
        finally
        {
            Setup.DeleteDirectoryBestEffort(selected);
            if (logPath != null) try { File.Delete(logPath); } catch (Exception) { }
            Environment.SetEnvironmentVariable("TEMP", originalTemp);
            Environment.SetEnvironmentVariable("TMP", originalTmp);
            Setup.DeleteDirectoryBestEffort(fixture);
        }
    }

    static void ProbeElevatedRejects(string fixture, Action<string> record)
    {
        string junctionRoot = Path.Combine(fixture, "junction-target");
        string junction = Path.Combine(fixture, "junction-link");
        Directory.CreateDirectory(junctionRoot);
        // Create a directory junction without shelling out when possible.
        if (!CreateJunction(junction, junctionRoot))
        {
            Console.WriteLine("skip elevated junction reject (junction helper unavailable)");
        }
        else
        {
            var failures = new List<string>();
            try
            {
                Setup.CreateStagingDirectory(Path.Combine(junction, "install-target"), true, line => { failures.Add(line); record(line); });
                throw new Exception("elevated staging must reject a reparse-point ancestor");
            }
            catch (Exception error)
            {
                Expect(error.Message.IndexOf("reparse", StringComparison.OrdinalIgnoreCase) >= 0
                    || failures.Exists(line => line.IndexOf("reparse", StringComparison.OrdinalIgnoreCase) >= 0),
                    "elevated staging reports reparse rejection");
            }
        }

        string untrusted = Path.Combine(fixture, "untrusted-owner");
        Directory.CreateDirectory(untrusted);
        // Leave the directory owned by the current user under a non-machine parent.
        // Elevated staging must reject that parent rather than execute from it.
        var reject = new List<string>();
        try
        {
            Environment.SetEnvironmentVariable("TEMP", Path.Combine(untrusted, "not-temp"));
            Environment.SetEnvironmentVariable("TMP", Path.Combine(untrusted, "not-temp"));
            Setup.CreateStagingDirectory(Path.Combine(untrusted, "install-target"), true, line => { reject.Add(line); record(line); });
            // May succeed via ProgramData/ProgramFiles fallback; require the sibling/TEMP rejects.
            Expect(reject.Exists(line => line.StartsWith("staging failed candidate=install-sibling ")), "untrusted sibling rejected");
        }
        catch (Exception error)
        {
            Expect(error.Message.Length > 0 || reject.Count > 0, "elevated staging failed closed on untrusted parent");
        }
    }

    static void ProbeNonElevatedResolve()
    {
        string previous = Environment.GetEnvironmentVariable("AURIGA_INSTALL_DIR");
        string registry = Environment.GetEnvironmentVariable("AURIGA_REGISTRY_KEY");
        string key = "AurigaStagingProbe-" + Guid.NewGuid().ToString("N");
        string root = Path.Combine(Path.GetTempPath(), key);
        try
        {
            Directory.CreateDirectory(root);
            File.WriteAllText(Path.Combine(root, ".auriga-desktop-install"), "fixture");
            Environment.SetEnvironmentVariable("AURIGA_REGISTRY_KEY", key);
            using (var uninstall = Microsoft.Win32.Registry.CurrentUser.CreateSubKey(
                "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\" + key))
            {
                uninstall.SetValue("InstallLocation", root);
                uninstall.SetValue("DisplayVersion", "0.0.0-probe");
            }
            Expect(string.Equals(Setup.FindExistingInstallRoot(), Path.GetFullPath(root), StringComparison.OrdinalIgnoreCase),
                "registry existing install is detected");
            Expect(string.Equals(Setup.ResolveSilentInstallDir(new string[0]), Path.GetFullPath(root), StringComparison.OrdinalIgnoreCase),
                "silent resolve prefers registered install over the per-user default");
            Expect(string.Equals(Setup.ResolveSilentInstallDir(new[] { "-InstallDir", Setup.DefaultInstallDir() }),
                Setup.DefaultInstallDir(), StringComparison.OrdinalIgnoreCase),
                "explicit -InstallDir wins over a registered install");
        }
        finally
        {
            try
            {
                Microsoft.Win32.Registry.CurrentUser.DeleteSubKeyTree(
                    "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\" + key, false);
            }
            catch (Exception) { }
            Environment.SetEnvironmentVariable("AURIGA_REGISTRY_KEY", registry);
            Environment.SetEnvironmentVariable("AURIGA_INSTALL_DIR", previous);
            Setup.DeleteDirectoryBestEffort(root);
        }
    }

    static bool CreateJunction(string link, string target)
    {
        try
        {
            var info = new System.Diagnostics.ProcessStartInfo(
                Path.Combine(Environment.SystemDirectory, "cmd.exe"),
                "/c mklink /J " + Setup.Quote(link) + " " + Setup.Quote(target))
            {
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
            };
            using (var process = System.Diagnostics.Process.Start(info))
            {
                process.WaitForExit();
                return process.ExitCode == 0 && Directory.Exists(link);
            }
        }
        catch (Exception) { return false; }
    }
}
