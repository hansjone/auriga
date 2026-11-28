// Standalone filesystem probe: compile with windows/sfx/Stub.cs and /main:SfxStagingProbe.
// This never opens an installer payload, starts the wizard, or changes install state.
using System;
using System.Collections.Generic;
using System.IO;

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
            string expectedParent = Environment.GetFolderPath(elevated ? Environment.SpecialFolder.ProgramFiles : Environment.SpecialFolder.LocalApplicationData);
            string missingParent = Path.Combine(elevated ? expectedParent : fixture, "auriga-missing-staging-probe-" + Guid.NewGuid().ToString("N"));
            using (var writer = Setup.OpenSetupLog(elevated, record, out logPath))
            {
                Expect(writer != null && File.Exists(logPath), "stable log already exists before staging");
                selected = Setup.CreateStagingDirectory(Path.Combine(missingParent, "install-target"), elevated,
                    line => { record(line); writer.WriteLine(line); });
            }
            Expect(string.Equals(Path.GetDirectoryName(selected), expectedParent, StringComparison.OrdinalIgnoreCase), "fallback parent/privilege gate");
            Expect(!Directory.Exists(missingParent), "staging must not create a missing install parent");
            Expect(lines.Exists(line => line.StartsWith("staging failed candidate=install-sibling ") && line.Contains("HRESULT=0x") && (line.Contains("Win32=2:") || line.Contains("Win32=3:"))), "missing-parent native code");
            Expect(lines.Exists(line => line.StartsWith("staging failed candidate=TEMP ") && line.Contains(badTemp) && line.Contains("HRESULT=0x")), "TEMP diagnostics");
            Expect(File.ReadAllText(logPath).Contains("staging selected="), "the early log records staging outcomes");

            var child = new List<string>();
            int result = Setup.Run(Setup.PowerShell, "-NoProfile -Command \"$env:TEMP; $env:TMP; [IO.Path]::GetTempPath()\"", child.Add, selected);
            string scratch = Path.Combine(selected, "scratch");
            Expect(result == 0 && child.Count == 3 && child.TrueForAll(s => s.TrimEnd('\\') == scratch), "child TEMP/TMP and GetTempPath use staging scratch");
            Expect(Environment.GetEnvironmentVariable("TEMP") == badTemp && Environment.GetEnvironmentVariable("TMP") == badTemp, "parent TEMP/TMP not changed");
            Console.WriteLine("staging probe passed (elevated=" + elevated + ")");
        }
        finally
        {
            Setup.DeleteDirectoryBestEffort(selected);
            if (logPath != null) File.Delete(logPath);
            Environment.SetEnvironmentVariable("TEMP", originalTemp);
            Environment.SetEnvironmentVariable("TMP", originalTmp);
            Setup.DeleteDirectoryBestEffort(fixture);
        }
    }
}