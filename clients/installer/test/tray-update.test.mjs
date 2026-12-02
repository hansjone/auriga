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
    /if \(notifyUser\) ShowPreparationFailure\(stage, code\);/,
  );
  assert.match(download, /if \(notifyUser\) ConfirmPreparedUpdate\(\);/);
  assert.match(download, /manualDownloadPending = manual \|\| !background;/);
  assert.match(download, /downloadForm = null;/);
  assert.match(download, /downloadingUpdate = false;/);
  assert.match(download, /updateRetryFailures = 0;/);
  assert.match(
    source,
    /if \(busy \|\| updateApplying \|\| restarting \|\| exiting\) return;\s*checkTimer\.Interval = 6 \* 3600 \* 1000;/,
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

test(
  'tray update: compiled C# retry cap, shared download observer and merged manual intent',
  { skip: process.platform !== 'win32', timeout: 60000 },
  (t) => {
    const base = tempBase(t);
    const cs = join(base, 'TrayUpdateHarness.cs');
    const exe = join(base, 'TrayUpdateHarness.exe');
    writeFileSync(
      cs,
      `
using System;
using System.Collections.Generic;
using System.Threading;
class Timer { public int Interval; }
class ThreadPool {
 public static Queue<WaitCallback> Work = new Queue<WaitCallback>();
 public static void QueueUserWorkItem(WaitCallback action) { Work.Enqueue(action); }
 public static void Run() { while (Work.Count > 0) Work.Dequeue()(null); }
}
class Desktop {
 public const string Brand = "Test";
 public static Dictionary<string,object> Result;
 public static int Workers;
 public static bool Flag(Dictionary<string,object> d,string k) { return d != null && d.ContainsKey(k) && d[k] is bool && (bool)d[k]; }
 public static string Str(Dictionary<string,object> d,string k) { return d != null && d.ContainsKey(k) ? d[k] as string : null; }
 public static string Quote(string s) { return s; }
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
 public int Reports, Activations;
 public ProgressForm(string title,string detail,bool cancellable) { Created++; Cancellable=cancellable; }
 public void Show() {}
 public void Report(string s,int n) { Reports++; }
 public void Activate() { Activations++; }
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
 ${method('ConfirmPreparedUpdate')}
 ${method('ShowPreparationFailure')}
 ${method('ScheduleUpdateRetry')}
 ${method('ShowDownloadProgress')}
 ${method('CheckUpdate')}
 static void Assert(bool ok,string message) { if (!ok) throw new Exception(message); }
 public static void Main() {
  var h=new Harness();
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
  MessageBox.Choice=DialogResult.No; h.CheckUpdate(true); ThreadPool.Run();
  Assert(h.Restarts==0 && h.Downloads==0 && MessageBox.Last.Contains("2.0"),"pending update must prompt before restart without another download");
  MessageBox.Choice=DialogResult.Yes; h.CheckUpdate(true); ThreadPool.Run();
  Assert(h.Restarts==1,"accepting prompt did not request restart");
  h.ShowPreparationFailure("extract","EPERM");
  Assert(MessageBox.Last.Contains("EPERM / extract") && !MessageBox.Last.Contains("下载"),"extraction failure was reported as a download failure");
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
