# Read-only mandatory-label query. LABEL_SECURITY_INFORMATION does not request
# the audit SACL or require enabling SeSecurityPrivilege. Never change the ACL.
$ErrorActionPreference = 'Stop'
try {
  Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Security.Principal;
public static class AurigaMandatoryLabels {
  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, EntryPoint = "GetNamedSecurityInfoW")]
  static extern uint GetNamedSecurityInfo(string name, int type, uint info,
    out IntPtr owner, out IntPtr group, out IntPtr dacl, out IntPtr sacl, out IntPtr descriptor);
  [DllImport("advapi32.dll", SetLastError = true)]
  static extern bool GetAce(IntPtr acl, uint index, out IntPtr ace);
  [DllImport("kernel32.dll")] static extern IntPtr LocalFree(IntPtr memory);
  public sealed class Label { public uint rid; public byte flags; }
  public static Label[] Read(string path) {
    IntPtr owner, group, dacl, sacl, sd;
    uint error = GetNamedSecurityInfo(path, 1, 0x10, out owner, out group, out dacl, out sacl, out sd);
    if (error != 0) throw new Win32Exception((int)error);
    try {
      var labels = new System.Collections.Generic.List<Label>();
      if (sacl != IntPtr.Zero) {
        ushort count = unchecked((ushort)Marshal.ReadInt16(sacl, 4));
        for (uint i = 0; i < count; i++) {
          IntPtr ace;
          if (!GetAce(sacl, i, out ace)) throw new Win32Exception(Marshal.GetLastWin32Error());
          if (Marshal.ReadByte(ace) != 0x11) continue; // SYSTEM_MANDATORY_LABEL_ACE
          ushort size = unchecked((ushort)Marshal.ReadInt16(ace, 2));
          if (size < 20) throw new InvalidOperationException("Malformed mandatory label ACE");
          byte[] bytes = new byte[size];
          Marshal.Copy(ace, bytes, 0, size);
          string sid = new SecurityIdentifier(bytes, 8).Value;
          if (!sid.StartsWith("S-1-16-", StringComparison.Ordinal) || sid.Substring(7).Contains("-"))
            throw new InvalidOperationException("Invalid mandatory label SID");
          labels.Add(new Label { rid = uint.Parse(sid.Substring(7)), flags = bytes[1] });
        }
      }
      return labels.ToArray();
    } finally { if (sd != IntPtr.Zero) LocalFree(sd); }
  }
}
'@
  # Path is data in an environment variable, never interpolated into PS code.
  $path = $env:AURIGA_INTEGRITY_QUERY_PATH
  if ([string]::IsNullOrEmpty($path)) { throw 'Missing integrity query path' }
  $labels = @([AurigaMandatoryLabels]::Read($path))
  ConvertTo-Json -Compress -Depth 4 -InputObject @{ schema = 1; labels = $labels }
} catch {
  [Console]::Error.WriteLine($_.Exception.Message)
  exit 1
}
