// Reads Windows process facts straight from the kernel: start time, parent,
// owner SID, image path and command line. Pipeline custody uses these to prove a
// recorded PID is still the same process. The lookups themselves are immediate
// (a call costs one process start) and do not depend on PowerShell or WMI, whose
// latency on a loaded host made the old lookups time out and silently drop the
// start time.
//
//   WindowsProcessHelper identity <pid>
//   WindowsProcessHelper image <pid>                 (live executable path and full creation ticks)
//   WindowsProcessHelper measure-image <pid>         (live identity and full executable SHA-256)
//   WindowsProcessHelper measure-images            (one PID per line, returns PID + tab + JSON)
//   WindowsProcessHelper ancestry <fromPid> <toPid>   (fromPid, its parent, ... up to toPid; at most 16)
//   WindowsProcessHelper replace-json               (durable JSON replacement request on stdin)
//   WindowsProcessHelper ssh-command <command>        (private console, inherits SSH streams)
//   WindowsProcessHelper list                        (every process except this helper)
//
// Single requests output one JSON value on stdout. Exit 0 on success, 2 for bad arguments,
// 3 when an ancestry chain cannot be proven, 1 for any other failure.
using System.ComponentModel;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using Microsoft.Win32.SafeHandles;

internal static class Program
{
    private const uint ProcessQueryLimitedInformation = 0x1000;
    private const uint Synchronize = 0x00100000;
    private const uint TokenQuery = 0x0008;
    private const int ErrorInvalidParameter = 87;
    private const uint WaitObject0 = 0;
    private const int MaxAncestry = 16;

    private static int Main(string[] args)
    {
        try
        {
            if (args.Length == 2 && args[0] == "ssh-command" && args[1].Length > 0)
                return SshCommand.Run(args[1]);
            if (args.Length == 2 && args[0] == "identity" && TryPid(args[1], out var pid))
            {
                Console.Out.Write(Json(Inspect(pid, full: true)));
                return 0;
            }
            if (args.Length == 2 && args[0] is ("image" or "measure-image") && TryPid(args[1], out var imagePid))
            {
                Console.OutputEncoding = Encoding.UTF8;
                Console.Out.Write(LiveImage(imagePid, args[0] == "measure-image"));
                return 0;
            }
            if (args.Length == 1 && args[0] == "measure-images")
            {
                Console.OutputEncoding = new UTF8Encoding(false);
                using var pin = new PinnedExecutable();
                while (Console.ReadLine() is string request)
                {
                    if (!TryPid(request, out var requestedPid)) return 2;
                    Console.WriteLine(request + "\t" + LiveImage(requestedPid, true, pin));
                    Console.Out.Flush();
                }
                return 0;
            }
            if (args.Length == 3 && args[0] == "ancestry" && TryPid(args[1], out var from) && TryPid(args[2], out var to))
            {
                var rows = Ancestry(from, to);
                if (rows == null) return 3;
                Console.Out.Write("[" + string.Join(",", rows.Select(Json)) + "]");
                return 0;
            }
            if (args.Length == 1 && args[0] == "replace-json")
            {
                Console.InputEncoding = Encoding.UTF8;
                Console.Out.WriteLine(DurableJson.Commit(Console.In.ReadToEnd()));
                return 0;
            }
            if (args.Length == 1 && args[0] == "list")
            {
                Console.Out.Write("[" + string.Join(",", List().Select(Json)) + "]");
                return 0;
            }
            Console.Error.WriteLine("usage: identity <pid> | image <pid> | measure-image <pid> | measure-images | ancestry <fromPid> <toPid> | list | replace-json | ssh-command <command>");
            return 2;
        }
        catch (Exception error)
        {
            Console.Error.WriteLine(error.Message);
            return 1;
        }
    }

    private static bool TryPid(string text, out uint pid) =>
        uint.TryParse(text, NumberStyles.None, CultureInfo.InvariantCulture, out pid) && pid > 0;

    private sealed class Row
    {
        public uint Pid;
        public bool Alive;
        public string? Birth;
        public uint? Parent;
        public string? Sid;
        public string? Executable;
        public string? CommandLine;
        public string[]? Argv;
    }

    private static Row Inspect(uint pid, bool full)
    {
        var handle = OpenProcess(ProcessQueryLimitedInformation | Synchronize, false, pid);
        if (handle == IntPtr.Zero)
        {
            var code = Marshal.GetLastWin32Error();
            // Windows reports a PID that names no process as an invalid parameter.
            if (code == ErrorInvalidParameter) return new Row { Pid = pid, Alive = false };
            throw new Win32Exception(code, $"Cannot open process {pid}");
        }
        try
        {
            // An exited process can still be opened while handles to it remain.
            if (WaitForSingleObject(handle, 0) == WaitObject0) return new Row { Pid = pid, Alive = false };
            var row = new Row { Pid = pid, Alive = true, Birth = Birth(handle), Parent = Parent(handle) };
            if (!full) { row.CommandLine = CommandLine(handle); return row; }
            row.Sid = OwnerSid(handle);
            row.Executable = ImagePath(handle);
            row.CommandLine = CommandLine(handle);
            row.Argv = row.CommandLine == null ? null : SplitArguments(row.CommandLine);
            return row;
        }
        finally
        {
            CloseHandle(handle);
        }
    }

    // Only the digest can be shared. Keep an uninterrupted deny-write/delete
    // handle from the original full read until the last reuse, never a path cache.
    private sealed class PinnedExecutable : IDisposable
    {
        private FileStream? held;
        private string? digest;

        private static bool CanPin(FileStream file, string image)
        {
            // Restrict reuse to the ordinary local NTFS Codex installation.
            // Reject redirected paths, network drives and alternate data streams.
            if (!string.Equals(Path.GetFileName(image), "codex.exe", StringComparison.OrdinalIgnoreCase) ||
                image.Length < 4 || image[1] != ':' || image.IndexOf(':', 2) >= 0)
                return false;
            var final = new StringBuilder(4096);
            var length = GetFinalPathNameByHandleW(file.SafeFileHandle, final, (uint)final.Capacity, 0);
            if (length == 0 || length >= final.Capacity || final.ToString() != @"\\?\" + image)
                return false;
            var drive = new DriveInfo(image.Substring(0, 3));
            return drive.DriveType == DriveType.Fixed && drive.DriveFormat == "NTFS";
        }

        public string Measure(FileStream file, string image)
        {
            var eligible = CanPin(file, image);
            if (eligible && held != null && held.Name == image && held.Length == file.Length &&
                FileIdentity(held.SafeFileHandle).Equals(FileIdentity(file.SafeFileHandle)))
                return digest!;

            held?.Dispose();
            held = null;
            var sha = Convert.ToHexString(SHA256.HashData(file)).ToLowerInvariant();
            if (!eligible) return sha;
            held = File.Open(image, FileMode.Open, FileAccess.Read, FileShare.Read);
            if (!FileIdentity(held.SafeFileHandle).Equals(FileIdentity(file.SafeFileHandle)))
                throw new IOException("Native executable path changed while pinning");
            digest = sha;
            return sha;
        }

        public void Dispose() => held?.Dispose();
    }

    [DllImport("kernel32.dll", ExactSpelling = true, CharSet = CharSet.Unicode)]
    private static extern uint GetFinalPathNameByHandleW(SafeFileHandle file, StringBuilder path, uint length, uint flags);

    private static string LiveImage(uint pid, bool measure, PinnedExecutable? pin = null)
    {
        var handle = OpenProcess(ProcessQueryLimitedInformation | Synchronize, false, pid);
        if (handle == IntPtr.Zero)
            throw new Win32Exception(Marshal.GetLastWin32Error(), "Cannot open native process");
        try
        {
            const uint waitTimeout = 258;
            if (WaitForSingleObject(handle, 0) != waitTimeout)
                throw new InvalidOperationException("Native process is no longer running");
            if (!GetProcessTimes(handle, out var creation, out _, out _, out _))
                throw new Win32Exception(Marshal.GetLastWin32Error(), "Cannot read process start time");
            var image = ImagePath(handle);
            if (image == null || WaitForSingleObject(handle, 0) != waitTimeout)
                throw new InvalidOperationException("Cannot verify the live native process image");
            // Preserve the exact UTC ticks used in existing Codex custody receipts.
            var ticks = DateTime.FromFileTimeUtc(creation).Ticks.ToString(CultureInfo.InvariantCulture);
            var identity = "{\"start\":" + Text(ticks) + ",\"path\":" + Text(image);
            if (!measure) return identity + "}";

            // Hold both the original process and its image while hashing. The
            // file share mode denies writers and replacement through this handle.
            using var file = new FileStream(image, FileMode.Open, FileAccess.Read, FileShare.Read,
                256 * 1024, FileOptions.SequentialScan);
            if (file.Length < 4 || file.Length > 512L * 1024 * 1024)
                throw new IOException("Unsupported native executable size");
            Span<byte> magic = stackalloc byte[4];
            file.ReadExactly(magic);
            file.Position = 0;
            var sha = pin?.Measure(file, image) ?? Convert.ToHexString(SHA256.HashData(file)).ToLowerInvariant();
            if (WaitForSingleObject(handle, 0) != waitTimeout ||
                !String.Equals(ImagePath(handle), image, StringComparison.OrdinalIgnoreCase))
                throw new InvalidOperationException("Native process image changed");
            // A parent path can be retargeted even while the original file is held.
            using var current = File.Open(image, FileMode.Open, FileAccess.Read, FileShare.Read);
            if (!FileIdentity(file.SafeFileHandle).Equals(FileIdentity(current.SafeFileHandle)))
                throw new IOException("Native executable path changed");
            return identity + ",\"sha256\":" + Text(sha) +
                ",\"magic\":" + Text(Convert.ToHexString(magic).ToLowerInvariant()) + "}";
        }
        finally
        {
            CloseHandle(handle);
        }
    }

    private static (uint Volume, uint High, uint Low) FileIdentity(SafeFileHandle file)
    {
        if (!GetFileInformationByHandle(file, out var facts))
            throw new Win32Exception(Marshal.GetLastWin32Error(), "Cannot verify executable file identity");
        return (facts.Volume, facts.IndexHigh, facts.IndexLow);
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct FileInformation
    {
        public uint Attributes;
        public System.Runtime.InteropServices.ComTypes.FILETIME Creation, Access, Write;
        public uint Volume, SizeHigh, SizeLow, Links, IndexHigh, IndexLow;
    }

    [DllImport("kernel32.dll", ExactSpelling = true, SetLastError = true)]
    private static extern bool GetFileInformationByHandle(SafeFileHandle file, out FileInformation facts);

    // Same text the old CIM lookup produced: UTC, microsecond precision, written
    // with seven fractional digits ("2026-11-23T18:33:12.6452410Z"). Receipts and
    // journals written before this helper existed still compare equal.
    private static string Birth(IntPtr handle)
    {
        if (!GetProcessTimes(handle, out var creation, out _, out _, out _))
            throw new Win32Exception(Marshal.GetLastWin32Error(), "Cannot read process start time");
        var utc = DateTime.FromFileTimeUtc(creation);
        return utc.AddTicks(-(utc.Ticks % 10)).ToString("o", CultureInfo.InvariantCulture);
    }

    private static uint Parent(IntPtr handle)
    {
        var info = new ProcessBasicInformation();
        var status = NtQueryInformationProcess(handle, 0, ref info, Marshal.SizeOf<ProcessBasicInformation>(), out _);
        if (status != 0) throw new InvalidOperationException($"Cannot read parent process (NTSTATUS 0x{status:X8})");
        return (uint)info.InheritedFromUniqueProcessId.ToUInt64();
    }

    private static string? ImagePath(IntPtr handle)
    {
        var buffer = new StringBuilder(32768);
        var size = buffer.Capacity;
        return QueryFullProcessImageNameW(handle, 0, buffer, ref size) ? buffer.ToString(0, size) : null;
    }

    private static string? OwnerSid(IntPtr handle)
    {
        if (!OpenProcessToken(handle, TokenQuery, out var token)) return null;
        try
        {
            GetTokenInformation(token, 1, IntPtr.Zero, 0, out var length);
            if (length <= 0 || length > 4096) return null;
            var buffer = Marshal.AllocHGlobal(length);
            try
            {
                if (!GetTokenInformation(token, 1, buffer, length, out _)) return null;
                // TOKEN_USER begins with SID_AND_ATTRIBUTES, whose first field is the SID pointer.
                var sid = Marshal.ReadIntPtr(buffer);
                if (!ConvertSidToStringSidW(sid, out var text)) return null;
                try { return Marshal.PtrToStringUni(text); } finally { LocalFree(text); }
            }
            finally
            {
                Marshal.FreeHGlobal(buffer);
            }
        }
        finally
        {
            CloseHandle(token);
        }
    }

    // ProcessCommandLineInformation (60) returns a UNICODE_STRING followed by its text.
    private static string? CommandLine(IntPtr handle)
    {
        var length = 4096;
        for (var attempt = 0; attempt < 3; attempt++)
        {
            var buffer = Marshal.AllocHGlobal(length);
            try
            {
                var status = NtQueryInformationProcess(handle, 60, buffer, length, out var needed);
                const uint InfoLengthMismatch = 0xC0000004, BufferTooSmall = 0xC0000023, BufferOverflow = 0x80000005;
                if ((uint)status is InfoLengthMismatch or BufferTooSmall or BufferOverflow)
                {
                    if (needed <= length || needed > 1 << 20) return null;
                    length = needed;
                    continue;
                }
                if (status != 0) return null;
                var bytes = (ushort)Marshal.ReadInt16(buffer);
                var text = Marshal.ReadIntPtr(buffer, IntPtr.Size);
                return bytes == 0 || text == IntPtr.Zero ? "" : Marshal.PtrToStringUni(text, bytes / 2);
            }
            finally
            {
                Marshal.FreeHGlobal(buffer);
            }
        }
        return null;
    }

    private static string[]? SplitArguments(string commandLine)
    {
        if (commandLine.Length == 0) return Array.Empty<string>();
        var memory = CommandLineToArgvW(commandLine, out var count);
        if (memory == IntPtr.Zero) return null;
        try
        {
            var argv = new string[count];
            for (var i = 0; i < count; i++) argv[i] = Marshal.PtrToStringUni(Marshal.ReadIntPtr(memory, i * IntPtr.Size)) ?? "";
            return argv;
        }
        finally
        {
            LocalFree(memory);
        }
    }

    // fromPid first, then each parent, ending at toPid. A parent must not be younger
    // than its child; otherwise its PID was reused and the chain is not proven.
    private static List<Row>? Ancestry(uint from, uint to)
    {
        var rows = new List<Row>();
        var seen = new HashSet<uint>();
        var at = from;
        for (var i = 0; i < MaxAncestry; i++)
        {
            if (!seen.Add(at)) return null;
            var row = Inspect(at, full: true);
            if (!row.Alive) return null;
            if (rows.Count > 0 && string.CompareOrdinal(rows[^1].Birth, row.Birth) < 0) return null;
            rows.Add(row);
            if (at == to) return rows;
            if (row.Parent is not { } parent || parent < 2) return null;
            at = parent;
        }
        return null;
    }

    private static IEnumerable<Row> List()
    {
        var snapshot = CreateToolhelp32Snapshot(0x2, 0);
        if (snapshot == new IntPtr(-1)) throw new Win32Exception(Marshal.GetLastWin32Error(), "Cannot list processes");
        var rows = new List<Row>();
        try
        {
            var entry = new ProcessEntry32 { dwSize = (uint)Marshal.SizeOf<ProcessEntry32>() };
            if (!Process32FirstW(snapshot, ref entry)) return rows;
            do
            {
                // The helper is the caller's child; listing it would make a caller that
                // scans command lines for a checkout find its own lookup.
                if (entry.th32ProcessID == (uint)Environment.ProcessId) continue;
                var row = new Row { Pid = entry.th32ProcessID, Alive = true, Parent = entry.th32ParentProcessID };
                if (entry.th32ProcessID > 4)
                {
                    try
                    {
                        var detail = Inspect(entry.th32ProcessID, full: false);
                        if (!detail.Alive) continue;
                        row.Birth = detail.Birth;
                        row.CommandLine = detail.CommandLine;
                    }
                    catch (Win32Exception)
                    {
                        // Protected and other users' processes stay listed without details.
                    }
                }
                rows.Add(row);
            } while (Process32NextW(snapshot, ref entry));
        }
        finally
        {
            CloseHandle(snapshot);
        }
        return rows;
    }

    private static string Json(Row row)
    {
        var parts = new List<string> { $"\"pid\":{row.Pid}", $"\"alive\":{(row.Alive ? "true" : "false")}" };
        if (row.Alive)
        {
            parts.Add($"\"birth\":{Text(row.Birth)}");
            parts.Add($"\"parent\":{(row.Parent is { } parent ? parent.ToString(CultureInfo.InvariantCulture) : "null")}");
            parts.Add($"\"sid\":{Text(row.Sid)}");
            parts.Add($"\"executable\":{Text(row.Executable)}");
            parts.Add($"\"commandLine\":{Text(row.CommandLine)}");
            parts.Add($"\"argv\":{(row.Argv == null ? "null" : "[" + string.Join(",", row.Argv.Select(Text)) + "]")}");
        }
        return "{" + string.Join(",", parts) + "}";
    }

    private static string Text(string? value)
    {
        if (value == null) return "null";
        var builder = new StringBuilder(value.Length + 2).Append('"');
        foreach (var c in value)
        {
            switch (c)
            {
                case '"': builder.Append("\\\""); break;
                case '\\': builder.Append("\\\\"); break;
                case '\n': builder.Append("\\n"); break;
                case '\r': builder.Append("\\r"); break;
                case '\t': builder.Append("\\t"); break;
                default:
                    if (c < 0x20 || char.IsSurrogate(c)) builder.Append("\\u").Append(((int)c).ToString("x4", CultureInfo.InvariantCulture));
                    else builder.Append(c);
                    break;
            }
        }
        return builder.Append('"').ToString();
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct ProcessBasicInformation
    {
        public IntPtr ExitStatus;
        public IntPtr PebBaseAddress;
        public UIntPtr AffinityMask;
        public IntPtr BasePriority;
        public UIntPtr UniqueProcessId;
        public UIntPtr InheritedFromUniqueProcessId;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct ProcessEntry32
    {
        public uint dwSize;
        public uint cntUsage;
        public uint th32ProcessID;
        public UIntPtr th32DefaultHeapID;
        public uint th32ModuleID;
        public uint cntThreads;
        public uint th32ParentProcessID;
        public int pcPriClassBase;
        public uint dwFlags;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string szExeFile;
    }

    [DllImport("kernel32.dll", SetLastError = true)] private static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
    [DllImport("kernel32.dll", SetLastError = true)] private static extern bool CloseHandle(IntPtr handle);
    [DllImport("kernel32.dll", SetLastError = true)] private static extern uint WaitForSingleObject(IntPtr handle, uint milliseconds);
    [DllImport("kernel32.dll", SetLastError = true)] private static extern bool GetProcessTimes(IntPtr handle, out long creation, out long exit, out long kernel, out long user);
    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)] private static extern bool QueryFullProcessImageNameW(IntPtr handle, int flags, StringBuilder name, ref int size);
    [DllImport("kernel32.dll", SetLastError = true)] private static extern IntPtr CreateToolhelp32Snapshot(uint flags, uint pid);
    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)] private static extern bool Process32FirstW(IntPtr snapshot, ref ProcessEntry32 entry);
    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)] private static extern bool Process32NextW(IntPtr snapshot, ref ProcessEntry32 entry);
    [DllImport("kernel32.dll")] private static extern IntPtr LocalFree(IntPtr memory);
    [DllImport("ntdll.dll")] private static extern int NtQueryInformationProcess(IntPtr handle, int infoClass, ref ProcessBasicInformation info, int length, out int returned);
    [DllImport("ntdll.dll")] private static extern int NtQueryInformationProcess(IntPtr handle, int infoClass, IntPtr info, int length, out int returned);
    [DllImport("advapi32.dll", SetLastError = true)] private static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
    [DllImport("advapi32.dll", SetLastError = true)] private static extern bool GetTokenInformation(IntPtr token, int infoClass, IntPtr info, int length, out int returned);
    [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)] private static extern bool ConvertSidToStringSidW(IntPtr sid, out IntPtr text);
    [DllImport("shell32.dll", SetLastError = true, CharSet = CharSet.Unicode)] private static extern IntPtr CommandLineToArgvW(string commandLine, out int count);
}
