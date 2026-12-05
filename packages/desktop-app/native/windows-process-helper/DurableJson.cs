using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Text.Json;
using Microsoft.Win32.SafeHandles;

internal static class DurableJson
{
    // Keep the request bound aligned with native-mcp-durable-json-limits.ts.
    private const int MaxBytes = 8 * 1024 * 1024;
    private const uint MoveReplaceExisting = 0x1;
    private const uint MoveWriteThrough = 0x8;

    internal static string Commit(string json)
    {
        using var document = JsonDocument.Parse(json);
        var fields = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (var field in document.RootElement.EnumerateObject())
        {
            if (field.Name is not ("source" or "target" or "beforeSource" or "beforeTarget" or "nonce" or "payload" or "priorHash") ||
                field.Value.ValueKind != JsonValueKind.String || !fields.TryAdd(field.Name, field.Value.GetString()!))
                throw new IOException("Unknown replacement input");
        }

        var source = fields["source"];
        var target = fields["target"];
        var nonce = fields["nonce"];
        var beforeSource = fields.GetValueOrDefault("beforeSource");
        var beforeTarget = fields.GetValueOrDefault("beforeTarget");
        var priorHash = fields.GetValueOrDefault("priorHash");
        if (!Guid.TryParseExact(nonce, "D", out _) || (beforeSource == null) != (beforeTarget == null) ||
            (beforeSource == null) != (priorHash == null))
            throw new IOException("Invalid replacement evidence");

        ValidateDirectoryChain(target);
        ValidateDirectoryChain(source);
        if (beforeSource != null) ValidateDirectoryChain(beforeSource);
        if (beforeTarget != null) ValidateDirectoryChain(beforeTarget);
        RequireSameDirectory(source, target);
        if (beforeSource != null)
        {
            RequireSameDirectory(beforeSource, target);
            RequireSameDirectory(beforeTarget!, target);
        }

        var next = Convert.FromBase64String(fields["payload"]);
        if (next.Length > MaxBytes) throw new IOException("Oversize metadata");

        byte[]? prior = null;
        FileSecurity? security = null;
        if (File.Exists(target))
        {
            RejectReparsePoint(target);
            using (var original = new FileStream(target, FileMode.Open, FileAccess.Read, FileShare.Read))
            {
                if (original.Length > MaxBytes) throw new IOException("Oversize prior metadata");
                prior = new byte[checked((int)original.Length)];
                original.ReadExactly(prior);
            }
            var hash = Convert.ToHexString(SHA256.HashData(prior)).ToLowerInvariant();
            if (!String.Equals(hash, priorHash, StringComparison.Ordinal)) throw new IOException("Prior metadata changed");
            security = new FileInfo(target).GetAccessControl(AccessControlSections.Access);
        }
        else if (priorHash != null) throw new IOException("Prior metadata disappeared");

        if (prior != null) Stage(beforeSource!, prior, security);
        Stage(source, next, security);
        if (beforeSource != null) Replace(beforeSource, beforeTarget!);
        Replace(source, target);
        return nonce;
    }

    private static void ValidateDirectoryChain(string file)
    {
        var full = Path.GetFullPath(file);
        var root = Path.GetPathRoot(full) ?? throw new IOException("Unknown replacement root");
        var drive = new DriveInfo(root);
        if (root.StartsWith(@"\\", StringComparison.Ordinal) || drive.DriveType != DriveType.Fixed ||
            !String.Equals(drive.DriveFormat, "NTFS", StringComparison.OrdinalIgnoreCase))
            throw new IOException("Unsupported replacement filesystem");

        var directory = Path.GetDirectoryName(full);
        for (var depth = 0; depth < 256 && directory != null; depth++)
        {
            const FileAttributes mask = FileAttributes.Directory | FileAttributes.ReparsePoint;
            if ((File.GetAttributes(directory) & mask) != FileAttributes.Directory)
                throw new IOException("Reparse replacement ancestor refused");
            if (String.Equals(directory, root, StringComparison.OrdinalIgnoreCase)) return;
            directory = Path.GetDirectoryName(directory);
        }
        throw new IOException("Unknown replacement ancestor");
    }

    private static void RequireSameDirectory(string source, string target)
    {
        if (!String.Equals(Path.GetDirectoryName(Path.GetFullPath(source)),
            Path.GetDirectoryName(Path.GetFullPath(target)), StringComparison.OrdinalIgnoreCase))
            throw new IOException("Replacement must stay in the same directory");
    }

    private static void RejectReparsePoint(string file)
    {
        if ((File.GetAttributes(file) & FileAttributes.ReparsePoint) != 0)
            throw new IOException("Reparse replacement refused");
    }

    private static void Stage(string file, byte[] contents, FileSecurity? originalSecurity)
    {
        // Install the original DACL before writing any data to the sibling.
        using (var empty = new FileStream(file, FileMode.CreateNew, FileAccess.Write, FileShare.None)) {}
        if (originalSecurity != null)
        {
            var security = new FileSecurity();
            security.SetSecurityDescriptorBinaryForm(originalSecurity.GetSecurityDescriptorBinaryForm(), AccessControlSections.Access);
            new FileInfo(file).SetAccessControl(security);
        }
        using var staged = new FileStream(file, FileMode.Open, FileAccess.Write, FileShare.None, 4096, FileOptions.WriteThrough);
        staged.Write(contents);
        staged.Flush(flushToDisk: true);
    }

    private static void Replace(string source, string target)
    {
        ValidateDirectoryChain(source);
        ValidateDirectoryChain(target);
        RejectReparsePoint(source);
        if (File.Exists(target)) RejectReparsePoint(target);

        // FileStream stages long paths, but the Win32 calls need an extended path.
        // Resolve it only after checking the original, local NTFS paths.
        var nativeSource = @"\\?\" + Path.GetFullPath(source);
        var nativeTarget = @"\\?\" + Path.GetFullPath(target);
        using (var handle = CreateFileW(nativeSource, 0x40000000, 1, IntPtr.Zero, 3, 0x80000000, IntPtr.Zero))
        {
            if (handle.IsInvalid || !FlushFileBuffers(handle))
                throw new Win32Exception(Marshal.GetLastWin32Error());
        }

        ValidateDirectoryChain(source);
        ValidateDirectoryChain(target);
        RejectReparsePoint(source);
        if (File.Exists(target)) RejectReparsePoint(target);
        if (!MoveFileExW(nativeSource, nativeTarget, MoveReplaceExisting | MoveWriteThrough))
            throw new Win32Exception(Marshal.GetLastWin32Error());
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
    private static extern SafeFileHandle CreateFileW(string name, uint access, uint share, IntPtr security,
        uint disposition, uint flags, IntPtr template);

    [DllImport("kernel32.dll", ExactSpelling = true, SetLastError = true)]
    private static extern bool FlushFileBuffers(SafeFileHandle handle);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
    private static extern bool MoveFileExW(string source, string target, uint flags);
}
