#!/usr/bin/env python3
"""
Persistent Moonshine STT server.

Keeps the model loaded in memory and processes transcription requests via stdin/stdout.
This avoids the ~30s model loading time on each transcription.

Protocol:
- Reads JSON requests from stdin (one per line)
- Writes JSON responses to stdout (one per line)
- Request: {"id": "uuid", "audio_path": "/path/to/file.wav", "model": "tiny", "language": "en"}
- Response: {"id": "uuid", "text": "...", "language": "en", "duration": 1.5, "segments": [...]}
- Error: {"id": "uuid", "error": "message"}
"""

import json
import sys
import os
import time
import wave
from typing import Optional, Dict, Any

# Suppress warnings
os.environ['TF_CPP_MIN_LOG_LEVEL'] = '3'

# Check for moonshine
try:
    import moonshine_onnx
    MOONSHINE_AVAILABLE = True
except ModuleNotFoundError:
    MOONSHINE_AVAILABLE = False
    print(json.dumps({"error": "Moonshine not installed", "fatal": True}), flush=True)
    sys.exit(1)


def log(msg: str) -> None:
    """Log to stderr (stdout is reserved for responses)."""
    print(f"[MoonshineServer] {msg}", file=sys.stderr, flush=True)


def get_model_name(model_size: str = "tiny", language: str = "en") -> str:
    """Get the Moonshine model identifier."""
    if model_size not in ("tiny", "base"):
        log(f"Model '{model_size}' not supported, using 'base'")
        model_size = "base"

    base = f"moonshine/{model_size}"
    if language and language != "en":
        lang_code = language[:2].lower()
        supported = ["ar", "zh", "ja", "ko", "es", "uk", "vi"]
        if lang_code in supported:
            return f"{base}-{lang_code}"
    return base


def transcribe(audio_path: str, model_size: str = "tiny", language: Optional[str] = None) -> Dict[str, Any]:
    """Transcribe audio file."""
    try:
        # Get audio info
        duration = 0.0
        try:
            with wave.open(audio_path, 'rb') as wf:
                frames = wf.getnframes()
                rate = wf.getframerate()
                duration = frames / rate
        except Exception:
            pass

        model_name = get_model_name(model_size, language or "en")

        start = time.time()
        result = moonshine_onnx.transcribe(audio_path, model_name)
        elapsed = time.time() - start

        text = result[0] if result else ""

        log(f"Transcribed {duration:.1f}s audio in {elapsed:.2f}s: '{text[:50]}...' " if len(text) > 50 else f"Transcribed {duration:.1f}s audio in {elapsed:.2f}s: '{text}'")

        return {
            "text": text.strip(),
            "language": language or "en",
            "language_probability": 1,
            "duration": duration,
            "elapsed": elapsed,
            "segments": [{
                "start": 0,
                "end": duration,
                "text": text.strip(),
            }] if text.strip() else [],
        }
    except Exception as e:
        log(f"Transcription error: {e}")
        return {"error": str(e)}


def main() -> int:
    log("Starting persistent Moonshine server...")

    # Preload model with a dummy transcription
    log("Preloading model...")
    preload_start = time.time()

    # Create a tiny silent WAV for preloading
    import struct
    import tempfile

    preload_path = os.path.join(tempfile.gettempdir(), "moonshine_preload.wav")
    sample_rate = 16000
    num_samples = int(sample_rate * 0.1)  # 0.1 seconds

    with wave.open(preload_path, 'w') as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        wf.writeframes(struct.pack('<' + 'h' * num_samples, *([0] * num_samples)))

    try:
        moonshine_onnx.transcribe(preload_path, "moonshine/tiny")
        preload_elapsed = time.time() - preload_start
        log(f"Model preloaded in {preload_elapsed:.2f}s")
    except Exception as e:
        log(f"Preload failed: {e}")
    finally:
        if os.path.exists(preload_path):
            os.remove(preload_path)

    # Signal ready
    print(json.dumps({"ready": True, "preload_time": time.time() - preload_start}), flush=True)

    log("Ready for transcription requests")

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

        audio_path = request.get("audio_path")
        if not audio_path:
            print(json.dumps({"id": request_id, "error": "Missing audio_path"}), flush=True)
            continue

        if not os.path.exists(audio_path):
            print(json.dumps({"id": request_id, "error": f"File not found: {audio_path}"}), flush=True)
            continue

        model = request.get("model", "tiny")
        language = request.get("language")

        result = transcribe(audio_path, model, language)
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
        print(json.dumps({"error": str(e), "fatal": True}), flush=True)
        sys.exit(1)
