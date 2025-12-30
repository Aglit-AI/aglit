#!/usr/bin/env python3
"""
Persistent NVIDIA Canary-Qwen-2.5B STT server.

Keeps the model loaded in memory and processes transcription requests via stdin/stdout.
This avoids the model loading time on each transcription.

Model: nvidia/canary-qwen-2.5b (2.5B params, #1 on Open ASR Leaderboard)
- WER: 5.63% (average), 1.60% (LibriSpeech clean)
- English only
- Optimal for audio <= 40s

Protocol:
- Reads JSON requests from stdin (one per line)
- Writes JSON responses to stdout (one per line)
- Request: {"id": "uuid", "audio_path": "/path/to/file.wav"}
- Response: {"id": "uuid", "text": "...", "language": "en", "duration": 1.5}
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

# Check for NeMo toolkit
NEMO_AVAILABLE = False
model = None
device = None

try:
    import torch
    from nemo.collections.speechlm2.models import SALM
    NEMO_AVAILABLE = True
except ModuleNotFoundError as e:
    pass
except Exception as e:
    pass

if not NEMO_AVAILABLE:
    print(json.dumps({
        "error": "NeMo toolkit not installed. Run: pip install 'nemo_toolkit[asr] @ git+https://github.com/NVIDIA/NeMo.git'",
        "fatal": True
    }), flush=True)
    sys.exit(1)


def log(msg: str) -> None:
    """Log to stderr (stdout is reserved for responses)."""
    print(f"[QwenSTTServer] {msg}", file=sys.stderr, flush=True)


def get_device():
    """Get the best available device for inference."""
    import torch
    if torch.cuda.is_available():
        return torch.device("cuda")
    elif hasattr(torch.backends, 'mps') and torch.backends.mps.is_available():
        # MPS may work but NeMo is primarily optimized for CUDA
        return torch.device("mps")
    return torch.device("cpu")


def get_audio_duration(audio_path: str) -> float:
    """Get duration of audio file in seconds."""
    try:
        with wave.open(audio_path, 'rb') as wf:
            frames = wf.getnframes()
            rate = wf.getframerate()
            return frames / rate
    except Exception:
        # Try librosa for non-WAV files
        try:
            import librosa
            y, sr = librosa.load(audio_path, sr=None)
            return len(y) / sr
        except Exception:
            return 0.0


def transcribe(audio_path: str) -> Dict[str, Any]:
    """Transcribe audio file using Canary-Qwen-2.5B."""
    global model

    try:
        start = time.time()

        if model is None:
            return {"error": "Model not loaded"}

        duration = get_audio_duration(audio_path)

        # Generate transcription
        answer_ids = model.generate(
            prompts=[
                [{
                    "role": "user",
                    "content": f"Transcribe the following: {model.audio_locator_tag}",
                    "audio": [audio_path]
                }]
            ],
            max_new_tokens=256,
        )

        text = model.tokenizer.ids_to_text(answer_ids[0].cpu())
        elapsed = time.time() - start

        result = {
            "text": text.strip(),
            "language": "en",  # Canary-Qwen is English-only
            "duration": duration,
            "elapsed": elapsed,
            "segments": [{
                "start": 0,
                "end": duration,
                "text": text.strip(),
            }] if text.strip() else [],
        }

        log(f"Transcribed {duration:.1f}s audio in {elapsed:.2f}s: '{text[:50]}...'" if len(text) > 50 else f"Transcribed {duration:.1f}s audio in {elapsed:.2f}s: '{text}'")

        return result

    except Exception as e:
        log(f"Transcription error: {e}")
        import traceback
        traceback.print_exc(file=sys.stderr)
        return {"error": str(e)}


def main() -> int:
    global model, device

    log("Starting persistent Canary-Qwen-2.5B STT server...")

    # Get device
    device = get_device()
    log(f"Using device: {device}")

    # Load model
    log("Loading nvidia/canary-qwen-2.5b model (this may take a minute)...")
    preload_start = time.time()

    try:
        model = SALM.from_pretrained('nvidia/canary-qwen-2.5b')
        if device.type == 'cuda':
            model = model.to(device)
        model.eval()

        preload_elapsed = time.time() - preload_start
        log(f"Model loaded in {preload_elapsed:.2f}s")

    except Exception as e:
        log(f"Failed to load model: {e}")
        import traceback
        traceback.print_exc(file=sys.stderr)
        print(json.dumps({"error": str(e), "fatal": True}), flush=True)
        return 1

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

        result = transcribe(audio_path)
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
