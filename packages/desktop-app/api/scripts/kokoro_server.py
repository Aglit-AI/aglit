#!/usr/bin/env python3
"""
Persistent Kokoro TTS server.

Keeps the model loaded in memory and processes TTS requests via stdin/stdout.
This avoids the model loading time on each synthesis.

Protocol:
- Reads JSON requests from stdin (one per line)
- Writes JSON responses to stdout (one per line)
- Request: {"id": "uuid", "text": "...", "voice": "af_nicole", "speed": 1.2, "lang": "en-us", "output_path": "/tmp/out.wav"}
- Response: {"id": "uuid", "output_path": "/tmp/out.wav", "duration": 1.5}
- Error: {"id": "uuid", "error": "message"}
"""

import json
import sys
import os
import time
from typing import Optional

# Suppress warnings
os.environ['TF_CPP_MIN_LOG_LEVEL'] = '3'

# Configure ONNX runtime - use multiple threads for faster inference
# On M-series Macs, 4 threads provides good balance of speed vs memory
os.environ['OMP_NUM_THREADS'] = '4'
os.environ['OMP_WAIT_POLICY'] = 'PASSIVE'  # Reduce CPU spin-wait

# Note: CoreML is slower for Kokoro (only 43% node coverage, lots of CPU fallback)
# Stick with CPU + 4 threads which gives ~0.4s synthesis after warmup

# Try to load espeakng-loader for multilingual support
try:
    import espeakng_loader
    os.environ['PHONEMIZER_ESPEAK_LIBRARY'] = espeakng_loader.get_library_path()
    os.environ['PHONEMIZER_ESPEAK_DATA_PATH'] = espeakng_loader.get_data_path()
except ImportError:
    pass

# Check for kokoro
try:
    from kokoro_onnx import Kokoro
    import soundfile as sf
    KOKORO_AVAILABLE = True
except ModuleNotFoundError:
    KOKORO_AVAILABLE = False
    print(json.dumps({"error": "Kokoro not installed", "fatal": True}), flush=True)
    sys.exit(1)


def log(msg: str) -> None:
    """Log to stderr (stdout is reserved for responses)."""
    print(f"[KokoroServer] {msg}", file=sys.stderr, flush=True)


# Global model instance
kokoro: Optional[Kokoro] = None

DEFAULT_VOICE = 'af_nicole:0.8+am_adam:0.2'
DEFAULT_SPEED = 1.2


def get_model_dir() -> str:
    """Get the directory containing Kokoro models."""
    # Check environment variable first
    if os.environ.get('KOKORO_MODEL_DIR'):
        return os.environ['KOKORO_MODEL_DIR']

    # Default to venv models directory
    venv_dir = os.path.dirname(os.path.dirname(sys.executable))
    return os.path.join(venv_dir, 'models')


def initialize_model() -> bool:
    """Load the Kokoro model."""
    global kokoro

    model_dir = get_model_dir()
    model_path = os.path.join(model_dir, 'kokoro-v1.0.onnx')
    voices_path = os.path.join(model_dir, 'voices-v1.0.bin')

    if not os.path.exists(model_path):
        log(f"Model not found: {model_path}")
        return False

    if not os.path.exists(voices_path):
        log(f"Voices not found: {voices_path}")
        return False

    log(f"Loading model from {model_path}")
    start = time.time()
    kokoro = Kokoro(model_path, voices_path)
    elapsed = time.time() - start

    # Log which execution provider is being used
    try:
        providers = kokoro.sess.get_providers()
        log(f"Model loaded in {elapsed:.2f}s using providers: {providers}")
    except Exception:
        log(f"Model loaded in {elapsed:.2f}s")

    return True


def get_voice_embedding(voice_spec: str):
    """Get voice embedding, handling blended voices."""
    global kokoro

    if '+' in voice_spec:
        # Parse blended voice: "voice1:weight1+voice2:weight2"
        parts = voice_spec.split('+')
        blended = None
        for part in parts:
            if ':' in part:
                name, weight = part.split(':')
                emb = kokoro.get_voice_style(name.strip())
                if blended is None:
                    blended = emb * float(weight)
                else:
                    blended = blended + emb * float(weight)
            else:
                # Single voice without weight
                return part.strip()
        return blended
    else:
        return voice_spec


def synthesize(
    text: str,
    output_path: str,
    voice: str = DEFAULT_VOICE,
    speed: float = DEFAULT_SPEED,
    lang: str = 'en-us'
) -> dict:
    """Synthesize text to speech."""
    global kokoro

    if kokoro is None:
        return {"error": "Model not loaded"}

    try:
        start = time.time()

        voice_emb = get_voice_embedding(voice)
        samples, sr = kokoro.create(text, voice=voice_emb, speed=speed, lang=lang)

        sf.write(output_path, samples, sr)

        duration = len(samples) / sr
        elapsed = time.time() - start

        log(f"Synthesized {duration:.1f}s audio in {elapsed:.2f}s: '{text[:50]}...' " if len(text) > 50 else f"Synthesized {duration:.1f}s audio in {elapsed:.2f}s: '{text}'")

        return {
            "output_path": output_path,
            "duration": duration,
            "elapsed": elapsed,
        }
    except Exception as e:
        log(f"Synthesis error: {e}")
        import traceback
        traceback.print_exc(file=sys.stderr)
        return {"error": str(e)}


def main() -> int:
    log("Starting persistent Kokoro TTS server...")

    # Initialize model
    if not initialize_model():
        print(json.dumps({"error": "Failed to load model", "fatal": True}), flush=True)
        return 1

    # Warm up with short phrases (JIT compilation happens on first runs)
    log("Warming up model...")
    import tempfile
    warmup_path = os.path.join(tempfile.gettempdir(), "kokoro_warmup.wav")
    # Run 3 warmup passes to fully warm JIT cache
    for i in range(3):
        synthesize("Hi", warmup_path, speed=1.5)
    if os.path.exists(warmup_path):
        os.remove(warmup_path)
    log("Warmup complete")

    # Signal ready
    print(json.dumps({"ready": True}), flush=True)
    log("Ready for TTS requests")

    # Process requests
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue

        try:
            request = json.loads(line)
        except json.JSONDecodeError as e:
            print(json.dumps({"error": f"Invalid JSON: {e}"}), flush=True)
            continue

        request_id = request.get("id", "unknown")

        if request.get("cmd") == "ping":
            print(json.dumps({"id": request_id, "pong": True}), flush=True)
            continue

        if request.get("cmd") == "shutdown":
            log("Shutdown requested")
            print(json.dumps({"id": request_id, "shutdown": True}), flush=True)
            break

        text = request.get("text")
        if not text:
            print(json.dumps({"id": request_id, "error": "Missing text"}), flush=True)
            continue

        output_path = request.get("output_path")
        if not output_path:
            import tempfile
            output_path = os.path.join(tempfile.gettempdir(), f"kokoro_{request_id}.wav")

        voice = request.get("voice", DEFAULT_VOICE)
        speed = request.get("speed", DEFAULT_SPEED)
        lang = request.get("lang", "en-us")

        result = synthesize(text, output_path, voice, speed, lang)
        result["id"] = request_id

        print(json.dumps(result), flush=True)

    log("Server shutting down")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except KeyboardInterrupt:
        log("Interrupted")
        sys.exit(0)
    except Exception as e:
        log(f"Fatal error: {e}")
        import traceback
        traceback.print_exc(file=sys.stderr)
        print(json.dumps({"error": str(e), "fatal": True}), flush=True)
        sys.exit(1)
