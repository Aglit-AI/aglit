using System.Diagnostics;
using System.Drawing;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace WindowsCameraCaptureHelper;

public static class Program
{
    private static readonly JsonSerializerOptions JsonOptions = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        WriteIndented = false
    };

    private static readonly Regex VideoDeviceRegex =
        new("\"(?<name>[^\"]+)\"\\s*\\(video\\)", RegexOptions.Compiled | RegexOptions.IgnoreCase);

    public static async Task Main()
    {
        Console.InputEncoding = System.Text.Encoding.UTF8;
        Console.OutputEncoding = System.Text.Encoding.UTF8;

        var helper = new CameraCaptureHelper();

        string? line;
        while ((line = Console.ReadLine()) != null)
        {
            if (string.IsNullOrWhiteSpace(line))
            {
                continue;
            }

            try
            {
                var raw = JsonSerializer.Deserialize<CameraCommand>(line, JsonOptions);
                if (raw == null)
                {
                    WriteError("Failed to parse command", null);
                    continue;
                }

                switch (raw.Type)
                {
                    case "list":
                        await helper.HandleList(raw);
                        break;
                    case "start":
                        await helper.HandleStart(raw);
                        break;
                    case "stop":
                        await helper.HandleStop(raw);
                        break;
                    default:
                        WriteError($"Unknown command type: {raw.Type}", raw.RequestId);
                        break;
                }
            }
            catch (Exception ex)
            {
                WriteError(ex.Message, null);
            }
        }
    }

    private static void WriteSuccess<T>(SuccessResponse<T> response)
    {
        Console.WriteLine(JsonSerializer.Serialize(response, JsonOptions));
    }

    private static void WriteError(string message, string? requestId)
    {
        var response = new ErrorResponse(requestId, message);
        Console.WriteLine(JsonSerializer.Serialize(response, JsonOptions));
    }

    private sealed class CameraCaptureHelper
    {
        private readonly Dictionary<string, CameraSession> _sessions = new();

        public async Task HandleList(CameraCommand command)
        {
            try
            {
                var devices = await ListDevices();
                var response = new SuccessResponse<ListResponse>(
                    command.RequestId,
                    new ListResponse
                    {
                        Devices = devices.Select(name => new CameraDevice
                        {
                            Id = name,
                            Name = name,
                            Position = "unknown",
                            IsConnected = true,
                            IsSuspended = false
                        }).ToList()
                    },
                    null
                );
                WriteSuccess(response);
            }
            catch (Exception ex)
            {
                WriteError(ex.Message, command.RequestId);
            }
        }

        public async Task HandleStart(CameraCommand command)
        {
            try
            {
                if (string.IsNullOrWhiteSpace(command.OutputDir))
                {
                    throw new InvalidOperationException("outputDir is required");
                }

                Directory.CreateDirectory(command.OutputDir);

                var devices = await ListDevices();
                if (devices.Count == 0)
                {
                    throw new InvalidOperationException("No camera devices available");
                }

                var deviceId = string.IsNullOrWhiteSpace(command.DeviceId)
                    ? devices[0]
                    : command.DeviceId!;

                if (!devices.Contains(deviceId))
                {
                    throw new InvalidOperationException($"Camera device not found: {deviceId}");
                }

                var streamId = string.IsNullOrWhiteSpace(command.StreamId)
                    ? Guid.NewGuid().ToString()
                    : command.StreamId!;

                if (_sessions.TryGetValue(streamId, out var existing))
                {
                    existing.Stop();
                    _sessions.Remove(streamId);
                }

                var fps = command.Fps.GetValueOrDefault(5);

                var session = new CameraSession(
                    streamId,
                    deviceId,
                    fps,
                    command.Width,
                    command.Height,
                    command.OutputDir!,
                    evt => WriteFrame(evt)
                );

                _sessions[streamId] = session;
                session.Start();

                var response = new SuccessResponse<StartResponse>(
                    command.RequestId,
                    new StartResponse
                    {
                        StreamId = streamId,
                        DeviceId = deviceId,
                        Fps = fps,
                        Width = command.Width,
                        Height = command.Height,
                        OutputDir = command.OutputDir!
                    },
                    null
                );
                WriteSuccess(response);
            }
            catch (Exception ex)
            {
                WriteError(ex.Message, command.RequestId);
            }
        }

        public Task HandleStop(CameraCommand command)
        {
            if (string.IsNullOrWhiteSpace(command.StreamId))
            {
                WriteError("streamId is required", command.RequestId);
                return Task.CompletedTask;
            }

            var streamId = command.StreamId!;
            var stopped = false;
            if (_sessions.TryGetValue(streamId, out var session))
            {
                session.Stop();
                _sessions.Remove(streamId);
                stopped = true;
            }

            var response = new SuccessResponse<StopResponse>(
                command.RequestId,
                new StopResponse { StreamId = streamId, Stopped = stopped },
                stopped ? null : "Stream not found"
            );
            WriteSuccess(response);
            return Task.CompletedTask;
        }

        private static async Task<List<string>> ListDevices()
        {
            var output = await RunCommand("ffmpeg", "-list_devices true -f dshow -i dummy");
            var matches = VideoDeviceRegex.Matches(output);
            var result = new List<string>();
            foreach (Match match in matches)
            {
                var name = match.Groups["name"].Value?.Trim();
                if (!string.IsNullOrWhiteSpace(name) && !result.Contains(name))
                {
                    result.Add(name);
                }
            }
            return result;
        }

        private static async Task<string> RunCommand(string fileName, string arguments)
        {
            var psi = new ProcessStartInfo(fileName, arguments)
            {
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                UseShellExecute = false,
                CreateNoWindow = true
            };

            using var process = Process.Start(psi);
            if (process == null)
            {
                throw new InvalidOperationException("Failed to start ffmpeg");
            }

            var stdoutTask = process.StandardOutput.ReadToEndAsync();
            var stderrTask = process.StandardError.ReadToEndAsync();
            await Task.WhenAll(stdoutTask, stderrTask);
            await process.WaitForExitAsync();

            return $"{stdoutTask.Result}\n{stderrTask.Result}";
        }

        private static void WriteFrame(FrameEvent frame)
        {
            Console.WriteLine(JsonSerializer.Serialize(frame, JsonOptions));
        }
    }

    private sealed class CameraSession
    {
        private readonly string _streamId;
        private readonly string _deviceId;
        private readonly int _fps;
        private readonly int? _width;
        private readonly int? _height;
        private readonly string _outputDir;
        private readonly Action<FrameEvent> _onFrame;
        private readonly HashSet<string> _seenFiles = new(StringComparer.OrdinalIgnoreCase);
        private FileSystemWatcher? _watcher;
        private Process? _process;

        public CameraSession(
            string streamId,
            string deviceId,
            int fps,
            int? width,
            int? height,
            string outputDir,
            Action<FrameEvent> onFrame)
        {
            _streamId = streamId;
            _deviceId = deviceId;
            _fps = Math.Clamp(fps, 1, 30);
            _width = width;
            _height = height;
            _outputDir = outputDir;
            _onFrame = onFrame;
        }

        public void Start()
        {
            var outputPattern = Path.Combine(_outputDir, "frame-%08d.jpg");
            var scalePart = _width.HasValue && _height.HasValue ? $",scale={_width}:{_height}" : string.Empty;
            var vf = $"fps={_fps}{scalePart}";

            var args = $"-y -f dshow -i \"video={_deviceId}\" -vf \"{vf}\" -q:v 5 \"{outputPattern}\"";
            var psi = new ProcessStartInfo("ffmpeg", args)
            {
                RedirectStandardError = true,
                RedirectStandardOutput = true,
                UseShellExecute = false,
                CreateNoWindow = true
            };

            _process = Process.Start(psi);

            _watcher = new FileSystemWatcher(_outputDir, "frame-*.jpg")
            {
                NotifyFilter = NotifyFilters.FileName | NotifyFilters.LastWrite | NotifyFilters.Size
            };
            _watcher.Created += (_, argsWatcher) => TryEmitFrame(argsWatcher.FullPath);
            _watcher.Changed += (_, argsWatcher) => TryEmitFrame(argsWatcher.FullPath);
            _watcher.EnableRaisingEvents = true;
        }

        public void Stop()
        {
            try
            {
                _watcher?.Dispose();
            }
            catch
            {
                // ignore
            }

            _watcher = null;

            try
            {
                if (_process != null && !_process.HasExited)
                {
                    _process.Kill(true);
                }
            }
            catch
            {
                // ignore
            }

            _process?.Dispose();
            _process = null;
        }

        private void TryEmitFrame(string path)
        {
            var fileName = Path.GetFileName(path);
            if (string.IsNullOrWhiteSpace(fileName) || _seenFiles.Contains(fileName))
            {
                return;
            }

            var size = TryReadImageSize(path);
            if (size == null)
            {
                return;
            }

            _seenFiles.Add(fileName);

            var timestamp = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            var frame = new FrameEvent
            {
                StreamId = _streamId,
                Path = path,
                Width = size.Value.width,
                Height = size.Value.height,
                Timestamp = timestamp
            };
            _onFrame(frame);
        }

        private (int width, int height)? TryReadImageSize(string path)
        {
            for (var attempt = 0; attempt < 5; attempt++)
            {
                try
                {
                    using var stream = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite);
                    using var image = Image.FromStream(stream, false, false);
                    if (image.Width > 0 && image.Height > 0)
                    {
                        return (image.Width, image.Height);
                    }
                }
                catch
                {
                    Thread.Sleep(120);
                }
            }
            return null;
        }
    }

    private sealed record CameraCommand
    {
        public string Type { get; init; } = "";
        public string? RequestId { get; init; }
        public string? StreamId { get; init; }
        public string? DeviceId { get; init; }
        public int? Fps { get; init; }
        public int? Width { get; init; }
        public int? Height { get; init; }
        public string? OutputDir { get; init; }
    }

    private sealed record CameraDevice
    {
        public string Id { get; init; } = "";
        public string Name { get; init; } = "";
        public string Position { get; init; } = "unknown";
        public bool IsConnected { get; init; } = true;
        public bool IsSuspended { get; init; }
    }

    private sealed record ListResponse
    {
        public List<CameraDevice> Devices { get; init; } = new();
    }

    private sealed record StartResponse
    {
        public string StreamId { get; init; } = "";
        public string DeviceId { get; init; } = "";
        public int Fps { get; init; }
        public int? Width { get; init; }
        public int? Height { get; init; }
        public string OutputDir { get; init; } = "";
    }

    private sealed record StopResponse
    {
        public string StreamId { get; init; } = "";
        public bool Stopped { get; init; }
    }

    private sealed record SuccessResponse<T>(string? RequestId, T? Data, string? Message)
    {
        public string Type { get; } = "success";
    }

    private sealed record ErrorResponse(string? RequestId, string Error)
    {
        public string Type { get; } = "error";
    }

    private sealed record FrameEvent
    {
        public string Type { get; } = "frame";
        public string StreamId { get; init; } = "";
        public string Path { get; init; } = "";
        public int Width { get; init; }
        public int Height { get; init; }
        public long Timestamp { get; init; }
    }
}
