using System.Diagnostics;
using System.IO;
using System.IO.Pipes;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Text.RegularExpressions;
using Microsoft.Win32.SafeHandles;

namespace WindowsSystemPromptHelper;

internal sealed record EnrolledPromptScope(Guid InstallationId, string GuestSid, string GuestHardwareId, int SessionId);

internal sealed class PromptRequest
{
    public int Version { get; set; }
    public string? Action { get; set; }
    public string? EmployeeId { get; set; }
    public string? SessionId { get; set; }
    public Guid? ChallengeId { get; set; }
    public string? Response { get; set; }
}

// The session supervisor must first admit a protected original enrollment and
// launch this worker as SYSTEM on WinSta0\Winlogon in that same user's session.
// The pipe grants only that enrolled SID, rejects remote clients, and checks the
// client's actual SID/session before decoding any action.
internal sealed class PromptPipeServer
{
    private static readonly JsonSerializerOptions Json = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        UnmappedMemberHandling = JsonUnmappedMemberHandling.Disallow,
        MaxDepth = 8
    };
    private readonly EnrolledPromptScope scope;
    private readonly SecurePromptSession prompts;

    internal PromptPipeServer(EnrolledPromptScope scope)
    {
        _ = new SecurityIdentifier(scope.GuestSid);
        if (scope.InstallationId == Guid.Empty || !scope.GuestSid.StartsWith("S-1-5-21-", StringComparison.Ordinal))
            throw new InvalidOperationException("Original enrolled guest account required.");
        this.scope = scope;
        prompts = new SecurePromptSession(scope.GuestHardwareId, scope.SessionId);
    }

    internal static string PipeName(EnrolledPromptScope scope) => $"aglit-system-prompts-{scope.InstallationId:D}-{scope.SessionId}";

    internal async Task Serve(CancellationToken lifetime)
    {
        while (!lifetime.IsCancellationRequested)
        {
            using var pipe = CreatePipe(PipeName(scope), scope.GuestSid);
            await pipe.WaitForConnectionAsync(lifetime);
            using var requestLifetime = CancellationTokenSource.CreateLinkedTokenSource(lifetime);
            requestLifetime.CancelAfter(TimeSpan.FromSeconds(5));
            try
            {
                string? caller = null;
                pipe.RunAsClient(() => { using var identity = WindowsIdentity.GetCurrent(); caller = identity.User?.Value; });
                if (caller != scope.GuestSid || !GetNamedPipeClientSessionId(pipe.SafePipeHandle, out var clientSession) ||
                    clientSession != scope.SessionId) throw new InvalidOperationException("Enrolled local guest caller required.");
                var bytes = new List<byte>();
                var next = new byte[1];
                while (true)
                {
                    if (await pipe.ReadAsync(next.AsMemory(), requestLifetime.Token) != 1) throw new IOException();
                    if (next[0] == (byte)'\n') break;
                    if (bytes.Count >= 8192) throw new IOException();
                    bytes.Add(next[0]);
                }
                var request = JsonSerializer.Deserialize<PromptRequest>(bytes.ToArray(), Json) ?? throw new IOException();
                if (request.Version != 1 || !ValidContext(request.EmployeeId) || !ValidContext(request.SessionId)) throw new IOException();
                object reply;
                if (request.Action == "inspect_system_prompt" && request.ChallengeId is null && request.Response is null)
                    reply = prompts.Inspect(request.EmployeeId!, request.SessionId!);
                else if (request.Action == "respond_system_prompt" && request.ChallengeId is Guid challenge &&
                    request.Response is "allow_once" or "deny")
                    reply = prompts.Respond(request.EmployeeId!, request.SessionId!, challenge, request.Response);
                else throw new IOException();
                var output = JsonSerializer.SerializeToUtf8Bytes(reply, Json);
                await pipe.WriteAsync(output.AsMemory(), requestLifetime.Token);
                await pipe.WriteAsync(new byte[] { (byte)'\n' }, requestLifetime.Token);
                await pipe.FlushAsync(requestLifetime.Token);
            }
            catch (OperationCanceledException) when (lifetime.IsCancellationRequested) { throw; }
            catch
            {
                // A disconnected response can have an unknown outcome. Never
                // replay an invocation or disclose OS/credential diagnostics.
                try
                {
                    using var errorDeadline = CancellationTokenSource.CreateLinkedTokenSource(lifetime);
                    errorDeadline.CancelAfter(TimeSpan.FromSeconds(1));
                    await pipe.WriteAsync(Encoding.UTF8.GetBytes("{\"success\":false,\"reason\":\"system_prompt_unavailable_or_changed\"}\n"), errorDeadline.Token);
                }
                catch { }
            }
        }
    }

    private static bool ValidContext(string? value) => value is not null &&
        Regex.IsMatch(value, "\\A[A-Za-z0-9._:-]{1,128}\\z", RegexOptions.CultureInvariant);

    private static NamedPipeServerStream CreatePipe(string name, string sid)
    {
        if (!SystemWorkerIdentity.IsSystemIntegrity()) throw new InvalidOperationException("SYSTEM worker required.");
        var descriptor = IntPtr.Zero;
        try
        {
            if (!ConvertStringSecurityDescriptorToSecurityDescriptor($"D:P(A;;GA;;;SY)(A;;GRGW;;;{sid})", 1, out descriptor, out _))
                throw new IOException();
            var security = new SecurityAttributes { Length = Marshal.SizeOf<SecurityAttributes>(), Descriptor = descriptor, Inherit = false };
            // DUPLEX | OVERLAPPED | FIRST_PIPE_INSTANCE; MESSAGE | READMODE_MESSAGE
            // | REJECT_REMOTE_CLIENTS. The first-instance guard refuses a stale
            // or competing listener rather than joining its transport.
            var handle = CreateNamedPipe("\\\\.\\pipe\\" + name, 0x40080003, 0x0e, 1, 8192, 8192, 1000, ref security);
            if (handle.IsInvalid) { handle.Dispose(); throw new IOException(); }
            try { return new NamedPipeServerStream(PipeDirection.InOut, true, false, handle); }
            catch { handle.Dispose(); throw; }
        }
        finally { if (descriptor != IntPtr.Zero) LocalFree(descriptor); }
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct SecurityAttributes { public int Length; public IntPtr Descriptor; [MarshalAs(UnmanagedType.Bool)] public bool Inherit; }
    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool ConvertStringSecurityDescriptorToSecurityDescriptor(string text, uint revision, out IntPtr descriptor, out uint size);
    [DllImport("kernel32.dll")] private static extern IntPtr LocalFree(IntPtr value);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern SafePipeHandle CreateNamedPipe(string name, uint openMode, uint pipeMode, uint instances,
        uint outBuffer, uint inBuffer, uint timeout, ref SecurityAttributes security);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GetNamedPipeClientSessionId(SafePipeHandle pipe, out uint session);
}
