using System.Text.Json;
using NAudio.CoreAudioApi;
using NAudio.Wave;
using NAudio.Wave.SampleProviders;

namespace WindowsAudioCaptureHelper;

public static class Program
{
    private static readonly JsonSerializerOptions JsonOptions = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        WriteIndented = false
    };

    public static async Task Main()
    {
        Console.InputEncoding = System.Text.Encoding.UTF8;
        Console.OutputEncoding = System.Text.Encoding.UTF8;

        var session = new AudioCaptureSession();
        string? line;

        while ((line = Console.ReadLine()) != null)
        {
            if (string.IsNullOrWhiteSpace(line))
            {
                continue;
            }

            line = line.TrimStart('\uFEFF');

            try
            {
                var raw = JsonSerializer.Deserialize<RawCommand>(line, JsonOptions);
                if (raw == null || string.IsNullOrWhiteSpace(raw.RequestId))
                {
                    WriteError("Invalid command: missing requestId", raw?.RequestId ?? "unknown");
                    continue;
                }

                switch (raw.Type)
                {
                    case "start":
                    {
                        var command = JsonSerializer.Deserialize<StartCommand>(line, JsonOptions);
                        if (command == null)
                        {
                            WriteError("Invalid start command", raw.RequestId);
                            break;
                        }

                        await session.StartAsync(command);
                        break;
                    }
                    case "stop":
                    {
                        var command = JsonSerializer.Deserialize<StopCommand>(line, JsonOptions);
                        if (command == null)
                        {
                            WriteError("Invalid stop command", raw.RequestId);
                            break;
                        }

                        await session.StopAsync(command.RequestId);
                        break;
                    }
                    case "status":
                    {
                        session.WriteStatus(raw.RequestId);
                        break;
                    }
                    default:
                        WriteError($"Unknown command type: {raw.Type}", raw.RequestId);
                        break;
                }
            }
            catch (Exception ex)
            {
                WriteError(ex.Message, "unknown");
            }
        }
    }

    private static void WriteSuccess(string requestId, string message, ResponseData? data)
    {
        var response = new SuccessResponse(requestId, message, data);
        Console.WriteLine(JsonSerializer.Serialize(response, JsonOptions));
    }

    private static void WriteError(string message, string requestId)
    {
        var response = new ErrorResponse(requestId, message);
        Console.WriteLine(JsonSerializer.Serialize(response, JsonOptions));
    }

    private sealed class AudioCaptureSession
    {
        private WasapiLoopbackCapture? _systemCapture;
        private WasapiCapture? _micCapture;
        private WaveFileWriter? _systemWriter;
        private WaveFileWriter? _micWriter;
        private DateTime _startTime;
        private string? _outputPath;
        private string? _systemPath;
        private string? _micPath;
        private bool _captureSpeaker;
        private bool _captureMicrophone;
        private CancellationTokenSource? _autoStopCts;
        private bool _isRecording;

        public async Task StartAsync(StartCommand command)
        {
            if (_isRecording)
            {
                WriteError("Already recording", command.RequestId);
                return;
            }

            _captureSpeaker = command.CaptureSpeaker ?? true;
            _captureMicrophone = command.CaptureMicrophone ?? false;

            if (!_captureSpeaker && !_captureMicrophone)
            {
                WriteError("Must capture microphone or speaker audio", command.RequestId);
                return;
            }

            _outputPath = command.OutputPath;
            Directory.CreateDirectory(Path.GetDirectoryName(_outputPath) ?? ".");

            if (_captureSpeaker && _captureMicrophone)
            {
                _systemPath = DeriveSiblingPath(_outputPath, "-system");
                _micPath = DeriveSiblingPath(_outputPath, "-mic");
            }
            else if (_captureSpeaker)
            {
                _systemPath = _outputPath;
                _micPath = null;
            }
            else
            {
                _systemPath = null;
                _micPath = _outputPath;
            }

            if (_captureSpeaker)
            {
                _systemCapture = new WasapiLoopbackCapture();
                _systemWriter = new WaveFileWriter(_systemPath!, _systemCapture.WaveFormat);
                _systemCapture.DataAvailable += (_, args) =>
                {
                    _systemWriter?.Write(args.Buffer, 0, args.BytesRecorded);
                    _systemWriter?.Flush();
                };
                _systemCapture.RecordingStopped += (_, _) =>
                {
                    _systemWriter?.Dispose();
                    _systemWriter = null;
                };
                _systemCapture.StartRecording();
            }

            if (_captureMicrophone)
            {
                var device = GetDefaultCaptureDevice();
                _micCapture = device != null ? new WasapiCapture(device) : new WasapiCapture();
                _micWriter = new WaveFileWriter(_micPath!, _micCapture.WaveFormat);
                _micCapture.DataAvailable += (_, args) =>
                {
                    _micWriter?.Write(args.Buffer, 0, args.BytesRecorded);
                    _micWriter?.Flush();
                };
                _micCapture.RecordingStopped += (_, _) =>
                {
                    _micWriter?.Dispose();
                    _micWriter = null;
                };
                _micCapture.StartRecording();
            }

            _startTime = DateTime.UtcNow;
            _isRecording = true;

            WriteSuccess(command.RequestId, "Recording started", new ResponseData
            {
                OutputPath = ResolvePreferredOutputPath(),
                SystemPath = _systemPath,
                MicPath = _micPath,
                IsRecording = true
            });

            if (command.DurationSeconds is > 0)
            {
                _autoStopCts = new CancellationTokenSource();
                _ = AutoStopAsync(command.RequestId, command.DurationSeconds.Value, _autoStopCts.Token);
            }
        }

        public async Task StopAsync(string requestId)
        {
            if (!_isRecording)
            {
                WriteError("Not currently recording", requestId);
                return;
            }

            _autoStopCts?.Cancel();
            _autoStopCts = null;

            _systemCapture?.StopRecording();
            _micCapture?.StopRecording();

            _systemCapture?.Dispose();
            _micCapture?.Dispose();
            _systemCapture = null;
            _micCapture = null;

            var duration = DateTime.UtcNow - _startTime;
            _isRecording = false;

            WriteSuccess(requestId, "Recording stopped", new ResponseData
            {
                OutputPath = ResolvePreferredOutputPath(),
                SystemPath = _systemPath,
                MicPath = _micPath,
                DurationSeconds = duration.TotalSeconds,
                IsRecording = false
            });
        }

        public void WriteStatus(string requestId)
        {
            var duration = _isRecording ? DateTime.UtcNow - _startTime : (TimeSpan?)null;
            WriteSuccess(requestId, _isRecording ? "Recording in progress" : "Not recording", new ResponseData
            {
                OutputPath = ResolvePreferredOutputPath(),
                SystemPath = _systemPath,
                MicPath = _micPath,
                DurationSeconds = duration?.TotalSeconds,
                IsRecording = _isRecording
            });
        }

        private async Task AutoStopAsync(string requestId, int durationSeconds, CancellationToken token)
        {
            try
            {
                await Task.Delay(TimeSpan.FromSeconds(durationSeconds), token);
                if (!token.IsCancellationRequested && _isRecording)
                {
                    await StopAsync($"{requestId}-auto-stop");
                }
            }
            catch
            {
                // ignore cancellation
            }
        }

        private static MMDevice? GetDefaultCaptureDevice()
        {
            try
            {
                var enumerator = new MMDeviceEnumerator();
                return enumerator.GetDefaultAudioEndpoint(DataFlow.Capture, Role.Communications);
            }
            catch
            {
                try
                {
                    var enumerator = new MMDeviceEnumerator();
                    return enumerator.GetDefaultAudioEndpoint(DataFlow.Capture, Role.Multimedia);
                }
                catch
                {
                    return null;
                }
            }
        }

        private static async Task MixAsync(string systemPath, string micPath, string outputPath)
        {
            await Task.Run(() =>
            {
                using var systemReader = new AudioFileReader(systemPath);
                using var micReader = new AudioFileReader(micPath);

                var targetSampleRate = 44100;
                var systemProvider = EnsureStereo(new WdlResamplingSampleProvider(systemReader, targetSampleRate));
                var micProvider = EnsureStereo(new WdlResamplingSampleProvider(micReader, targetSampleRate));

                // Let the mixer stop when all inputs finish to avoid infinite zero padding.
                var mixer = new MixingSampleProvider(new[] { systemProvider, micProvider })
                {
                    ReadFully = false
                };
                WaveFileWriter.CreateWaveFile16(outputPath, mixer);
            });
        }

        private string? ResolvePreferredOutputPath()
        {
            if (_captureSpeaker && !string.IsNullOrWhiteSpace(_systemPath))
            {
                return _systemPath;
            }
            if (_captureMicrophone && !string.IsNullOrWhiteSpace(_micPath))
            {
                return _micPath;
            }
            return _outputPath;
        }

        private static ISampleProvider EnsureStereo(ISampleProvider provider)
        {
            if (provider.WaveFormat.Channels == 2)
            {
                return provider;
            }

            if (provider.WaveFormat.Channels == 1)
            {
                return new MonoToStereoSampleProvider(provider);
            }

            var multiplex = new MultiplexingSampleProvider(new[] { provider }, 2);
            multiplex.ConnectInputToOutput(0, 0);
            multiplex.ConnectInputToOutput(1, 1);
            return multiplex;
        }

        private static void CleanupTempFile(string? path)
        {
            if (string.IsNullOrWhiteSpace(path))
            {
                return;
            }
            try
            {
                if (File.Exists(path))
                {
                    File.Delete(path);
                }
            }
            catch
            {
                // ignore cleanup failures
            }
        }

        private static string DeriveSiblingPath(string basePath, string suffix)
        {
            var directory = Path.GetDirectoryName(basePath) ?? ".";
            var fileName = Path.GetFileNameWithoutExtension(basePath);
            var ext = Path.GetExtension(basePath);
            if (string.IsNullOrWhiteSpace(ext))
            {
                ext = ".wav";
            }
            return Path.Combine(directory, $"{fileName}{suffix}{ext}");
        }
    }

    private sealed record RawCommand(string Type, string? RequestId);
    private sealed record StartCommand(
        string Type,
        string RequestId,
        string OutputPath,
        int? DurationSeconds,
        bool? CaptureMicrophone,
        bool? CaptureSpeaker
    );
    private sealed record StopCommand(string Type, string RequestId);
    private sealed record SuccessResponse(string RequestId, string Message, ResponseData? Data)
    {
        public string Type { get; } = "success";
    }
    private sealed record ErrorResponse(string RequestId, string Error)
    {
        public string Type { get; } = "error";
    }
    private sealed record ResponseData
    {
        public string? OutputPath { get; init; }
        public string? SystemPath { get; init; }
        public string? MicPath { get; init; }
        public double? DurationSeconds { get; init; }
        public bool? IsRecording { get; init; }
    }
}
