using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace WindowsInputHelper;

internal static class Program
{
    private static readonly JsonSerializerOptions JsonOptions = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        PropertyNameCaseInsensitive = true,
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
    };

    public static int Main()
    {
        Console.InputEncoding = Encoding.UTF8;
        Console.OutputEncoding = Encoding.UTF8;
        WriteJson(new HelperResponse { Type = "ready", CoordinateSystem = "physical" });

        while (true)
        {
            string? line;
            try
            {
                line = Console.ReadLine();
            }
            catch
            {
                return 0;
            }

            if (line is null)
            {
                return 0;
            }

            var trimmed = line.Trim();
            if (trimmed.Length == 0)
            {
                continue;
            }

            HelperCommand? command;
            try
            {
                command = JsonSerializer.Deserialize<HelperCommand>(trimmed, JsonOptions);
            }
            catch (Exception error)
            {
                WriteJson(new HelperResponse
                {
                    Type = "error",
                    Error = new HelperError { Message = error.Message },
                });
                continue;
            }

            if (command is null)
            {
                continue;
            }

            try
            {
                HandleCommand(command);
            }
            catch (Exception error)
            {
                WriteJson(new HelperResponse
                {
                    Type = "error",
                    RequestId = command.RequestId,
                    Error = new HelperError { Message = error.Message },
                });
            }
        }
    }

    private static void HandleCommand(HelperCommand command)
    {
        var kind = (command.Type ?? string.Empty).Trim().ToLowerInvariant();
        if (kind == "cursor")
        {
            var snapshot = Native.GetCursorSnapshot();
            WriteJson(new HelperResponse
            {
                Type = "cursor",
                RequestId = command.RequestId,
                X = snapshot.X,
                Y = snapshot.Y,
                CursorShape = snapshot.CursorShape,
            });
            return;
        }

        var action = (command.Action ?? command.Type ?? string.Empty).Trim();
        if (kind == "input" || IsInputAction(action))
        {
            DispatchInput(command, action);
            WriteJson(new HelperResponse { Type = "ack", RequestId = command.RequestId });
            return;
        }

        throw new InvalidOperationException($"Unsupported helper command: {command.Type}");
    }

    private static bool IsInputAction(string action)
    {
        return action is "move" or "mouseDown" or "mouseDrag" or "mouseUp" or "click" or "drag"
            or "scroll" or "type" or "key";
    }

    private static void DispatchInput(HelperCommand command, string action)
    {
        var normalized = action.Equals("input", StringComparison.OrdinalIgnoreCase)
            ? (command.Action ?? "move")
            : action;
        switch (normalized)
        {
            case "move":
            case "mouseDrag":
            {
                var point = RequirePoint(command);
                Native.Move(point.X, point.Y);
                return;
            }
            case "mouseDown":
            {
                var point = RequirePoint(command);
                Native.Move(point.X, point.Y);
                Native.MouseButton(command.ClickType, down: true);
                return;
            }
            case "mouseUp":
            {
                var point = RequirePoint(command);
                Native.Move(point.X, point.Y);
                Native.MouseButton(command.ClickType, down: false);
                return;
            }
            case "click":
            {
                var point = RequirePoint(command);
                Native.Click(point.X, point.Y, command.ClickType, command.HoldMs);
                return;
            }
            case "drag":
                Native.Drag(
                    command.FromX ?? command.X ?? 0,
                    command.FromY ?? command.Y ?? 0,
                    command.ToX ?? command.X ?? 0,
                    command.ToY ?? command.Y ?? 0,
                    command.ClickType
                );
                return;
            case "scroll":
                if (command.X is int scrollX && command.Y is int scrollY)
                {
                    Native.Move(scrollX, scrollY);
                }
                Native.Scroll(command.DeltaX ?? 0, command.DeltaY ?? 0);
                return;
            case "type":
                Native.TypeText(command.Text ?? string.Empty);
                return;
            case "key":
                Native.SendKey(command.Key, command.KeyEvent, command.Modifiers);
                return;
            default:
                throw new InvalidOperationException($"Unsupported input action: {normalized}");
        }
    }

    private static (int X, int Y) RequirePoint(HelperCommand command)
    {
        if (command.X is not int x || command.Y is not int y)
        {
            throw new InvalidOperationException("Input command requires x and y");
        }
        return (x, y);
    }

    private static void WriteJson(HelperResponse response)
    {
        Console.WriteLine(JsonSerializer.Serialize(response, JsonOptions));
        Console.Out.Flush();
    }
}

internal sealed class HelperCommand
{
    public string? Type { get; set; }
    public string? Action { get; set; }
    public string? RequestId { get; set; }
    public int? X { get; set; }
    public int? Y { get; set; }
    public int? FromX { get; set; }
    public int? FromY { get; set; }
    public int? ToX { get; set; }
    public int? ToY { get; set; }
    public int? DeltaX { get; set; }
    public int? DeltaY { get; set; }
    public string? ClickType { get; set; }
    public int? HoldMs { get; set; }
    public string? Text { get; set; }
    public string? Key { get; set; }
    public string? KeyEvent { get; set; }
    public HelperModifiers? Modifiers { get; set; }
}

internal sealed class HelperModifiers
{
    public bool Shift { get; set; }
    public bool Control { get; set; }
    public bool Option { get; set; }
    public bool Command { get; set; }
}

internal sealed class HelperResponse
{
    public string Type { get; set; } = "ack";
    public string? CoordinateSystem { get; set; }
    public string? RequestId { get; set; }
    public int? X { get; set; }
    public int? Y { get; set; }
    public string? CursorShape { get; set; }
    public HelperError? Error { get; set; }
}

internal sealed class HelperError
{
    public string? Message { get; set; }
}

internal static class Native
{
    private const uint InputMouse = 0;
    private const uint InputKeyboard = 1;
    private const uint MouseeventfLeftDown = 0x0002;
    private const uint MouseeventfLeftUp = 0x0004;
    private const uint MouseeventfRightDown = 0x0008;
    private const uint MouseeventfRightUp = 0x0010;
    private const uint MouseeventfWheel = 0x0800;
    private const uint MouseeventfHwheel = 0x1000;
    private const uint KeyeventfExtendedKey = 0x0001;
    private const uint KeyeventfKeyup = 0x0002;
    private const uint KeyeventfUnicode = 0x0004;
    private const ushort VkShift = 0x10;
    private const ushort VkControl = 0x11;
    private const ushort VkMenu = 0x12;
    private const ushort VkLwin = 0x5B;

    public static void Move(int x, int y)
    {
        // Capture/input packets use physical pixels, including on scaled displays.
        if (!SetPhysicalCursorPos(x, y))
        {
            throw new Win32Exception(Marshal.GetLastWin32Error(), "SetPhysicalCursorPos failed");
        }
    }

    public static void MouseButton(string? clickType, bool down)
    {
        SendMouse(ResolveButtonFlag(clickType, down));
    }

    public static void Click(int x, int y, string? clickType, int? holdMs)
    {
        var count = string.Equals(clickType, "double", StringComparison.OrdinalIgnoreCase) ? 2 : 1;
        var hold = Math.Max(0, holdMs ?? 0);
        Move(x, y);
        for (var index = 0; index < count; index += 1)
        {
            SendMouse(ResolveButtonFlag(clickType, down: true));
            if (hold > 0)
            {
                Thread.Sleep(hold);
            }
            SendMouse(ResolveButtonFlag(clickType, down: false));
            if (index < count - 1)
            {
                Thread.Sleep(70);
            }
        }
    }

    public static void Drag(int fromX, int fromY, int toX, int toY, string? clickType)
    {
        Move(fromX, fromY);
        SendMouse(ResolveButtonFlag(clickType, down: true));
        Move(toX, toY);
        SendMouse(ResolveButtonFlag(clickType, down: false));
    }

    public static void Scroll(int deltaX, int deltaY)
    {
        if (deltaY != 0)
        {
            SendMouse(MouseeventfWheel, (uint)(-deltaY * 120));
        }
        if (deltaX != 0)
        {
            SendMouse(MouseeventfHwheel, (uint)(deltaX * 120));
        }
    }

    public static void TypeText(string text)
    {
        if (string.IsNullOrEmpty(text))
        {
            return;
        }

        var inputs = new INPUT[text.Length * 2];
        var index = 0;
        foreach (var ch in text)
        {
            inputs[index++] = KeyboardInput(0, ch, KeyeventfUnicode);
            inputs[index++] = KeyboardInput(0, ch, KeyeventfUnicode | KeyeventfKeyup);
        }
        Send(inputs);
    }

    public static void SendKey(string? key, string? keyEvent, HelperModifiers? modifiers)
    {
        var virtualKey = ResolveVirtualKey(key);
        var extended = IsExtendedKey(virtualKey);
        var downFlags = extended ? KeyeventfExtendedKey : 0u;
        var upFlags = downFlags | KeyeventfKeyup;
        var eventKind = (keyEvent ?? "press").Trim().ToLowerInvariant();
        var inputs = new List<INPUT>();

        void DownModifiers()
        {
            if (modifiers?.Shift == true) inputs.Add(KeyboardInput(VkShift, 0, 0));
            if (modifiers?.Control == true) inputs.Add(KeyboardInput(VkControl, 0, 0));
            if (modifiers?.Option == true) inputs.Add(KeyboardInput(VkMenu, 0, 0));
            if (modifiers?.Command == true) inputs.Add(KeyboardInput(VkLwin, 0, 0));
        }

        void UpModifiers()
        {
            if (modifiers?.Command == true) inputs.Add(KeyboardInput(VkLwin, 0, KeyeventfKeyup));
            if (modifiers?.Option == true) inputs.Add(KeyboardInput(VkMenu, 0, KeyeventfKeyup));
            if (modifiers?.Control == true) inputs.Add(KeyboardInput(VkControl, 0, KeyeventfKeyup));
            if (modifiers?.Shift == true) inputs.Add(KeyboardInput(VkShift, 0, KeyeventfKeyup));
        }

        if (eventKind == "down")
        {
            DownModifiers();
            inputs.Add(KeyboardInput(virtualKey, 0, downFlags));
            Send(inputs.ToArray());
            return;
        }

        if (eventKind == "up")
        {
            inputs.Add(KeyboardInput(virtualKey, 0, upFlags));
            UpModifiers();
            Send(inputs.ToArray());
            return;
        }

        DownModifiers();
        inputs.Add(KeyboardInput(virtualKey, 0, downFlags));
        inputs.Add(KeyboardInput(virtualKey, 0, upFlags));
        UpModifiers();
        Send(inputs.ToArray());
    }

    public static (int X, int Y, string CursorShape) GetCursorSnapshot()
    {
        if (!GetPhysicalCursorPos(out var point))
        {
            throw new Win32Exception(Marshal.GetLastWin32Error(), "GetPhysicalCursorPos failed");
        }
        var info = new CURSORINFO { cbSize = Marshal.SizeOf<CURSORINFO>() };
        if (GetCursorInfo(ref info) && info.hCursor != IntPtr.Zero)
        {
            foreach (var (id, shape) in SystemCursors)
            {
                if (LoadCursorW(IntPtr.Zero, (IntPtr)id) == info.hCursor)
                    return (point.X, point.Y, shape);
            }
        }
        return (point.X, point.Y, "default");
    }

    // Shared system handles belong to Windows. Match the desktop fallback's
    // cursor names and leave application-defined cursors at the default.
    private static readonly (int Id, string Shape)[] SystemCursors =
    {
        (32512, "default"), (32513, "text"), (32514, "default"), (32515, "crosshair"),
        (32642, "nwse-resize"), (32643, "nesw-resize"),
        (32644, "ew-resize"), (32645, "ns-resize"), (32646, "move"),
        (32648, "not-allowed"), (32649, "pointer"), (32651, "pointer"),
    };

    private static uint ResolveButtonFlag(string? clickType, bool down)
    {
        var right = string.Equals(clickType, "right", StringComparison.OrdinalIgnoreCase);
        if (right)
        {
            return down ? MouseeventfRightDown : MouseeventfRightUp;
        }
        return down ? MouseeventfLeftDown : MouseeventfLeftUp;
    }

    private static ushort ResolveVirtualKey(string? key)
    {
        var normalized = (key ?? string.Empty).Trim().ToLowerInvariant();
        if (normalized.Length == 1)
        {
            var ch = normalized[0];
            if (ch is >= 'a' and <= 'z') return (ushort)(ch - 'a' + 0x41);
            if (ch is >= '0' and <= '9') return ch;
        }

        return normalized switch
        {
            "enter" or "return" => 0x0D,
            "escape" or "esc" => 0x1B,
            "backspace" => 0x08,
            "delete" => 0x2E,
            "tab" => 0x09,
            "space" or " " => 0x20,
            "up" or "arrowup" => 0x26,
            "down" or "arrowdown" => 0x28,
            "left" or "arrowleft" => 0x25,
            "right" or "arrowright" => 0x27,
            "home" => 0x24,
            "end" => 0x23,
            "pageup" => 0x21,
            "pagedown" => 0x22,
            "shift" => VkShift,
            "control" or "ctrl" => VkControl,
            "alt" or "option" => VkMenu,
            "command" or "meta" or "win" => VkLwin,
            _ when normalized.StartsWith('f') && ushort.TryParse(normalized[1..], out var fn) && fn is >= 1 and <= 24
                => (ushort)(0x6F + fn),
            _ => throw new InvalidOperationException($"Unsupported key: {key}"),
        };
    }

    private static bool IsExtendedKey(ushort virtualKey)
    {
        return virtualKey is 0x21 or 0x22 or 0x23 or 0x24 or 0x25 or 0x26 or 0x27 or 0x28 or 0x2D or 0x2E or 0x5B;
    }

    private static INPUT KeyboardInput(ushort virtualKey, ushort scan, uint flags)
    {
        return new INPUT
        {
            type = InputKeyboard,
            data = new INPUTUNION
            {
                ki = new KEYBDINPUT
                {
                    wVk = virtualKey,
                    wScan = scan,
                    dwFlags = flags,
                    time = 0,
                    dwExtraInfo = UIntPtr.Zero,
                },
            },
        };
    }

    private static void SendMouse(uint flags, uint mouseData = 0)
    {
        var input = new INPUT
        {
            type = InputMouse,
            data = new INPUTUNION
            {
                mi = new MOUSEINPUT
                {
                    dx = 0,
                    dy = 0,
                    mouseData = mouseData,
                    dwFlags = flags,
                    time = 0,
                    dwExtraInfo = UIntPtr.Zero,
                },
            },
        };
        Send(new[] { input });
    }

    private static void Send(INPUT[] inputs)
    {
        var sent = SendInput((uint)inputs.Length, inputs, Marshal.SizeOf<INPUT>());
        if (sent != inputs.Length)
        {
            throw new Win32Exception(Marshal.GetLastWin32Error(), "SendInput failed");
        }
    }

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool SetPhysicalCursorPos(int X, int Y);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool GetPhysicalCursorPos(out POINT lpPoint);

    [StructLayout(LayoutKind.Sequential)]
    private struct CURSORINFO
    {
        public int cbSize;
        public uint flags;
        public IntPtr hCursor;
        public POINT ptScreenPos;
    }

    [DllImport("user32.dll")]
    private static extern bool GetCursorInfo(ref CURSORINFO info);

    [DllImport("user32.dll", ExactSpelling = true)]
    private static extern IntPtr LoadCursorW(IntPtr instance, IntPtr cursorId);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);

    [StructLayout(LayoutKind.Sequential)]
    private struct POINT
    {
        public int X;
        public int Y;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct MOUSEINPUT
    {
        public int dx;
        public int dy;
        public uint mouseData;
        public uint dwFlags;
        public uint time;
        public UIntPtr dwExtraInfo;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct KEYBDINPUT
    {
        public ushort wVk;
        public ushort wScan;
        public uint dwFlags;
        public uint time;
        public UIntPtr dwExtraInfo;
    }

    [StructLayout(LayoutKind.Explicit)]
    private struct INPUTUNION
    {
        [FieldOffset(0)] public MOUSEINPUT mi;
        [FieldOffset(0)] public KEYBDINPUT ki;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct INPUT
    {
        public uint type;
        public INPUTUNION data;
    }
}
