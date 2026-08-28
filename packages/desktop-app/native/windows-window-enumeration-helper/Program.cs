using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;

namespace WindowsWindowEnumerationHelper;

public static class Program
{
    private static readonly JsonSerializerOptions JsonOptions = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        WriteIndented = false
    };

    public static async Task Main(string[] args)
    {
        Console.InputEncoding = Encoding.UTF8;
        Console.OutputEncoding = Encoding.UTF8;

        try
        {
            var filter = await ReadFilterAsync(args);
            var windows = EnumerateWindows(filter);
            Console.WriteLine(JsonSerializer.Serialize(windows, JsonOptions));
        }
        catch
        {
            // Fail closed with empty array to avoid crashing caller
            Console.WriteLine("[]");
        }
    }

    private static async Task<WindowFilter> ReadFilterAsync(string[] args)
    {
        if (args.Length > 0 && !string.IsNullOrWhiteSpace(args[0]))
        {
            return JsonSerializer.Deserialize<WindowFilter>(args[0], JsonOptions) ?? new WindowFilter();
        }

        using var reader = new StreamReader(Console.OpenStandardInput(), Encoding.UTF8);
        var input = await reader.ReadToEndAsync();
        if (string.IsNullOrWhiteSpace(input))
        {
            return new WindowFilter();
        }

        return JsonSerializer.Deserialize<WindowFilter>(input, JsonOptions) ?? new WindowFilter();
    }

    private static List<WindowInfo> EnumerateWindows(WindowFilter filter)
    {
        var results = new List<WindowInfo>();
        var foreground = NativeMethods.GetForegroundWindow();

        NativeMethods.EnumWindows((hWnd, _) =>
        {
            if (hWnd == IntPtr.Zero)
            {
                return true;
            }

            if (!filter.IncludeOffScreen && !NativeMethods.IsWindowVisible(hWnd))
            {
                return true;
            }

            var title = GetWindowTitle(hWnd);
            if (string.IsNullOrWhiteSpace(title))
            {
                return true;
            }

            NativeMethods.GetWindowThreadProcessId(hWnd, out var pid);
            if (pid == 0)
            {
                return true;
            }

            var bounds = GetWindowBounds(hWnd);
            if (bounds.Width <= 1 || bounds.Height <= 1)
            {
                return true;
            }

            var processInfo = ResolveProcessInfo(pid, title);
            if (!MatchesFilter(processInfo, filter, title))
            {
                return true;
            }

            results.Add(new WindowInfo
            {
                Id = hWnd.ToInt64(),
                Title = title,
                AppName = processInfo.AppName,
                AppId = processInfo.AppId,
                Pid = (int)pid,
                Bounds = bounds,
                IsFrontmost = hWnd == foreground,
                IsOnScreen = NativeMethods.IsWindowVisible(hWnd)
            });

            return true;
        }, IntPtr.Zero);

        return results;
    }

    private static bool MatchesFilter(ProcessInfo info, WindowFilter filter, string title)
    {
        var filterApp = Normalize(filter.AppName);
        var filterBundle = Normalize(filter.AppId);
        if (filterApp == null && filterBundle == null)
        {
            return true;
        }

        var appNameLower = Normalize(info.AppName) ?? "";
        var appIdLower = Normalize(info.AppId) ?? "";
        var titleLower = Normalize(title) ?? "";

        if (filterBundle != null)
        {
            if (appIdLower.Contains(filterBundle) || filterBundle.Contains(appIdLower))
            {
                return true;
            }
            var filterBase = PathBasename(filterBundle);
            var appIdBase = PathBasename(appIdLower);
            if (!string.IsNullOrEmpty(filterBase) && filterBase == appIdBase)
            {
                return true;
            }
            if (!string.IsNullOrEmpty(filterBase) &&
                (appNameLower.Contains(filterBase) || titleLower.Contains(filterBase)))
            {
                return true;
            }
        }

        if (filterApp != null)
        {
            if (appNameLower.Contains(filterApp) || titleLower.Contains(filterApp))
            {
                return true;
            }
            var filterBase = PathBasename(filterApp);
            if (!string.IsNullOrEmpty(filterBase) &&
                (appNameLower.Contains(filterBase) || titleLower.Contains(filterBase) || appIdLower.Contains(filterBase)))
            {
                return true;
            }
        }

        return false;
    }

    private static string? Normalize(string? value)
    {
        if (string.IsNullOrWhiteSpace(value))
        {
            return null;
        }
        return value.Trim().ToLowerInvariant();
    }

    private static string PathBasename(string value)
    {
        var trimmed = value.Trim().Trim('"');
        var slash = Math.Max(trimmed.LastIndexOf('\\'), trimmed.LastIndexOf('/'));
        var name = slash >= 0 ? trimmed[(slash + 1)..] : trimmed;
        return name.EndsWith(".exe", StringComparison.OrdinalIgnoreCase)
            ? name[..^4]
            : name;
    }

    private static string GetWindowTitle(IntPtr hWnd)
    {
        var length = NativeMethods.GetWindowTextLengthW(hWnd);
        if (length <= 0)
        {
            return string.Empty;
        }
        var sb = new StringBuilder(length + 1);
        NativeMethods.GetWindowTextW(hWnd, sb, sb.Capacity);
        return sb.ToString().Trim();
    }

    private static WindowBounds GetWindowBounds(IntPtr hWnd)
    {
        if (NativeMethods.GetWindowRect(hWnd, out var rect))
        {
            return new WindowBounds
            {
                X = rect.Left,
                Y = rect.Top,
                Width = Math.Max(0, rect.Right - rect.Left),
                Height = Math.Max(0, rect.Bottom - rect.Top)
            };
        }
        return new WindowBounds();
    }

    private static ProcessInfo ResolveProcessInfo(uint pid, string windowTitle)
    {
        var processName = "unknown";
        string? exePath = null;
        try
        {
            using var process = Process.GetProcessById((int)pid);
            processName = process.ProcessName;
            try
            {
                exePath = process.MainModule?.FileName;
            }
            catch
            {
                exePath = null;
            }
        }
        catch
        {
            // ignore
        }

        var appName = ResolveAppName(processName, windowTitle, exePath);
        var appId = !string.IsNullOrWhiteSpace(exePath) ? exePath! : processName;

        return new ProcessInfo
        {
            AppName = appName,
            AppId = appId
        };
    }

    private static string ResolveAppName(string processName, string windowTitle, string? exePath)
    {
        var title = windowTitle?.Trim() ?? string.Empty;
        var genericTitles = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
        {
            "App",
            "Application Frame Host",
            "ApplicationFrameHost",
            "Window",
            "Program"
        };

        var titleIsGeneric = string.IsNullOrWhiteSpace(title) || genericTitles.Contains(title);
        string? fileDescription = null;
        string? productName = null;

        if (!string.IsNullOrWhiteSpace(exePath))
        {
            try
            {
                var versionInfo = FileVersionInfo.GetVersionInfo(exePath);
                fileDescription = versionInfo.FileDescription;
                productName = versionInfo.ProductName;
            }
            catch
            {
                fileDescription = null;
                productName = null;
            }
        }

        if (processName.Equals("ApplicationFrameHost", StringComparison.OrdinalIgnoreCase) && !titleIsGeneric)
        {
            return title;
        }
        if (!string.IsNullOrWhiteSpace(fileDescription))
        {
            return fileDescription.Trim();
        }
        if (!string.IsNullOrWhiteSpace(productName))
        {
            return productName.Trim();
        }
        if (processName.Equals("ApplicationFrameHost", StringComparison.OrdinalIgnoreCase) && !string.IsNullOrWhiteSpace(title))
        {
            return title;
        }
        return processName;
    }

    private sealed class WindowFilter
    {
        public string? AppId { get; set; }
        public string? AppName { get; set; }
        public bool IncludeOffScreen { get; set; }
    }

    private sealed class WindowInfo
    {
        public long Id { get; set; }
        public string Title { get; set; } = "";
        public string AppName { get; set; } = "";
        public string AppId { get; set; } = "";
        public int Pid { get; set; }
        public WindowBounds Bounds { get; set; } = new();
        public bool IsFrontmost { get; set; }
        public bool IsOnScreen { get; set; }
    }

    private sealed class WindowBounds
    {
        public int X { get; set; }
        public int Y { get; set; }
        public int Width { get; set; }
        public int Height { get; set; }
    }

    private sealed class ProcessInfo
    {
        public string AppName { get; set; } = "";
        public string AppId { get; set; } = "";
    }

    private static class NativeMethods
    {
        public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

        [DllImport("user32.dll")]
        public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);

        [DllImport("user32.dll")]
        public static extern bool IsWindowVisible(IntPtr hWnd);

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        public static extern int GetWindowTextW(IntPtr hWnd, StringBuilder lpString, int nMaxCount);

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        public static extern int GetWindowTextLengthW(IntPtr hWnd);

        [DllImport("user32.dll")]
        public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);

        [DllImport("user32.dll")]
        public static extern IntPtr GetForegroundWindow();

        [DllImport("user32.dll")]
        public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct RECT
    {
        public int Left;
        public int Top;
        public int Right;
        public int Bottom;
    }
}
