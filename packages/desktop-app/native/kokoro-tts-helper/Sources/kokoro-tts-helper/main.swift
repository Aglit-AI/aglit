import Foundation
import KokoroSwift
import MLX
import MLXUtilsLibrary

// JSON protocol for communication with Node.js
struct Request: Codable {
    let id: String
    let text: String?
    let voice: String?
    let speed: Float?
    let lang: String?
    let output_path: String?
    let cmd: String?
}

struct Response: Codable {
    let id: String
    let output_path: String?
    let duration: Double?
    let elapsed: Double?
    let error: String?
    let ready: Bool?
    let pong: Bool?
    let shutdown: Bool?
}

// Simple WAV writer
func writeWAV(samples: [Float], sampleRate: Int, to url: URL) throws {
    var data = Data()

    // RIFF header
    data.append("RIFF".data(using: .ascii)!)
    let fileSize = UInt32(36 + samples.count * 2)
    data.append(contentsOf: withUnsafeBytes(of: fileSize.littleEndian) { Array($0) })
    data.append("WAVE".data(using: .ascii)!)

    // fmt chunk
    data.append("fmt ".data(using: .ascii)!)
    data.append(contentsOf: withUnsafeBytes(of: UInt32(16).littleEndian) { Array($0) })
    data.append(contentsOf: withUnsafeBytes(of: UInt16(1).littleEndian) { Array($0) }) // PCM
    data.append(contentsOf: withUnsafeBytes(of: UInt16(1).littleEndian) { Array($0) }) // mono
    data.append(contentsOf: withUnsafeBytes(of: UInt32(sampleRate).littleEndian) { Array($0) })
    data.append(contentsOf: withUnsafeBytes(of: UInt32(sampleRate * 2).littleEndian) { Array($0) }) // byte rate
    data.append(contentsOf: withUnsafeBytes(of: UInt16(2).littleEndian) { Array($0) }) // block align
    data.append(contentsOf: withUnsafeBytes(of: UInt16(16).littleEndian) { Array($0) }) // bits per sample

    // data chunk
    data.append("data".data(using: .ascii)!)
    data.append(contentsOf: withUnsafeBytes(of: UInt32(samples.count * 2).littleEndian) { Array($0) })

    // Convert float samples to 16-bit PCM
    for sample in samples {
        let clamped = max(-1.0, min(1.0, sample))
        let int16 = Int16(clamped * 32767.0)
        data.append(contentsOf: withUnsafeBytes(of: int16.littleEndian) { Array($0) })
    }

    try data.write(to: url)
}

@MainActor
final class KokoroServer {
    var kokoroEngine: KokoroTTS?
    var voices: [String: MLXArray] = [:]
    var blendedVoiceCache: [String: MLXArray] = [:]

    // Model path - will be passed via environment or default to ~/.aglit-ai/models/kokoro
    let modelPath: URL
    let voicesPath: URL

    init() {
        // Check for environment variable override, otherwise use default path
        let basePath: URL
        if let envPath = ProcessInfo.processInfo.environment["KOKORO_MODEL_PATH"] {
            basePath = URL(fileURLWithPath: envPath)
        } else {
            let homeDir = FileManager.default.homeDirectoryForCurrentUser
            basePath = homeDir.appendingPathComponent(".aglit-ai/models/kokoro")
        }

        // modelPath should point to the safetensors file
        modelPath = basePath.appendingPathComponent("kokoro-v1_0.safetensors")
        voicesPath = basePath.appendingPathComponent("voices.npz")
    }

    func log(_ msg: String) {
        FileHandle.standardError.write("[kokoro-tts] \(msg)\n".data(using: .utf8)!)
    }

    func sendResponse(_ response: Response) {
        if let data = try? JSONEncoder().encode(response),
           let json = String(data: data, encoding: .utf8) {
            print(json)
            fflush(stdout)
        }
    }

    /// Pre-compute a voice blend and cache it.
    /// This is done during initialization to avoid metal state issues during synthesis.
    func precomputeBlend(_ voiceSpec: String) -> MLXArray? {
        if let cached = blendedVoiceCache[voiceSpec] {
            return cached
        }

        guard voiceSpec.contains("+") else {
            return nil
        }

        let parts = voiceSpec.split(separator: "+")
        var totalWeight: Float = 0.0
        for part in parts {
            let components = part.split(separator: ":")
            if components.count >= 2, let weight = Float(components[1].trimmingCharacters(in: .whitespaces)) {
                totalWeight += weight
            } else {
                totalWeight += 1.0
            }
        }
        guard totalWeight > 0 else { return nil }

        var blended: MLXArray? = nil

        for part in parts {
            let components = part.split(separator: ":")
            guard components.count >= 1 else { continue }

            let name = String(components[0]).trimmingCharacters(in: .whitespaces)
            let rawWeight = components.count >= 2 ? Float(components[1].trimmingCharacters(in: .whitespaces)) ?? 1.0 : 1.0
            let weight = rawWeight / totalWeight

            let voiceKey = name.hasSuffix(".npy") ? name : "\(name).npy"
            guard let voiceEmb = voices[voiceKey] else {
                log("Voice not found for blend: \(name)")
                continue
            }

            if blended == nil {
                blended = voiceEmb * weight
            } else {
                blended = blended! + (voiceEmb * weight)
            }
        }

        if let result = blended {
            // Force complete evaluation and GPU synchronization
            // This ensures all metal operations complete before we use the blend
            MLX.eval(result)
            Stream.gpu.synchronize()

            blendedVoiceCache[voiceSpec] = result
            log("Cached voice blend: \(voiceSpec)")
            return result
        }

        return nil
    }

    func initialize() -> Bool {
        log("Model path: \(modelPath.path)")
        log("Voices path: \(voicesPath.path)")

        // Check if model files exist
        guard FileManager.default.fileExists(atPath: modelPath.path) else {
            log("Model directory not found: \(modelPath.path)")
            return false
        }

        guard FileManager.default.fileExists(atPath: voicesPath.path) else {
            log("Voices file not found: \(voicesPath.path)")
            return false
        }

        log("Loading voices...")
        guard let loadedVoices = NpyzReader.read(fileFromPath: voicesPath) else {
            log("Failed to load voices")
            return false
        }
        voices = loadedVoices
        log("Loaded \(voices.count) voices: \(voices.keys.sorted().joined(separator: ", "))")

        log("Initializing KokoroTTS...")
        kokoroEngine = KokoroTTS(modelPath: modelPath)

        // Pre-compute common voice blends BEFORE warmup
        // This isolates blend computation from G2P/synthesis to avoid metal state issues
        log("Pre-computing voice blends...")
        let commonBlends = [
            "am_adam:0.47+af_nicole:0.47+af_bella:0.06"
        ]
        for blend in commonBlends {
            _ = precomputeBlend(blend)
        }
        Memory.clearCache()

        log("Warming up...")
        if let voice = voices["af_heart.npy"] {
            _ = try? kokoroEngine?.generateAudio(voice: voice, language: .enUS, text: "Hi", speed: 1.0)
        }
        log("Ready")
        return true
    }

    /// Parse and blend voices from spec like "af_nicole:0.6+am_adam:0.4"
    func getVoiceEmbedding(_ voiceSpec: String) -> MLXArray? {
        // Check cache first (for pre-computed blends)
        if let cached = blendedVoiceCache[voiceSpec] {
            return cached
        }

        // Check if it's a blended voice
        if voiceSpec.contains("+") {
            // Compute and cache the blend on-demand
            return precomputeBlend(voiceSpec)
        } else {
            // Single voice (possibly with weight suffix like "af_nicole:0.6")
            let name = voiceSpec.split(separator: ":").first.map(String.init) ?? voiceSpec
            let voiceKey = name.hasSuffix(".npy") ? name : "\(name).npy"
            return voices[voiceKey]
        }
    }

    func synthesize(request: Request) -> Response {
        guard let engine = kokoroEngine else {
            return Response(id: request.id, output_path: nil, duration: nil, elapsed: nil,
                           error: "Not initialized", ready: nil, pong: nil, shutdown: nil)
        }
        
        guard let text = request.text, !text.isEmpty else {
            return Response(id: request.id, output_path: nil, duration: nil, elapsed: nil,
                           error: "Missing text", ready: nil, pong: nil, shutdown: nil)
        }

        let voiceSpec = request.voice ?? "af_heart"

        // Clear GPU state before voice embedding lookup
        // This helps avoid crashes from duplicate MLX class implementations
        Memory.clearCache()
        Stream.gpu.synchronize()

        guard let voice = getVoiceEmbedding(voiceSpec) else {
            return Response(id: request.id, output_path: nil, duration: nil, elapsed: nil,
                           error: "Voice not found: \(voiceSpec). Available: \(voices.keys.sorted().joined(separator: ", "))",
                           ready: nil, pong: nil, shutdown: nil)
        }

        let speed = request.speed ?? 1.0
        let lang: Language = request.lang == "en-gb" ? .enGB : .enUS
        let outputPath = request.output_path ?? "/tmp/kokoro_swift_\(request.id).wav"

        // Ensure voice is fully evaluated and GPU is in clean state before synthesis
        MLX.eval(voice)
        Stream.gpu.synchronize()
        Memory.clearCache()

        let start = CFAbsoluteTimeGetCurrent()

        defer {
            // Force MLX cleanup after every request to prevent GPU resource buildup.
            Memory.clearCache()
            Stream.gpu.synchronize()
        }

        do {
            let audio: [Float] = try autoreleasepool {
                let (generatedAudio, _) = try engine.generateAudio(voice: voice, language: lang, text: text, speed: speed)
                return generatedAudio
            }

            let elapsed = CFAbsoluteTimeGetCurrent() - start
            let duration = Double(audio.count) / 24000.0

            try writeWAV(samples: audio, sampleRate: 24000, to: URL(fileURLWithPath: outputPath))

            return Response(id: request.id, output_path: outputPath, duration: duration, elapsed: elapsed,
                           error: nil, ready: nil, pong: nil, shutdown: nil)
        } catch {
            return Response(id: request.id, output_path: nil, duration: nil, elapsed: nil,
                           error: error.localizedDescription, ready: nil, pong: nil, shutdown: nil)
        }
    }

    func run() {
        log("Starting server...")
        Memory.cacheLimit = 200 * 1024 * 1024   // 200MB cache
        Memory.memoryLimit = 1200 * 1024 * 1024 // 1.2GB memory

        guard initialize() else {
            sendResponse(Response(id: "init", output_path: nil, duration: nil, elapsed: nil,
                                 error: "Init failed", ready: nil, pong: nil, shutdown: nil))
            return
        }

        sendResponse(Response(id: "init", output_path: nil, duration: nil, elapsed: nil,
                             error: nil, ready: true, pong: nil, shutdown: nil))

        while let line = readLine() {
            var shouldShutdown = false
            autoreleasepool {
                guard !line.isEmpty,
                      let data = line.data(using: .utf8),
                      let request = try? JSONDecoder().decode(Request.self, from: data) else { return }

                if request.cmd == "ping" {
                    sendResponse(Response(id: request.id, output_path: nil, duration: nil, elapsed: nil,
                                         error: nil, ready: nil, pong: true, shutdown: nil))
                } else if request.cmd == "shutdown" {
                    sendResponse(Response(id: request.id, output_path: nil, duration: nil, elapsed: nil,
                                         error: nil, ready: nil, pong: nil, shutdown: true))
                    shouldShutdown = true
                } else if request.cmd == "voices" {
                    // List available voices
                    let voiceList = voices.keys.sorted().joined(separator: ",")
                    sendResponse(Response(id: request.id, output_path: voiceList, duration: nil, elapsed: nil,
                                         error: nil, ready: nil, pong: nil, shutdown: nil))
                } else {
                    sendResponse(synthesize(request: request))
                }

                Memory.clearCache()
                Stream.gpu.synchronize()
            }

            if shouldShutdown {
                break
            }
        }
        log("Shutdown")
    }
}

// Entry point - run on main actor
@MainActor
func runServer() {
    let server = KokoroServer()
    server.run()
}

// Start on main thread
DispatchQueue.main.async {
    runServer()
}
RunLoop.main.run()
