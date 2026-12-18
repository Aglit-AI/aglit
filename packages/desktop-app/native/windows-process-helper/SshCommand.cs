using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32;

// One process per authenticated, non-PTY Windows SSH command. Keep the UTF-16
// command intact and inherit stdin, stdout and stderr as three separate pipes.
internal static class SshCommand
{
    private const uint CreateNoWindow = 0x08000000;
    private const uint CreateUnicodeEnvironment = 0x400;
    private const uint JobObjectLimitKillOnJobClose = 0x2000;
    private const int JobObjectExtendedLimitInformation = 9;

    private static Win32Exception Error(string operation)
    {
        var error = new Win32Exception();
        return new Win32Exception(error.NativeErrorCode, $"{operation}: {error.Message}");
    }

    internal static int Run(string command)
    {
        // Node owns this helper. Bind the shell to its lifetime *before*
        // starting it so cancellation cannot orphan a command tree.
        // This unnamed, non-inheritable handle stays open until process exit.
        var job = CreateJobObjectW(IntPtr.Zero, null);
        if (job == IntPtr.Zero) throw Error("Create SSH job");
        var limits = new ExtendedLimits { LimitFlags = JobObjectLimitKillOnJobClose };
        if (!SetInformationJobObject(job, JobObjectExtendedLimitInformation, ref limits, Marshal.SizeOf<ExtendedLimits>()) ||
            !AssignProcessToJobObject(job, GetCurrentProcess()))
            throw Error("Bind SSH job");

        using var settings = Registry.LocalMachine.OpenSubKey(@"SOFTWARE\OpenSSH");
        string shell = settings?.GetValue("DefaultShell") as string ?? Path.Combine(Environment.SystemDirectory, "cmd.exe");
        if (!Path.IsPathFullyQualified(shell) || shell.Contains('"')) throw new InvalidOperationException("Invalid OpenSSH shell");
        bool cmd = Path.GetFileName(shell).Equals("cmd.exe", StringComparison.OrdinalIgnoreCase);
        var option = settings?.GetValue("DefaultShellCommandOption") as string ?? (cmd ? "/c" : "-c");
        var args = new StringBuilder($"\"{shell}\" {option} ");
        if (cmd || settings?.GetValue("DefaultShellEscapeArguments") is 1)
            args.Append('"').Append(command).Append('"');
        else
            args.Append(QuoteArgument(command));

        // Give the shell the signed-in user's normal environment. Do not pass
        // Electron's runtime configuration, inherited secrets or debug flags.
        if (!OpenProcessToken(GetCurrentProcess(), 0x000A /* TOKEN_QUERY | TOKEN_DUPLICATE */, out var token))
            throw Error("Read Windows user environment");
        IntPtr environment;
        try
        {
            if (!CreateEnvironmentBlock(out environment, token, false)) throw Error("Build Windows user environment");
        }
        finally { CloseHandle(token); }
        try
        {
            var startup = new StartupInfo
            {
                Size = Marshal.SizeOf<StartupInfo>(),
                Flags = 0x100, // STARTF_USESTDHANDLES
                Input = GetStdHandle(-10),
                Output = GetStdHandle(-11),
                Error = GetStdHandle(-12)
            };
            if (!CreateProcessW(shell, args, IntPtr.Zero, IntPtr.Zero, true, CreateNoWindow | CreateUnicodeEnvironment,
                environment, Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ref startup, out var child))
                throw Error("Launch SSH command");
            CloseHandle(child.Thread);
            try
            {
                if (WaitForSingleObject(child.Process, uint.MaxValue) != 0 || !GetExitCodeProcess(child.Process, out int code))
                    throw Error("Wait for SSH command");
                return code;
            }
            finally { CloseHandle(child.Process); }
        }
        finally { DestroyEnvironmentBlock(environment); }
    }

    // Windows argv escaping for shells such as PowerShell taking a single
    // command argument. cmd.exe instead interprets the raw text after /c.
    private static string QuoteArgument(string value)
    {
        var result = new StringBuilder("\"");
        int slashes = 0;
        foreach (char c in value)
        {
            if (c == '\\') { slashes++; continue; }
            result.Append('\\', c == '"' ? slashes * 2 + 1 : slashes).Append(c);
            slashes = 0;
        }
        return result.Append('\\', slashes * 2).Append('"').ToString();
    }

    // JOBOBJECT_EXTENDED_LIMIT_INFORMATION for this win-x64 helper.
    [StructLayout(LayoutKind.Explicit, Size = 144)]
    private struct ExtendedLimits
    {
        [FieldOffset(16)] internal uint LimitFlags;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct StartupInfo
    {
        internal int Size;
        internal IntPtr Reserved;
        internal IntPtr Desktop;
        internal IntPtr Title;
        internal uint X, Y, XSize, YSize, XCount, YCount, Fill, Flags;
        internal ushort ShowWindow, ReservedSize;
        internal IntPtr ReservedData, Input, Output, Error;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct ProcessInfo
    {
        internal IntPtr Process, Thread;
        internal uint ProcessId, ThreadId;
    }

    [DllImport("advapi32.dll", SetLastError = true)]
    private static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
    [DllImport("userenv.dll", SetLastError = true)]
    private static extern bool CreateEnvironmentBlock(out IntPtr environment, IntPtr token, bool inherit);
    [DllImport("userenv.dll")]
    private static extern bool DestroyEnvironmentBlock(IntPtr environment);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
    private static extern bool CreateProcessW(string application, StringBuilder command, IntPtr processSecurity,
        IntPtr threadSecurity, bool inherit, uint flags, IntPtr environment, string? cwd, ref StartupInfo startup, out ProcessInfo info);
    [DllImport("kernel32.dll")]
    private static extern IntPtr GetStdHandle(int handle);
    [DllImport("kernel32.dll")]
    private static extern bool CloseHandle(IntPtr handle);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern uint WaitForSingleObject(IntPtr handle, uint timeout);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GetExitCodeProcess(IntPtr handle, out int code);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
    private static extern IntPtr CreateJobObjectW(IntPtr security, string? name);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool SetInformationJobObject(IntPtr job, int kind, ref ExtendedLimits limits, int size);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
    [DllImport("kernel32.dll")]
    private static extern IntPtr GetCurrentProcess();
}
