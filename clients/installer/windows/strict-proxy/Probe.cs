using System;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;

// The kernel object is reachable through GLOBALROOT, not a per-user DOS alias.
// A probe must validate the live protocol, not file presence or service status.
internal static class Probe
{
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern SafeFileHandle CreateFile(
        string path, uint access, uint sharing, IntPtr sa, uint disposition,
        uint attributes, IntPtr template);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool DeviceIoControl(
        SafeFileHandle h, uint code, IntPtr input, uint inputSize,
        out uint value, uint outputSize, out uint returned, IntPtr overlapped);

    private static int Main(string[] args)
    {
        if (args.Length != 1 || args[0] != "probe-v2") return 2;
        using (var h = CreateFile(@"\\?\GLOBALROOT\Device\AurigaStrictProxyV2\probe",
            0x80000000, 3, IntPtr.Zero, 3, 0, IntPtr.Zero))
        {
            uint version, returned;
            // CTL_CODE(FILE_DEVICE_UNKNOWN, 0x800, METHOD_BUFFERED, FILE_READ_ACCESS)
            if (h.IsInvalid || !DeviceIoControl(h, 0x00226000, IntPtr.Zero, 0,
                out version, 4, out returned, IntPtr.Zero) ||
                returned != 4 || version != 2) return 1;
        }
        Console.Write("AurigaStrictProxyV2");
        return 0;
    }
}
