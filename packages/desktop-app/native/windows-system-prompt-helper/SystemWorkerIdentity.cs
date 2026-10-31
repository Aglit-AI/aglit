using System.Runtime.InteropServices;
using System.Security.Principal;
using Microsoft.Win32.SafeHandles;

namespace WindowsSystemPromptHelper;

internal static class SystemWorkerIdentity
{
    internal static bool IsSystemIntegrity()
    {
        using var identity = WindowsIdentity.GetCurrent();
        if (!identity.IsSystem) return false;
        GetTokenInformation(identity.AccessToken, 25, IntPtr.Zero, 0, out var length);
        if (length < IntPtr.Size || length > 4096) return false;
        var buffer = Marshal.AllocHGlobal(length);
        try
        {
            if (!GetTokenInformation(identity.AccessToken, 25, buffer, length, out _)) return false;
            var sid = Marshal.ReadIntPtr(buffer);
            if (sid == IntPtr.Zero || !IsValidSid(sid)) return false;
            var count = Marshal.ReadByte(GetSidSubAuthorityCount(sid));
            return count > 0 && unchecked((uint)Marshal.ReadInt32(GetSidSubAuthority(sid, (uint)(count - 1)))) >= 0x4000;
        }
        finally { Marshal.FreeHGlobal(buffer); }
    }

    [DllImport("advapi32.dll", SetLastError = true)]
    private static extern bool GetTokenInformation(SafeAccessTokenHandle token, int informationClass, IntPtr information, int length, out int needed);
    [DllImport("advapi32.dll")] private static extern bool IsValidSid(IntPtr sid);
    [DllImport("advapi32.dll")] private static extern IntPtr GetSidSubAuthorityCount(IntPtr sid);
    [DllImport("advapi32.dll")] private static extern IntPtr GetSidSubAuthority(IntPtr sid, uint index);
}
