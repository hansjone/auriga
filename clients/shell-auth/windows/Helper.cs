using System;
using System.IO;
using System.IO.Pipes;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Security.Cryptography;
using System.Diagnostics;
using System.Collections.Generic;
using System.Threading;
using System.Runtime.InteropServices;
using System.Text;
using System.Web.Script.Serialization;
using Microsoft.Win32.SafeHandles;

// No network listener. Secrets are read from inherited standard-input pipes.
public static class Helper {
  static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = 4194304, RecursionLimit = 64 };
  static readonly object OutputLock = new object(), StateLock = new object();
  static readonly string Sid = WindowsIdentity.GetCurrent().User.Value;
  static readonly Dictionary<string, StreamWriter> Pending = new Dictionary<string, StreamWriter>();
  static readonly Dictionary<int, string> Children = new Dictionary<int, string>();
  static readonly TextReader Input = new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false, true));
  static readonly TextWriter Output = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false)) { AutoFlush = true };
  static string Capability;
  static bool Closing;
  [StructLayout(LayoutKind.Sequential)] struct SA { public int length; public IntPtr descriptor; public int inherit; }
  [DllImport("advapi32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern bool ConvertStringSecurityDescriptorToSecurityDescriptor(string s, uint revision, out IntPtr descriptor, out uint size);
  [DllImport("kernel32.dll")] static extern IntPtr LocalFree(IntPtr value);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern SafePipeHandle CreateNamedPipe(string name, uint open, uint mode, uint max, uint outSize, uint inSize, uint timeout, ref SA security);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool ConnectNamedPipe(SafePipeHandle pipe, IntPtr overlapped);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool GetNamedPipeClientProcessId(SafePipeHandle pipe, out uint pid);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool GetNamedPipeServerProcessId(SafePipeHandle pipe, out uint pid);
  [DllImport("kernel32.dll", SetLastError=true)] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
  [DllImport("advapi32.dll", SetLastError=true)] static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
  [StructLayout(LayoutKind.Sequential)] struct PBI { public IntPtr r1, peb, r2a, r2b, pid, parent; }
  [DllImport("ntdll.dll")] static extern int NtQueryInformationProcess(IntPtr process, int kind, ref PBI data, int size, out int returned);
  static string Line(TextReader reader, int max) {
    var b = new StringBuilder(); int c;
    while ((c = reader.Read()) != -1) { if (c == '\n') return b.ToString().TrimEnd('\r'); if (b.Length >= max) throw new IOException("limit"); b.Append((char)c); }
    return b.Length == 0 ? null : b.ToString();
  }
  static Dictionary<string, object> Decode(string line) { return Json.Deserialize<Dictionary<string, object>>(line); }
  static void Emit(object value) { lock(OutputLock) { Output.WriteLine(Json.Serialize(value)); Output.Flush(); } }
  static bool Controlled(int pid) {
    DateTime descendant = DateTime.MaxValue;
    for (int n = 0; n < 32 && pid > 0; n++) {
      using (var p = Process.GetProcessById(pid)) {
        DateTime started = p.StartTime.ToUniversalTime();
        if (started > descendant) return false;
        lock(StateLock) { string stamp; if (Children.TryGetValue(pid, out stamp)) return stamp == started.Ticks.ToString(); }
        descendant = started;
        PBI info = new PBI(); int length;
        if (NtQueryInformationProcess(p.Handle, 0, ref info, Marshal.SizeOf(info), out length) != 0) return false;
        pid = info.parent.ToInt32();
      }
    }
    return false;
  }
  static NamedPipeServerStream Pipe(string name, bool first) {
    IntPtr descriptor; uint size;
    if (!ConvertStringSecurityDescriptorToSecurityDescriptor("D:P(A;;GA;;;" + Sid + ")(A;;GA;;;SY)", 1, out descriptor, out size)) throw new IOException("security");
    try {
      var sa = new SA { length = Marshal.SizeOf(typeof(SA)), descriptor = descriptor, inherit = 0 };
      // Reject remote clients; reserve the first instance against name squatting.
      // Eight served connections plus a reserved listener fit in this limit.
      var handle = CreateNamedPipe(@"\\.\pipe\" + name, 3 | 0x40000000U | (first ? 0x80000U : 0U), 8, 255, 65536, 65536, 0, ref sa);
      if (handle.IsInvalid) throw new IOException("pipe");
      var stream = new NamedPipeServerStream(PipeDirection.InOut, true, false, handle);
      return stream;
    } finally { LocalFree(descriptor); }
  }
  static void Serve(NamedPipeServerStream pipe) {
    StreamWriter connectionWriter = null;
    string connectionId = null;
    Timer peerLease = null;
    try {
       string peer = null;
      pipe.RunAsClient(() => { peer = WindowsIdentity.GetCurrent().User.Value; });
      uint pid;
      if (peer != Sid || !GetNamedPipeClientProcessId(pipe.SafePipeHandle, out pid) || !Controlled((int)pid)) return;
       using (var reader = new StreamReader(pipe, new UTF8Encoding(false, true), false, 4096, true))
      using (var writer = new StreamWriter(pipe, new UTF8Encoding(false), 4096, true) { AutoFlush = true }) {
        connectionWriter = writer;
         var hello = Decode(Line(reader, 1024));
        if (!hello.ContainsKey("capability") || !Object.Equals(hello["capability"], Capability)) return;
        connectionId = Guid.NewGuid().ToString();
        using(var process = Process.GetProcessById((int)pid)) Emit(new { opened = connectionId, peerPid = pid, sid = peer, processStart = process.StartTime.ToUniversalTime().Ticks.ToString(), role = "plugin-backend" });
        peerLease = new Timer(_ => { try { if (Controlled((int)pid)) return; } catch {} try { pipe.Dispose(); } catch {} }, null, 500, 500);
        writer.WriteLine("{\"ready\":true}");
        for (string line; !Closing && (line = Line(reader, 2097152)) != null;) {
          if (!Controlled((int)pid)) return;
          var id = Guid.NewGuid().ToString();
          lock(StateLock) { if (Pending.Count >= 128) return; Pending[id] = writer; }
          Emit(new { id = id, connectionId = connectionId, payload = Decode(line) });
        }
      }
    } catch { /* Never echo raw input, exceptions or credentials. */ }
    finally {
      if(peerLease != null) peerLease.Dispose();
      var remove = new List<string>();
      lock(StateLock) { foreach(var item in Pending) if (Object.ReferenceEquals(item.Value, connectionWriter)) remove.Add(item.Key); foreach(var id in remove) Pending.Remove(id); }
      foreach(var id in remove) Emit(new { closed = id });
      if(connectionId != null) Emit(new { disconnected = connectionId });
      pipe.Dispose();
    }
  }
  static void Server(string name) {
    var setup = Decode(Line(Input, 4096)); Capability = (string)setup["capability"];
    if (Capability.Length != 43) throw new IOException("capability");
    // Reserve the first instance before stdin EOF can stop the process.
    var listener = Pipe(name, true);
    Emit(new { listening = name, sid = Sid });
    var input = new Thread(() => {
      try {
        for (string line; (line = Line(Input, 4194304)) != null;) {
          var message = Decode(line);
          if (message.ContainsKey("register")) {
            int pid = Convert.ToInt32(message["register"]);
            using (var p = Process.GetProcessById(pid)) { lock(StateLock) Children[pid] = p.StartTime.ToUniversalTime().Ticks.ToString(); }
            Emit(new { registered = pid });
          } else {
            StreamWriter writer; string id = (string)message["id"];
            lock(StateLock) { if (!Pending.TryGetValue(id, out writer)) continue; if (!message.ContainsKey("keep") || !(bool)message["keep"]) Pending.Remove(id); }
            try { lock(writer) { writer.WriteLine(Json.Serialize(message["payload"])); } } catch { lock(StateLock) Pending.Remove(id); Emit(new { closed = id }); }
          }
        }
      } catch {} finally { Closing = true; Environment.Exit(0); }
    }); input.IsBackground = true; input.Start();
    int active = 0;
    while (!Closing) {
      listener.WaitForConnection();
      var pipe = listener;
      if (Interlocked.Increment(ref active) > 8) { Interlocked.Decrement(ref active); pipe.Dispose(); }
      else { var thread = new Thread(() => { try { Serve(pipe); } finally { Interlocked.Decrement(ref active); } }); thread.IsBackground = true; thread.Start(); }
      listener = null;
      while (!Closing && listener == null) {
        try { listener = Pipe(name, false); }
        catch (IOException) { Thread.Sleep(50); } // Transient allocation failure must not drop existing peers.
      }
    }
  }
  static void VerifyServer(NamedPipeClientStream pipe) {
    uint pid;
    if (!GetNamedPipeServerProcessId(pipe.SafePipeHandle, out pid)) throw new IOException("server");
    IntPtr process = OpenProcess(0x1000, false, pid), token = IntPtr.Zero;
    if (process == IntPtr.Zero) throw new IOException("server");
    try {
      if (!OpenProcessToken(process, 8, out token)) throw new IOException("server");
      using (var identity = new WindowsIdentity(token)) {
        if (identity.User == null || identity.User.Value != Sid) throw new IOException("server");
      }
      using (var server = Process.GetProcessById((int)pid)) {
        if (!String.Equals(Path.GetFullPath(server.MainModule.FileName), Path.GetFullPath(System.Reflection.Assembly.GetExecutingAssembly().Location), StringComparison.OrdinalIgnoreCase)) throw new IOException("server");
      }
    } finally { if (token != IntPtr.Zero) CloseHandle(token); CloseHandle(process); }
  }
  static void Client(string name) {
    var hello = Decode(Line(Input, 4096));
    using (var pipe = new NamedPipeClientStream(".", name, PipeDirection.InOut, PipeOptions.Asynchronous, TokenImpersonationLevel.Identification)) {
      pipe.Connect(5000);
      VerifyServer(pipe); // Authenticate before sending the capability or other bytes.
      var writer = new StreamWriter(pipe, new UTF8Encoding(false)) { AutoFlush = true };
      var reader = new StreamReader(pipe, new UTF8Encoding(false, true));
      writer.WriteLine(Json.Serialize(hello));
      string ready = Line(reader, 1024); if (ready != "{\"ready\":true}") throw new IOException("denied");
      Output.WriteLine(ready); Output.Flush();
      var input = new Thread(() => { try { for (string line; (line = Line(Input, 2097152)) != null;) {  writer.WriteLine(line); } } catch {} finally { pipe.Dispose(); } }); input.IsBackground = true; input.Start();
      for (string line; (line = Line(reader, 4194304)) != null;) { Output.WriteLine(line); Output.Flush(); }
    }
  }
  static string CheckSecure(string path, SecurityIdentifier user, SecurityIdentifier systemSid) {
    if ((File.GetAttributes(path) & FileAttributes.ReparsePoint) != 0) return "secure:reparse";
    var result = Directory.GetAccessControl(path, AccessControlSections.Owner | AccessControlSections.Access);
    var rules = result.GetAccessRules(true, true, typeof(SecurityIdentifier));
    if (!user.Equals(result.GetOwner(typeof(SecurityIdentifier)))) return "secure:owner_mismatch";
    if (!result.AreAccessRulesProtected) return "secure:acl_unprotected";
    bool hasUserFullControl = false;
    foreach (FileSystemAccessRule rule in rules) {
      if (rule.IsInherited) return "secure:acl_inherited";
      if (rule.AccessControlType != AccessControlType.Allow) return "secure:acl_deny";
      if (user.Equals(rule.IdentityReference)) {
        if ((rule.FileSystemRights & FileSystemRights.FullControl) == FileSystemRights.FullControl &&
            (rule.PropagationFlags & PropagationFlags.InheritOnly) == 0 &&
            (rule.InheritanceFlags & (InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit)) == (InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit))
          hasUserFullControl = true;
      } else if (!systemSid.Equals(rule.IdentityReference)) {
        return "secure:acl_extra_sid";
      }
    }
    if (!hasUserFullControl) return "secure:acl_missing_user";
    return null;
  }
  static void Secure(string path) {
    if ((File.GetAttributes(path) & FileAttributes.ReparsePoint) != 0) throw new IOException("secure:reparse");
    var user = new SecurityIdentifier(Sid);
    var systemSid = new SecurityIdentifier(WellKnownSidType.LocalSystemSid, null);
    // Already hardened to our exact fail-closed policy: stay idempotent without
    // requiring WRITE_DAC on subsequent launches.
    if (CheckSecure(path, user, systemSid) == null) return;
    var security = new DirectorySecurity(); security.SetAccessRuleProtection(true, false);
    // Writing the owner needs WRITE_OWNER, which a Modify-only parent grant (common on
    // non-profile drives) does not give. Only take ownership when it is not ours already;
    // an owner already equal to the user keeps implicit WRITE_DAC for the DACL below.
    if (!user.Equals(Directory.GetAccessControl(path, AccessControlSections.Owner).GetOwner(typeof(SecurityIdentifier)))) security.SetOwner(user);
    security.AddAccessRule(new FileSystemAccessRule(user, FileSystemRights.FullControl, InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit, PropagationFlags.None, AccessControlType.Allow));
    Directory.SetAccessControl(path, security);
    // Fail closed unless owner = user, ACL inheritance is disabled, current user has explicit
    // FullControl, and no other user or group (except optional LocalSystem) has access.
    var failure = CheckSecure(path, user, systemSid);
    if (failure != null) throw new IOException(failure);
  }
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern bool MoveFileEx(string source, string target, uint flags);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern uint GetFileAttributes(string path);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern SafeFileHandle CreateFile(string path, uint access, uint share, IntPtr security, uint creation, uint flags, IntPtr template);
  [StructLayout(LayoutKind.Sequential)] struct FileInfo { public uint attributes; public System.Runtime.InteropServices.ComTypes.FILETIME created, accessed, written; public uint volume, sizeHigh, sizeLow, links, indexHigh, indexLow; }
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool GetFileInformationByHandle(SafeFileHandle file, out FileInfo info);
  static string CommitPath(object value) {
    var path = value as string;
    // Only canonical drive-absolute paths, optionally with the long-path prefix.
    // No UNC, device paths, ADS, dot traversal, wildcard or control characters.
    if (path == null || path.Length > 32760) throw new IOException("path");
    if (path.StartsWith(@"\\?\", StringComparison.Ordinal)) path = path.Substring(4);
    if (path.Length < 4 || !((path[0] >= 'A' && path[0] <= 'Z') || (path[0] >= 'a' && path[0] <= 'z')) || path[1] != ':' || path[2] != '\\') throw new IOException("path");
    var parts = path.Substring(3).Split('\\');
    foreach (var part in parts) {
      if (part.Length == 0 || part == "." || part == ".." || part.EndsWith(".") || part.EndsWith(" ")) throw new IOException("path");
      foreach (char c in part) if (c < 32 || "<>:\"/|?*".IndexOf(c) >= 0) throw new IOException("path");
      var stem = part.Split('.')[0].ToUpperInvariant();
      if (stem == "CON" || stem == "PRN" || stem == "AUX" || stem == "NUL" || (stem.Length == 4 && (stem.StartsWith("COM") || stem.StartsWith("LPT")) && stem[3] >= '1' && stem[3] <= '9')) throw new IOException("path");
    }
    var extended = @"\\?\" + path;
    for (int end = 7; end < extended.Length; end++) {
      if (extended[end] != '\\') continue;
      uint attributes = GetFileAttributes(extended.Substring(0, end));
      if (attributes == UInt32.MaxValue || (attributes & 0x400) != 0) throw new IOException("parent");
    }
    uint last = GetFileAttributes(extended);
    if (last != UInt32.MaxValue && (last & 0x400) != 0) throw new IOException("reparse");
    return extended;
  }
  static uint Volume(string path) {
    using (var file = CreateFile(path, 0, 7, IntPtr.Zero, 3, 0x02000000, IntPtr.Zero)) {
      FileInfo info;
      if (file.IsInvalid || !GetFileInformationByHandle(file, out info)) throw new IOException("volume");
      return info.volume;
    }
  }
  static int DurableMove() {
    // Private inherited stdin only; no listener, scripting, elevation or selectable flags.
    var line = Line(Input, 1048576);
    if (line == null || Input.Read() != -1) throw new IOException("input");
    var moves = Json.Deserialize<object[][]>(line);
    if (moves == null || moves.Length == 0 || moves.Length > 256) throw new IOException("moves");
    var paths = new List<string[]>();
    foreach (var move in moves) {
      if (move == null || move.Length != 2) throw new IOException("move");
      var source = CommitPath(move[0]); var target = CommitPath(move[1]);
      if (String.Equals(source, target, StringComparison.OrdinalIgnoreCase) || Volume(source) != Volume(target.Substring(0, target.LastIndexOf('\\')) + "\\")) throw new IOException("volume");
      paths.Add(new [] { source, target });
    }
    foreach (var move in paths) {
      // REPLACE_EXISTING | WRITE_THROUGH, deliberately NOT COPY_ALLOWED.
      if (!MoveFileEx(move[0], move[1], 9)) { Emit(new { win32 = Marshal.GetLastWin32Error() }); return 1; }
    }
    Output.WriteLine("auriga-durable-move-v1-ok"); Output.Flush(); return 0;
  }
  public static int Main(string[] args) {
    try {
      if (args.Length == 1 && args[0] == "durable-move-v1") return DurableMove();
      if (args.Length == 2 && args[0] == "server") Server(args[1]);
      else if (args.Length == 2 && args[0] == "client") Client(args[1]);
      else if (args.Length == 2 && args[0] == "secure") { Secure(args[1]); Emit(new { sid = Sid, protectedAcl = Directory.GetAccessControl(args[1], AccessControlSections.Access).AreAccessRulesProtected }); }
      else if (args.Length == 1 && (args[0] == "protect" || args[0] == "unprotect")) {
        byte[] value = Convert.FromBase64String(Line(Input, 2097152));
        byte[] entropy = Encoding.UTF8.GetBytes("auriga.shell-auth.v1");
        byte[] result;
        try {
          result = args[0] == "protect" ? ProtectedData.Protect(value, entropy, DataProtectionScope.CurrentUser) : ProtectedData.Unprotect(value, entropy, DataProtectionScope.CurrentUser);
        } catch (System.Security.Cryptography.CryptographicException) {
          // Candidate only: caller must verify a new round trip and retry this blob.
          if (args[0] == "unprotect") return 3;
          throw;
        }
        Output.WriteLine(Convert.ToBase64String(result)); Array.Clear(value, 0, value.Length); Array.Clear(result, 0, result.Length);
      } else return 2;
      return 0;
    } catch (IOException ex) {
      if (args.Length == 2 && args[0] == "secure" && ex.Message != null && ex.Message.StartsWith("secure:", StringComparison.Ordinal)) {
        Console.Error.WriteLine(ex.Message);
        return 1;
      }
      Console.Error.WriteLine("shell helper unavailable");
      return 1;
    } catch (PrivilegeNotHeldException) {
      Console.Error.WriteLine(args.Length == 2 && args[0] == "secure" ? "secure:privilege_denied" : "shell helper unavailable");
      return 1;
    } catch (UnauthorizedAccessException) {
      Console.Error.WriteLine(args.Length == 2 && args[0] == "secure" ? "secure:access_denied" : "shell helper unavailable");
      return 1;
    } catch { Console.Error.WriteLine("shell helper unavailable"); return 1; }
  }
}
