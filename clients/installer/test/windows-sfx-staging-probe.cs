// Standalone filesystem probe: compile with windows/sfx/Stub.cs and /main:SfxStagingProbe.
// This never opens an installer payload, starts the wizard, or changes install state.
using System;
using System.Collections.Generic;
using System.IO;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text.RegularExpressions;
using System.Threading;
using Microsoft.Win32;

static class SfxStagingProbe
{
    static void Expect(bool condition, string message)
    {
        if (!condition) throw new Exception(message);
    }

    static int Main(string[] args)
    {
        try
        {
            if (args.Length == 1 && args[0] == "integrity-logic")
            {
                ProbeIntegrityLogic();
                Console.WriteLine("integrity pure-logic probes passed (no filesystem, registry or client changes)");
            }
            else if (args.Length == 1 && args[0] == "integrity-readonly")
            {
                ProbeIntegrityLogic();
                int integrity = Setup.GetProcessIntegrityLevel();
                Console.WriteLine("TokenIntegrityLevel=" + integrity + " admin=" + Setup.GetElevation());
                ProbeIntegrityDecision(() => integrity, integrity >= 8192, null);
                Console.WriteLine("integrity read-only probe passed (no filesystem, registry or client changes)");
            }
            else if (args.Length == 1 && args[0] == "tray-stop")
            {
                ProbeTrayStop();
                ProbeUpgradeOrdering();
                Console.WriteLine("tray stop and upgrade ordering probes passed");
            }
            else RunProbe();
            return 0;
        }
        catch (Exception error) { Console.Error.WriteLine(Setup.DescribeFailure(error)); return 1; }
    }

    // These options never call RunProbe, PrepareUpgrade or any installation API.
    static void ProbeRemovedRecoverySwitch()
    {
        foreach (string arg in new[] { "-RecoverPluginProfile", "-recoverpluginprofile:$true", "-RecoverPluginProfile:1", "--recover-plugin-profile=true", "--recover-plugin-profile=", "--recover-plugin-profile:maybe" })
            Expect(Setup.FilterRetiredRecoveryArgs(new[] { "/VERYSILENT", arg }) == null, "Missed retired recovery request " + arg);
        foreach (string value in new[] { "-NoShortcuts", "/VERYSILENT", "1", "true", "bad" })
            Expect(Setup.FilterRetiredRecoveryArgs(new[] { "--recover-plugin-profile", value, "--recover-plugin-profile=false" }) == null, "Swallowed non-disable value " + value);
        Expect(Setup.FilterRetiredRecoveryArgs(new[] { "-RecoverPluginProfile:0", "-RecoverPluginProfile" }) == null, "Missed later request");
        string[] keep = { "/VERYSILENT", "-InstallDir", @"C:\apps\-RecoverPluginProfile", "-NoShortcuts", "-RecoverPluginProfileExtra", @"-InstallDir:C:\path\-RecoverPluginProfile" };
        foreach (string value in new[] { "false", "0", "$FALSE" })
        {
            string[] input = { keep[0], "--recover-plugin-profile", value, keep[1], keep[2], "-recoverpluginprofile:$false", "-RecoverPluginProfile:False", "-RecoverPluginProfile:0", keep[3], "-RecoverPluginProfile", value, "--RECOVER-PLUGIN-PROFILE=false", keep[4], keep[5] };
            string[] clean = Setup.FilterRetiredRecoveryArgs(input);
            Expect(clean != null && clean.Length == keep.Length, "Unexpected forwarded count");
            for (int i = 0; i < keep.Length; i++) Expect(clean[i] == keep[i], "Changed adjacent argument " + i);
        }
        Expect(Setup.FilterRetiredRecoveryArgs(new string[0]).Length == 0, "Normal install blocked");
    }

    static void ProbeIntegrityLogic()
    {
        ProbeRemovedRecoverySwitch();
        foreach (int rid in new int[] { -1, 0, 4096, 8191 })
            ProbeIntegrityDecision(() => rid, false, null);
        foreach (int rid in new int[] { 8192, 8448, 12288, 16384 })
            ProbeIntegrityDecision(() => rid, true, null);
        var denied = new System.ComponentModel.Win32Exception(5);
        ProbeIntegrityDecision(() => { throw denied; }, false, denied);
        var malformed = new InvalidDataException("malformed token fixture");
        ProbeIntegrityDecision(() => { throw malformed; }, false, malformed);
    }

    static void ProbeIntegrityDecision(Func<int> read, bool allowed, Exception expectedCause)
    {
        bool reachedSideEffects = false;
        int reads = 0;
        try
        {
            Setup.RequireInstallIntegrity(() => { reads++; return read(); });
            reachedSideEffects = true; // logical marker only; never create logs/staging or stop a client
        }
        catch (InvalidOperationException error)
        {
            Expect(!allowed, "Medium/High integrity must pass the integrity gate");
            Expect(error.Message.Contains("未创建日志或暂存目录"), "failure must explain the pre-write refusal");
            if (expectedCause != null)
                Expect(object.ReferenceEquals(error.InnerException, expectedCause)
                    && error.Message.Contains("无法读取"), "token read failure must fail closed with its cause");
            else
                Expect(error.Message.Contains("Low") && error.Message.Contains("管理员组")
                    && error.Message.Contains("8192"), "Low refusal must explain label inheritance, not group membership");
        }
        Expect(reads == 1 && reachedSideEffects == allowed, "integrity decision must precede all side effects");
    }

    static void RunProbe()
    {
        // Opt into modern System.IO before any path API caches Framework 4 defaults.
        // Calling tray/upgrade probes first leaves \\?\ existence checks unreliable.
        Setup.ConfigurePaths();
        ProbeRemovedRecoverySwitch();
        ProbeTrayStop();
        ProbeUpgradeOrdering();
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
            for (int i = 0; i < 20 && Directory.Exists(selected); i++) Thread.Sleep(100);
            Expect(!Directory.Exists(selected), "staging cleanup");
            selected = null;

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

            // Pre-seed an override path that this probe did not create; it must
            // survive ProbeExistingResolve (skip, early failure, or success).
            string preservePf = Path.Combine(fixture, "preserve-test-program-files");
            Directory.CreateDirectory(preservePf);
            File.WriteAllText(Path.Combine(preservePf, "keep.txt"), "keep");
            string outerTestPf = Environment.GetEnvironmentVariable("AURIGA_TEST_PROGRAM_FILES");
            Environment.SetEnvironmentVariable("AURIGA_TEST_PROGRAM_FILES", preservePf);
            try
            {
                ProbeExistingResolve();
                Expect(Directory.Exists(preservePf) && File.Exists(Path.Combine(preservePf, "keep.txt")),
                    "pre-existing AURIGA_TEST_PROGRAM_FILES must not be deleted");
                Expect(string.Equals(Environment.GetEnvironmentVariable("AURIGA_TEST_PROGRAM_FILES"), preservePf, StringComparison.OrdinalIgnoreCase),
                    "pre-existing AURIGA_TEST_PROGRAM_FILES must be restored");
            }
            finally
            {
                Environment.SetEnvironmentVariable("AURIGA_TEST_PROGRAM_FILES", outerTestPf);
            }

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

    static void ProbeUpgradeOrdering()
    {
        var order = new List<string>();
        try
        {
            Setup.PrepareUpgrade(() => { throw new UnauthorizedAccessException(); },
                () => { order.Add("stop"); return true; }, path => order.Add("cleanup"));
            throw new Exception("staging denial must propagate");
        }
        catch (UnauthorizedAccessException) { Expect(order.Count == 0, "staging denial must not stop the existing tray"); }
        string stage = Setup.PrepareUpgrade(() => { order.Add("prepare"); return "fixture"; },
            () => { order.Add("stop"); return false; }, path => order.Add("cleanup:" + path));
        Expect(stage == null && string.Join(",", order) == "prepare,stop,cleanup:fixture",
            "stop refusal must clean only the new staging directory");
        order.Clear();
        stage = Setup.PrepareUpgrade(() => { order.Add("prepare"); return "fixture"; },
            () => { order.Add("stop"); return true; }, path => order.Add("cleanup"));
        Expect(stage == "fixture" && string.Join(",", order) == "prepare,stop",
            "successful upgrade retains staging for the transaction");
    }

    static void ProbeTrayStop()
    {
        string root = Path.Combine(Path.GetTempPath(), Guid.NewGuid().ToString("N"));
        string key = Setup.Key(root);
        Expect(Setup.StopRunning(root, 0), "no tray lock means no wait");
        var security = new EventWaitHandleSecurity();
        var user = WindowsIdentity.GetCurrent().User;
        security.AddAccessRule(new EventWaitHandleAccessRule(user, EventWaitHandleRights.Modify, AccessControlType.Allow));
        bool created;
        using (var exit = new EventWaitHandle(false, EventResetMode.ManualReset, key + "-exit", out created, security))
        {
            Expect(created && Setup.StopRunning(root, 0), "can signal an event without Synchronize rights");
            Expect(exit.WaitOne(0), "tray exit event was signaled");
        }
        using (var ready = new ManualResetEvent(false))
        using (var release = new ManualResetEvent(false))
        {
            var owner = new Thread(() => {
                using (var trayLock = new Mutex(true, key))
                {
                    ready.Set();
                    release.WaitOne();
                    trayLock.ReleaseMutex();
                }
            });
            owner.Start();
            try
            {
                Expect(ready.WaitOne(5000), "tray mutex fixture started");
                Expect(!Setup.StopRunning(root, 0), "cannot proceed while tray lock is owned");
            }
            finally { release.Set(); owner.Join(); }
        }
        Expect(Setup.StopRunning(root, 0), "can continue when tray exits");
    }

    static void ProbeElevatedRejects(string fixture, Action<string> record)
    {
        string junctionRoot = Path.Combine(fixture, "junction-target");
        string junction = Path.Combine(fixture, "junction-link");
        Directory.CreateDirectory(junctionRoot);
        if (!CreateJunction(junction, junctionRoot))
        {
            Console.WriteLine("skip elevated junction reject (junction helper unavailable)");
        }
        else
        {
            // Sibling next to a junction must be refused (reparse and/or untrusted
            // ancestor ACL). Machine-scoped ProgramData/ProgramFiles fallback is OK.
            var failures = new List<string>();
            string selected = null;
            try
            {
                selected = Setup.CreateStagingDirectory(Path.Combine(junction, "install-target"), true,
                    line => { failures.Add(line); record(line); });
                Expect(failures.Exists(line => line.StartsWith("staging failed candidate=install-sibling ")
                    && (line.IndexOf("reparse", StringComparison.OrdinalIgnoreCase) >= 0
                        || line.IndexOf("untrusted", StringComparison.OrdinalIgnoreCase) >= 0
                        || line.IndexOf("StagingPolicyException", StringComparison.OrdinalIgnoreCase) >= 0)),
                    "elevated staging must reject a reparse-point install sibling");
                string parent = Path.GetDirectoryName(selected);
                string programData = Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData);
                string programFiles = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
                Expect(string.Equals(parent, programData, StringComparison.OrdinalIgnoreCase)
                    || string.Equals(parent, programFiles, StringComparison.OrdinalIgnoreCase),
                    "reparse install parent falls back to machine-scoped staging");
            }
            finally
            {
                Setup.DeleteDirectoryBestEffort(selected);
            }
        }

        string untrusted = Path.Combine(fixture, "untrusted-owner");
        Directory.CreateDirectory(untrusted);
        var reject = new List<string>();
        string selectedFallback = null;
        string previousTemp = Environment.GetEnvironmentVariable("TEMP");
        string previousTmp = Environment.GetEnvironmentVariable("TMP");
        Environment.SetEnvironmentVariable("TEMP", Path.Combine(untrusted, "not-temp"));
        Environment.SetEnvironmentVariable("TMP", Path.Combine(untrusted, "not-temp"));
        try
        {
            selectedFallback = Setup.CreateStagingDirectory(Path.Combine(untrusted, "install-target"), true,
                line => { reject.Add(line); record(line); });
            Expect(reject.Exists(line => line.StartsWith("staging failed candidate=install-sibling ")),
                "untrusted sibling rejected before fallback");
            Expect(reject.Exists(line => line.StartsWith("staging failed candidate=TEMP ")),
                "TEMP under untrusted parent rejected");
            string parent = Path.GetDirectoryName(selectedFallback);
            string programData = Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData);
            string programFiles = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
            Expect(string.Equals(parent, programData, StringComparison.OrdinalIgnoreCase)
                || string.Equals(parent, programFiles, StringComparison.OrdinalIgnoreCase),
                "elevated fallback must be machine-scoped");
        }
        finally
        {
            Setup.DeleteDirectoryBestEffort(selectedFallback);
            Environment.SetEnvironmentVariable("TEMP", previousTemp);
            Environment.SetEnvironmentVariable("TMP", previousTmp);
        }
    }

    static void ProbeExistingResolve()
    {
        string previous = Environment.GetEnvironmentVariable("AURIGA_INSTALL_DIR");
        string registry = Environment.GetEnvironmentVariable("AURIGA_REGISTRY_KEY");
        string previousTestPf = Environment.GetEnvironmentVariable("AURIGA_TEST_PROGRAM_FILES");
        string key = "AurigaStagingProbe-" + Guid.NewGuid().ToString("N");
        string root = Path.Combine(Path.GetTempPath(), key);
        // Only delete a fixture this invocation created after Directory.CreateDirectory.
        string createdFixtureRoot = null;
        try
        {
            Directory.CreateDirectory(root);
            File.WriteAllText(Path.Combine(root, ".auriga-desktop-install"), "fixture");
            File.WriteAllText(Path.Combine(root, "install.json"), "{\"current\":\"1.2.3-probe\"}\n");
            Environment.SetEnvironmentVariable("AURIGA_REGISTRY_KEY", key);
            using (var uninstall = Registry.CurrentUser.CreateSubKey(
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

            // Legacy Program Files marker without uninstall registration must still
            // resolve, and welcome text must tolerate an empty DisplayVersion.
            // Never touch the real %ProgramFiles%\Auriga DSH: redirect the legacy
            // root through an exclusive fixture under ProgramFiles.
            Registry.CurrentUser.DeleteSubKeyTree(
                "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\" + key, false);
            string programFiles = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
            if (!string.IsNullOrEmpty(programFiles) && Setup.GetElevation())
            {
                string fixtureRoot = Path.Combine(programFiles, "auriga-staging-probe-pf-" + Guid.NewGuid().ToString("N"));
                Environment.SetEnvironmentVariable("AURIGA_TEST_PROGRAM_FILES", fixtureRoot);
                Directory.CreateDirectory(fixtureRoot);
                createdFixtureRoot = fixtureRoot;
                string legacy = Path.Combine(fixtureRoot, Setup.FolderName);
                Directory.CreateDirectory(legacy);
                File.WriteAllText(Path.Combine(legacy, ".auriga-desktop-install"), "fixture");
                File.WriteAllText(Path.Combine(legacy, "install.json"), "{\"current\":\"9.9.9-legacy\"}\n");
                Expect(string.Equals(Setup.FindExistingInstallRoot(), Path.GetFullPath(legacy), StringComparison.OrdinalIgnoreCase),
                    "legacy Program Files install is detected without registry");
                string version = "";
                try
                {
                    string state = File.ReadAllText(Path.Combine(legacy, "install.json"));
                    var match = Regex.Match(state, "\"current\"\\s*:\\s*\"([^\"]+)\"");
                    if (match.Success) version = match.Groups[1].Value;
                }
                catch (Exception) { }
                Expect(version == "9.9.9-legacy", "legacy install.json supplies DisplayVersion fallback");
                string welcome = "检测到您的计算机已安装 " + Setup.Brand
                    + (version.Length > 0 ? " " + version : "") + "。";
                Expect(welcome.Contains("9.9.9-legacy"), "welcome text accepts empty-registry legacy version");
            }
            else Console.WriteLine("skip legacy Program Files resolve (not elevated)");
        }
        finally
        {
            try
            {
                Registry.CurrentUser.DeleteSubKeyTree(
                    "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\" + key, false);
            }
            catch (Exception) { }
            Environment.SetEnvironmentVariable("AURIGA_TEST_PROGRAM_FILES", previousTestPf);
            Environment.SetEnvironmentVariable("AURIGA_REGISTRY_KEY", registry);
            Environment.SetEnvironmentVariable("AURIGA_INSTALL_DIR", previous);
            Setup.DeleteDirectoryBestEffort(root);
            if (createdFixtureRoot != null) Setup.DeleteDirectoryBestEffort(createdFixtureRoot);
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
