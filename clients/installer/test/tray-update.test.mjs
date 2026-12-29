import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { tempBase } from './helpers.mjs';

const source = readFileSync(
  new URL('../windows/tray/Tray.cs', import.meta.url),
  'utf8',
);

test('tray automatic download completion stays silent and schedules retry', () => {
  const start = source.indexOf('    void DownloadUpdate(bool background,');
  assert.notEqual(start, -1);
  const end = source.indexOf('    void RestartForUpdate()', start);
  const download = source.slice(start, end);
  assert.match(download, /if \(background\) ScheduleUpdateRetry\(\);/);
  assert.match(
    download,
    /if \(notifyUser\) ShowPreparationFailure\(stage, code, error\);/,
  );
  assert.match(
    download,
    /new StringBuilder\(\)[\s\S]*?Desktop\.AppendBoundedError\(stderrBuf, e\.Data, 4096\)/,
    'DownloadUpdate must accumulate bounded stderr via AppendBoundedError',
  );
  assert.match(download, /if \(notifyUser\) ShowPreparedUpdate\(\);/);
  assert.match(
    download,
    /if \(!Desktop.Flag\(value, "progress"\)\) \{ last = value; continue; \}[\s\S]*?if \(phase != "downloading" && phase != "verifying"\) continue;[\s\S]*?downloadForm\.Report/,
    'summary and terminal progress must not render as another check',
  );
  assert.match(download, /manualDownloadPending = manual \|\| !background;/);
  assert.match(download, /downloadForm = null;/);
  assert.match(
    source,
    /phase == "installing" && \(stage == "verify-package" \|\| stage == "verify"\)\)\s*return Desktop\.T\("正在复核待安装文件…"/,
  );
  assert.match(download, /downloadingUpdate = false;/);
  assert.match(download, /updateRetryFailures = 0;/);
  assert.match(
    source,
    /if \(busy \|\| updateApplying \|\| restarting \|\| exiting\) return;\s*checkTimer\.Interval = 6 \* 3600 \* 1000;/,
  );
  assert.match(
    source,
    /if \(readyShown\) return;/,
    'ProgressForm.ShowReady must be idempotent',
  );
  assert.match(
    source,
    /bool hadRunningLauncher = launcher != null && !launcher\.HasExited;[\s\S]*?if \(!hadRunningLauncher\)/,
    'RestartForUpdate must guard against racing freshly spawned launcher',
  );
  assert.match(
    source,
    /NodeSupportsSystemCa\(string nodePath\)[\s\S]*?--use-system-ca/,
    'NodeStart must attach --use-system-ca for Node 24+',
  );
});

test('tray update distinguishes a failed launcher from a stop timeout and keeps the updated version visible', () => {
  assert.match(
    source,
    /onExit\(p\.ExitCode\);[\s\S]*?return p\.ExitCode == 0;/,
  );
  assert.equal(
    source.match(/StopLauncher\(120, 300, 1800, recordExit\)/g)?.length,
    2,
  );
  assert.match(
    source,
    /UpdateFailureReason\(after != before, stopped, dshStopTimedOut, launcherExit,/,
  );
});

// Compile the actual production methods, not JS translations. Infrastructure is
// deliberately stubbed so no real tray, network worker, timer or dialog starts.
function method(name) {
  const start = source.indexOf(`    void ${name}(`);
  assert.notEqual(start, -1, `missing production method ${name}`);
  const next = source.indexOf('\n    void ', start + 1);
  assert.notEqual(next, -1, `missing next method after ${name}`);
  return source.slice(start, next);
}

function staticMethod(name) {
  const start = source.indexOf(`    public static void ${name}(`);
  assert.notEqual(start, -1, `missing production static method ${name}`);
  const end = source.indexOf('\n    }', start + 1);
  assert.notEqual(end, -1, `missing closing brace for ${name}`);
  return source.slice(start, end + 6);
}

test(
  'tray update: compiled C# retry cap, shared download observer and merged manual intent',
  { skip: process.platform !== 'win32', timeout: 60000 },
  (t) => {
    const base = tempBase(t);
    const versionStart = source.indexOf('    bool ReadUpdateVersion(');
    assert.notEqual(versionStart, -1);
    const reasonStart = source.indexOf(
      '    static string UpdateFailureReason(',
    );
    assert.notEqual(reasonStart, -1);
    const reasonEnd = source.indexOf('\n    }', reasonStart);
    assert.notEqual(reasonEnd, -1);
    const cs = join(base, 'TrayUpdateHarness.cs');
    const exe = join(base, 'TrayUpdateHarness.exe');
    writeFileSync(
      cs,
      `
using System;
using System.Collections.Generic;
using System.Text;
using System.Threading;
class Timer { public int Interval; }
class ThreadPool {
 public static Queue<WaitCallback> Work = new Queue<WaitCallback>();
 public static void QueueUserWorkItem(WaitCallback action) { Work.Enqueue(action); }
 public static void Run() { while (Work.Count > 0) Work.Dequeue()(null); }
}
class Desktop {
 public const string Brand = "Test";
 public static string T(string zh, string en) { return zh; }
 public static Dictionary<string,object> Result;
 public static int Workers;
 public static string Version;
 public static string Current(string root) { if (Version == null) throw new System.IO.IOException("locked"); return Version; }
 public static bool Flag(Dictionary<string,object> d,string k) { return d != null && d.ContainsKey(k) && d[k] is bool && (bool)d[k]; }
 public static string Str(Dictionary<string,object> d,string k) { return d != null && d.ContainsKey(k) ? d[k] as string : null; }
 public static string Quote(string s) { return s; }
 ${staticMethod('AppendBoundedError')}
 public static Dictionary<string,object> RunJson(string r,string a,out string e, Action start) { Workers++; start(); e = "stub failure"; return Result; }
}
enum MessageBoxButtons { OK, YesNo }
enum MessageBoxIcon { Warning, Information, Question }
enum DialogResult { No, Yes }
enum ToolTipIcon { Warning, Info }
class MessageBox {
 public static int Calls;
 public static DialogResult Choice;
 public static string Last;
 public static DialogResult Show(string a,string b,MessageBoxButtons c,MessageBoxIcon d) { Calls++; Last=a; return Choice; }
}
class Icon { public void ShowBalloonTip(int a,string b,string c,ToolTipIcon d) {} }
class ProgressForm {
 public static int Created;
 public bool IsDisposed, Cancellable, ControlBox;
 public int Reports, Activations, ReadyCalls;
 public string ReadyVersion;
 public Action Restart;
 public ProgressForm(string title,string detail,bool cancellable,bool roomForActions=false) { Created++; Cancellable=cancellable; }
 public void Show() {}
 public void Report(string s,int n) { Reports++; }
 public void Activate() { Activations++; }
 public void Close() { IsDisposed=true; }
 public void Dispose() { IsDisposed=true; }
 public void ShowReady(string version, Action restart) { ReadyCalls++; ReadyVersion=version; Restart=restart; }
}
class Harness {
 bool exiting,restarting,updateApplying,downloadingUpdate,checkingUpdate,manualCheckPending,manualDownloadPending,busy;
 bool updateEnabled=true, restartRequired, AutoDownload=true;
 int updateRetryFailures, downloadPercent=-1, Downloads;
 bool LastBackground;
 string root="stub",availableVersion="2.0",pendingVersion,lastBalloonKind,downloadDetail="latest progress";
 Timer checkTimer=new Timer();
 ProgressForm downloadForm;
 Icon icon=new Icon();
 Dictionary<string,object> info=new Dictionary<string,object>{{"updatesConfigured",true},{"version","1.0"}};
 void UpdateMenu() {}
 void StartUpdateWorker() {}
 void Post(Action a) { a(); }
 void Log(string s) {}
 int Restarts;
 void RestartForUpdate() { Restarts++; }
 void DownloadUpdate(bool background, bool manual=false) { Downloads++; LastBackground=background; manualDownloadPending=manual || !background; downloadingUpdate=true; busy=true; }
 void CloseUpdateProgress() {}
 ${source.slice(versionStart, reasonEnd + 6)}
 ${method('CloseDownloadProgress')}
 ${method('ShowPreparedUpdate')}
 ${method('ShowPreparationFailure')}
 ${method('ScheduleUpdateRetry')}
 ${method('ShowDownloadProgress')}
 ${method('CheckUpdate')}
 static void Assert(bool ok,string message) { if (!ok) throw new Exception(message); }
 public static void Main() {
  string failed=UpdateFailureReason(false,false,false,1,"apply","timeout","logs");
  Assert(failed.Contains("异常退出") && failed.Contains("代码 1") && !failed.Contains("超时") && failed.Contains("logs"),"launcher exit must not report timeout");
  Assert(UpdateFailureReason(false,false,true,1,"apply","timeout","logs").Contains("DSH 停止超时"),"stop timeout must take priority");
  Assert(UpdateFailureReason(true,false,false,1,"apply","timeout","logs").Contains("版本已切换"),"do not report a committed update as a rollback");
  Assert(UpdateFailureReason(false,true,false,0,"verify","broken","logs").Contains("broken / verify"),"installation error should retain stage and code");
  var h=new Harness();
  string version;
  h.busy=h.restarting=true;
  Assert(!h.ReadUpdateVersion(out version) && !h.busy && !h.restarting && MessageBox.Last.Contains("无法确认"),"read failure must release busy state without claiming a rollback");
  Desktop.Version="";
  Assert(!h.ReadUpdateVersion(out version),"empty version is not a committed switch");
  Desktop.Version="1.0";
  Assert(h.ReadUpdateVersion(out version) && version=="1.0","available version");
  MessageBox.Calls=0;
  int[] minutes={1,2,4,8,16,30,30,30,30};
  foreach(int minute in minutes) { h.ScheduleUpdateRetry(); Assert(h.checkTimer.Interval==minute*60000,"retry schedule/cap"); }
  h.downloadingUpdate=true; h.busy=true;
  h.CheckUpdate(true); var first=h.downloadForm; h.CheckUpdate(true); h.CheckUpdate(false);
  Assert(Desktop.Workers==0 && ThreadPool.Work.Count==0 && h.Downloads==0,"download click started duplicate worker");
  Assert(first==h.downloadForm && ProgressForm.Created==1 && first.Reports==2,"observer not reused");
  Assert(!first.Cancellable && first.ControlBox,"automatic observer must close without cancelling");
  Assert(h.manualDownloadPending,"manual click did not request the result of the existing worker");
  first.IsDisposed=true; h.CheckUpdate(true);
  Assert(h.downloadForm!=first && ProgressForm.Created==2,"disposed observer not recreated");
  h=new Harness(); Desktop.Result=new Dictionary<string,object>{{"available","2.0"}};
  h.CheckUpdate(false); h.CheckUpdate(true); h.CheckUpdate(false); h.CheckUpdate(true);
  Assert(ThreadPool.Work.Count==1 && h.manualCheckPending,"manual intent not merged");
  ThreadPool.Run();
  Assert(Desktop.Workers==1 && h.Downloads==1 && h.LastBackground,"manual check changed automatic download policy");
  Assert(h.downloadForm!=null && !h.downloadForm.Cancellable,"merged manual intent did not attach observer");
  Assert(h.manualDownloadPending,"merged manual check did not request a completion dialog");
  Assert(!h.checkingUpdate && !h.manualCheckPending,"merged check state not cleared");
  h=new Harness(); h.AutoDownload=false; Desktop.Result=new Dictionary<string,object>{{"available","2.0"}};
  h.CheckUpdate(true); ThreadPool.Run();
  Assert(h.Downloads==1 && !h.LastBackground,"opt-out manual download policy changed");
  h=new Harness(); h.AutoDownload=false; Desktop.Result=new Dictionary<string,object>{{"available","2.0"},{"required",true}};
  h.CheckUpdate(true); ThreadPool.Run();
  Assert(h.Downloads==1 && h.LastBackground,"required update policy changed");
  h=new Harness(); Desktop.Result=null; int dialogs=MessageBox.Calls;
  h.CheckUpdate(false); ThreadPool.Run();
  Assert(h.checkTimer.Interval==60000 && MessageBox.Calls==dialogs,"background check failure not silent/retried");
  Desktop.Result=new Dictionary<string,object>(); h.CheckUpdate(false); ThreadPool.Run();
  Assert(h.updateRetryFailures==0 && h.checkTimer.Interval==6*3600000,"successful empty check did not reset retry cadence");
  h=new Harness(); Desktop.Result=new Dictionary<string,object>{{"restartRequired",true},{"pendingVersion","2.0"}};
  h.CheckUpdate(true); ThreadPool.Run();
  var prepared=h.downloadForm;
  Assert(h.Restarts==0 && h.Downloads==0 && prepared.ReadyVersion=="2.0" && MessageBox.Calls==dialogs,"pending update must offer restart without another download or message box");
  int workers=Desktop.Workers;
  h.CheckUpdate(true);
  Assert(h.downloadForm==prepared && ThreadPool.Work.Count==0 && Desktop.Workers==workers && prepared.ReadyCalls==1,"repeated check should focus the existing ready window");
  prepared.Restart();
  Assert(h.Restarts==1,"accepting prompt did not request restart");
  h=new Harness(); h.ShowDownloadProgress(); var progress=h.downloadForm;
  int forms=ProgressForm.Created; h.pendingVersion="2.0"; h.ShowPreparedUpdate();
  Assert(h.downloadForm==progress && ProgressForm.Created==forms && progress.ReadyVersion=="2.0","completion must switch the existing window in place");
  progress.Close();
  Assert(h.Restarts==0,"deferring restart must not restart the app");
  h.ShowPreparationFailure("extract","EPERM","tar failed: access denied");
  Assert(MessageBox.Last.Contains("EPERM / extract") && !MessageBox.Last.Contains("下载"),"extraction failure was reported as a download failure");
  Assert(MessageBox.Last.Contains("tar failed: access denied") && MessageBox.Last.Contains("日志目录"),"failure dialog must include error detail and log directory");
  // Regression: 4094/4095/4096-char stderr boundary must never throw ArgumentOutOfRangeException on CRLF.
  var b4095 = new StringBuilder(new string('a', 4095));
  Desktop.AppendBoundedError(b4095, "next line", 4096);
  Assert(b4095.Length == 4095, "4095-char buffer must not overflow on newline");
  var b4094 = new StringBuilder(new string('a', 4094));
  Desktop.AppendBoundedError(b4094, "next line", 4096);
  Assert(b4094.Length <= 4096, "4094-char buffer must stay within maxChars");
  var b4093 = new StringBuilder(new string('a', 4093));
  Desktop.AppendBoundedError(b4093, "abcdef", 4096);
  Assert(b4093.Length == 4096 && b4093.ToString().EndsWith("a"), "4093-char buffer should truncate remaining text cleanly");
  var b4096 = new StringBuilder(new string('a', 4096));
  Desktop.AppendBoundedError(b4096, "overflow", 4096);
  Assert(b4096.Length == 4096, "4096-char buffer must ignore extra lines");
  Console.WriteLine("PASS: retry cap; download reuse; manual intent; background policy; silent retry");
 }
}
`,
    );
    const csc = join(
      process.env.WINDIR || 'C:\\Windows',
      'Microsoft.NET',
      'Framework64',
      'v4.0.30319',
      'csc.exe',
    );
    assert.ok(existsSync(csc), 'Windows C# compiler is required');
    const compile = spawnSync(csc, ['/nologo', `/out:${exe}`, cs], {
      encoding: 'utf8',
      timeout: 30000,
    });
    assert.equal(
      compile.status,
      0,
      `${compile.stdout}\n${compile.stderr}\n${compile.error || ''}`,
    );
    const run = spawnSync(exe, [], { encoding: 'utf8', timeout: 15000 });
    assert.equal(
      run.status,
      0,
      `${run.stdout}\n${run.stderr}\n${run.error || ''}`,
    );
    assert.match(run.stdout, /PASS: retry cap/);
  },
);
