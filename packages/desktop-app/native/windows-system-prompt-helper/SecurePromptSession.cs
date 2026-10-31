using System.Diagnostics;
using System.IO;
using System.Management;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Security.Principal;
using System.Text;
using System.Text.Json;
using System.Windows.Automation;

namespace WindowsSystemPromptHelper;

// Runs only in the enrolled guest's SYSTEM worker on WinSta0\Winlogon.
// The broker supplies enrollment and caller admission separately. No arbitrary
// window, coordinates, input text or executable is accepted by this component.
internal sealed class SecurePromptSession
{
    private sealed record Prompt(IntPtr Window, int Pid, long Birth, string Fingerprint,
        string Message, AutomationElement Allow, AutomationElement Deny);
    private sealed record Challenge(string Agent, string Session, DateTime Expires, Prompt Prompt);
    private readonly Dictionary<Guid, Challenge> challenges = new();
    private readonly int sessionId;

    internal SecurePromptSession(string hardwareId, int enrolledSessionId)
    {
        if (!SystemWorkerIdentity.IsSystemIntegrity() || !Environment.Is64BitProcess ||
            Process.GetCurrentProcess().SessionId != enrolledSessionId || enrolledSessionId < 1)
            throw Unavailable();
        using var hardware = new ManagementObjectSearcher("SELECT UUID FROM Win32_ComputerSystemProduct");
        hardware.Options.Timeout = TimeSpan.FromSeconds(3);
        using var identities = hardware.Get();
        var actual = identities.Cast<ManagementObject>().Select(row => Convert.ToString(row["UUID"])).ToArray();
        using var computer = new ManagementObjectSearcher("SELECT Manufacturer,Model FROM Win32_ComputerSystem");
        computer.Options.Timeout = TimeSpan.FromSeconds(3);
        using var computers = computer.Get();
        var virtualMachine = computers.Cast<ManagementObject>().Any(row =>
            (Convert.ToString(row["Model"]) == "Virtual Machine" && Convert.ToString(row["Manufacturer"]) == "Microsoft Corporation") ||
            (Convert.ToString(row["Model"]) == "VirtualBox" && new[] { "innotek GmbH", "Oracle Corporation" }.Contains(Convert.ToString(row["Manufacturer"]))));
        if (actual.Length != 1 || !Guid.TryParse(hardwareId, out var expected) || expected == Guid.Empty ||
            !Guid.TryParse(actual[0], out var observed) || observed != expected || !virtualMachine)
            throw Unavailable();
        sessionId = enrolledSessionId;
    }

    internal object Inspect(string agent, string session)
    {
        var prompt = Snapshot();
        if (prompt is null) return new { success = false, reason = "no_supported_prompt" };
        foreach (var id in challenges.Where(row => row.Value.Expires <= DateTime.UtcNow ||
            row.Value.Agent == agent && row.Value.Session == session).Select(row => row.Key).ToArray()) challenges.Remove(id);
        if (challenges.Count >= 64) challenges.Remove(challenges.Keys.First());
        var challenge = Guid.NewGuid();
        var expires = DateTime.UtcNow.AddSeconds(30);
        challenges.Add(challenge, new Challenge(agent, session, expires, prompt));
        return new { success = true, challenge_id = challenge, expires_at = new DateTimeOffset(expires).ToUnixTimeMilliseconds(),
            platform = "windows", kind = "windows_uac_consent", message = prompt.Message, responses = new[] { "allow_once", "deny" } };
    }

    internal object Respond(string agent, string session, Guid id, string response)
    {
        if (!challenges.Remove(id, out var challenge) || challenge.Expires <= DateTime.UtcNow ||
            challenge.Agent != agent || challenge.Session != session || response is not ("allow_once" or "deny")) throw Unavailable();
        var fresh = Snapshot();
        if (fresh is null || fresh.Fingerprint != challenge.Prompt.Fingerprint) throw Unavailable();
        var button = response == "allow_once" ? fresh.Allow : fresh.Deny;
        if (!button.TryGetCurrentPattern(InvokePattern.Pattern, out var pattern) || !button.Current.IsEnabled) throw Unavailable();
        // UIA invocation stays bound to this exact Microsoft consent control.
        // There is no global keyboard/mouse fallback on a failed invocation.
        ((InvokePattern)pattern).Invoke();
        for (var attempt = 0; attempt < 20; attempt++)
        {
            if (!IsWindow(fresh.Window)) return new { success = true, prompt_dismissed = true,
                operation_verified = false, kind = "windows_uac_consent", response };
            Thread.Sleep(100);
        }
        throw new InvalidOperationException("System prompt remained open; operation unverified.");
    }

    private Prompt? Snapshot()
    {
        try
        {
            if (!SystemWorkerIdentity.IsSystemIntegrity() || !SecureDesktopActive()) return null;
            var window = GetForegroundWindow();
            if (window == IntPtr.Zero) return null;
            GetWindowThreadProcessId(window, out var pid);
            using var process = Process.GetProcessById(checked((int)pid));
            if (process.SessionId != sessionId || !MicrosoftConsent(process)) return null;
            var root = AutomationElement.FromHandle(window);
            if (root.Current.ProcessId != process.Id) return null;
            var queue = new Queue<(AutomationElement Element, int Depth)>();
            queue.Enqueue((root, 0));
            var labels = new List<string>();
            var allow = new List<AutomationElement>();
            var deny = new List<AutomationElement>();
            var visited = 0;
            while (queue.Count > 0)
            {
                if (++visited > 256) return null;
                var (element, depth) = queue.Dequeue();
                var current = element.Current;
                if (current.IsPassword || current.ControlType == ControlType.Edit) return null; // Credential UAC is unsupported.
                if (current.ProcessId != process.Id) return null;
                if (!current.IsOffscreen)
                {
                    var name = (current.Name ?? "").Trim();
                    if (name.Length > 1024) return null;
                    if (name.Length > 0) labels.Add(name);
                    if (current.ControlType == ControlType.Button && current.IsEnabled)
                    {
                        if (name.Replace("&", "").Equals("Yes", StringComparison.OrdinalIgnoreCase)) allow.Add(element);
                        if (name.Replace("&", "").Equals("No", StringComparison.OrdinalIgnoreCase)) deny.Add(element);
                    }
                }
                if (depth >= 8) continue;
                for (var child = TreeWalker.ControlViewWalker.GetFirstChild(element); child is not null;
                    child = TreeWalker.ControlViewWalker.GetNextSibling(child))
                {
                    if (queue.Count >= 256) return null;
                    queue.Enqueue((child, depth + 1));
                }
            }
            if (allow.Count != 1 || deny.Count != 1 || !labels.Any(value =>
                value.Contains("User Account Control", StringComparison.OrdinalIgnoreCase))) return null;
            var birth = process.StartTime.ToUniversalTime().Ticks;
            var fingerprint = Convert.ToHexString(SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(new {
                pid, birth, window = window.ToInt64(), labels,
                allowId = allow[0].GetRuntimeId(), denyId = deny[0].GetRuntimeId(),
                allowBounds = allow[0].Current.BoundingRectangle.ToString(), denyBounds = deny[0].Current.BoundingRectangle.ToString()
            })));
            var message = string.Join(" ", labels.Distinct());
            return new Prompt(window, process.Id, birth, fingerprint, message[..Math.Min(message.Length, 2000)], allow[0], deny[0]);
        }
        catch { return null; }
    }

    private static bool MicrosoftConsent(Process process)
    {
        var expected = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Windows), "System32", "consent.exe");
        var executable = process.MainModule?.FileName;
        if (executable is null || !Path.GetFullPath(executable).Equals(expected, StringComparison.OrdinalIgnoreCase) ||
            (File.GetAttributes(executable) & FileAttributes.ReparsePoint) != 0) return false;
        using var certificate = new X509Certificate2(X509Certificate.CreateFromSignedFile(executable));
        if (!certificate.Subject.Contains("O=Microsoft Corporation", StringComparison.Ordinal)) return false;
        var file = new WinTrustFile { Size = (uint)Marshal.SizeOf<WinTrustFile>(), Path = executable };
        var pointer = Marshal.AllocHGlobal(Marshal.SizeOf<WinTrustFile>());
        try
        {
            Marshal.StructureToPtr(file, pointer, false);
            var data = new WinTrustData { Size = (uint)Marshal.SizeOf<WinTrustData>(), UI = 2, UnionChoice = 1,
                File = pointer, StateAction = 0, ProviderFlags = 0x1000 }; // Cache-only verification; never fetch from a prompt.
            var action = new Guid("00AAC56B-CD44-11d0-8CC2-00C04FC295EE");
            return WinVerifyTrust(new IntPtr(-1), ref action, ref data) == 0;
        }
        finally { Marshal.DestroyStructure<WinTrustFile>(pointer); Marshal.FreeHGlobal(pointer); }
    }

    private static bool SecureDesktopActive()
    {
        var input = OpenInputDesktop(0, false, 1);
        if (input == IntPtr.Zero) return false;
        try { return DesktopName(input) == "Winlogon" && DesktopName(GetThreadDesktop(GetCurrentThreadId())) == "Winlogon"; }
        finally { CloseDesktop(input); }
    }
    private static string? DesktopName(IntPtr desktop)
    {
        var name = new StringBuilder(256);
        return GetUserObjectInformation(desktop, 2, name, name.Capacity * 2, out _) ? name.ToString() : null;
    }
    private static InvalidOperationException Unavailable() => new("Secure system prompt is unavailable or changed.");

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct WinTrustFile { public uint Size; [MarshalAs(UnmanagedType.LPWStr)] public string Path; public IntPtr File, Subject; }
    [StructLayout(LayoutKind.Sequential)]
    private struct WinTrustData
    {
        public uint Size; public IntPtr Policy, Sip; public uint UI, Revocation, UnionChoice;
        public IntPtr File; public uint StateAction; public IntPtr State, Url; public uint ProviderFlags, UIContext;
        public IntPtr SignatureSettings;
    }
    [DllImport("wintrust.dll", ExactSpelling = true)] private static extern int WinVerifyTrust(IntPtr window, ref Guid action, ref WinTrustData data);
    [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
    [DllImport("user32.dll")] private static extern bool IsWindow(IntPtr window);
    [DllImport("user32.dll", SetLastError = true)] private static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);
    [DllImport("user32.dll")] private static extern bool CloseDesktop(IntPtr desktop);
    [DllImport("user32.dll")] private static extern IntPtr GetThreadDesktop(uint thread);
    [DllImport("kernel32.dll")] private static extern uint GetCurrentThreadId();
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern bool GetUserObjectInformation(IntPtr handle, int index, StringBuilder value, int length, out int needed);
}
