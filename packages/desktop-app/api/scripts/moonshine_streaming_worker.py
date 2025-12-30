#!/usr/bin/env python3
"""
Persistent Moonshine STT Worker

A long-lived process that:
1. Loads the Moonshine model once at startup
2. Accepts audio chunks via stdin (JSONL protocol)
3. Emits partial transcriptions as they arrive
4. Supports continuous streaming transcription

Protocol:
- Input (stdin): JSON lines with commands
  - {"cmd": "start", "id": "session-id", "language": "en"}
  - {"cmd": "audio", "id": "session-id", "data": "<base64 PCM>"}
  - {"cmd": "end", "id": "session-id"}
  - {"cmd": "ping"}
  - {"cmd": "shutdown"}

- Output (stdout): JSON lines with events
  - {"type": "ready", "model": "moonshine/tiny"}
  - {"type": "partial", "id": "session-id", "text": "hello", "confidence": 0.9}
  - {"type": "final", "id": "session-id", "text": "hello world", "confidence": 0.95}
  - {"type": "error", "id": "session-id", "error": "..."}
  - {"type": "pong"}
"""

import sys
import json
import base64
import threading
import queue
import time
import io
import wave
import numpy as np
from typing import Optional, Dict, Any
from collections import defaultdict

# Import audio preprocessing (gracefully degrades if dependencies missing)
try:
    from audio_preprocessing import preprocess_audio
    PREPROCESSING_AVAILABLE = True
except ImportError:
    PREPROCESSING_AVAILABLE = False
    def preprocess_audio(audio, sr=16000, **kwargs):
        return audio

# Suppress warnings
import warnings
warnings.filterwarnings("ignore")

# Check for moonshine backends
# Prefer transformers over ONNX because ONNX models are currently broken
TRANSFORMERS_AVAILABLE = False
ONNX_AVAILABLE = False

try:
    from transformers import AutoProcessor, MoonshineForConditionalGeneration
    import torch
    import librosa
    TRANSFORMERS_AVAILABLE = True
except ImportError:
    pass

try:
    import moonshine_onnx
    ONNX_AVAILABLE = True
except ImportError:
    pass

MOONSHINE_AVAILABLE = TRANSFORMERS_AVAILABLE or ONNX_AVAILABLE

# Model cache for transformers
_processor_cache = {}
_model_cache = {}

# Audio settings
SAMPLE_RATE = 16000
CHUNK_DURATION_MS = 500  # Process audio in 500ms chunks
CHUNK_SAMPLES = int(SAMPLE_RATE * CHUNK_DURATION_MS / 1000)

# Session state
class StreamingSession:
    def __init__(self, session_id: str, language: str = "en"):
        self.id = session_id
        self.language = language
        self.audio_buffer = bytearray()
        self.accumulated_text = ""
        self.last_partial = ""
        self.created_at = time.time()
        self.chunk_count = 0

# Global state
sessions: Dict[str, StreamingSession] = {}
model_name = "moonshine/tiny"
output_lock = threading.Lock()

def emit(event: Dict[str, Any]):
    """Thread-safe output to stdout"""
    with output_lock:
        sys.stdout.write(json.dumps(event, ensure_ascii=False) + "\n")
        sys.stdout.flush()

def pcm_to_float(pcm_data: bytes) -> np.ndarray:
    """Convert 16-bit PCM to float32 numpy array"""
    samples = np.frombuffer(pcm_data, dtype=np.int16)
    return samples.astype(np.float32) / 32768.0

def transcribe_with_transformers(audio_float: np.ndarray, hf_model_name: str) -> str:
    """Transcribe using HuggingFace Transformers (works correctly)."""
    global _processor_cache, _model_cache

    # Load model and processor (cached)
    if hf_model_name not in _processor_cache:
        _processor_cache[hf_model_name] = AutoProcessor.from_pretrained(hf_model_name)
    if hf_model_name not in _model_cache:
        _model_cache[hf_model_name] = MoonshineForConditionalGeneration.from_pretrained(hf_model_name)

    processor = _processor_cache[hf_model_name]
    model = _model_cache[hf_model_name]

    # Process
    inputs = processor(audio_float, sampling_rate=SAMPLE_RATE, return_tensors="pt")

    with torch.no_grad():
        generated_ids = model.generate(**inputs, max_new_tokens=256)

    text = processor.batch_decode(generated_ids, skip_special_tokens=True)[0]
    return text.strip()


def transcribe_with_onnx(temp_path: str, model_name: str) -> str:
    """Transcribe using ONNX (currently broken - returns empty)."""
    result = moonshine_onnx.transcribe(temp_path, model_name)
    return result[0].strip() if result else ""


def transcribe_chunk(audio_float: np.ndarray, session: StreamingSession) -> Optional[str]:
    """Transcribe an audio chunk and return partial result"""
    if not MOONSHINE_AVAILABLE:
        return None

    if len(audio_float) < 1600:  # Too short (< 0.1s)
        return None

    # Apply audio preprocessing (high-pass filter, denoise, pre-emphasis)
    if PREPROCESSING_AVAILABLE:
        audio_float = preprocess_audio(audio_float, sr=SAMPLE_RATE, verbose=False)

    try:
        # Use transformers if available (ONNX is broken)
        if TRANSFORMERS_AVAILABLE:
            # Extract model size from model_name (e.g., "moonshine/base" -> "base")
            model_size = model_name.split("/")[-1] if "/" in model_name else model_name
            hf_model_name = f"UsefulSensors/moonshine-{model_size}"
            return transcribe_with_transformers(audio_float, hf_model_name)

        # Fall back to ONNX (will likely return empty)
        import tempfile
        import os
        with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as f:
            temp_path = f.name
            with wave.open(temp_path, 'wb') as wav:
                wav.setnchannels(1)
                wav.setsampwidth(2)
                wav.setframerate(SAMPLE_RATE)
                pcm = (audio_float * 32767).astype(np.int16).tobytes()
                wav.writeframes(pcm)

        text = transcribe_with_onnx(temp_path, model_name)
        os.unlink(temp_path)
        return text

    except Exception as e:
        emit({"type": "error", "id": session.id, "error": str(e)})
        return None

def process_audio_chunk(session: StreamingSession, audio_data: bytes):
    """Process incoming audio chunk and emit partials"""
    session.audio_buffer.extend(audio_data)
    session.chunk_count += 1

    # Convert entire buffer to float for transcription
    # We accumulate and transcribe the full buffer for better context
    buffer_bytes = bytes(session.audio_buffer)
    audio_float = pcm_to_float(buffer_bytes)

    # Only transcribe if we have enough audio (at least 0.5s)
    if len(audio_float) >= CHUNK_SAMPLES:
        text = transcribe_chunk(audio_float, session)

        if text and text != session.last_partial:
            session.last_partial = text
            emit({
                "type": "partial",
                "id": session.id,
                "text": text,
                "chunks": session.chunk_count,
                "duration_ms": len(audio_float) * 1000 // SAMPLE_RATE
            })

def finalize_session(session: StreamingSession):
    """Finalize transcription and emit final result"""
    if len(session.audio_buffer) == 0:
        emit({"type": "final", "id": session.id, "text": "", "duration_ms": 0})
        return

    # Transcribe final buffer
    buffer_bytes = bytes(session.audio_buffer)
    audio_float = pcm_to_float(buffer_bytes)

    text = transcribe_chunk(audio_float, session)

    emit({
        "type": "final",
        "id": session.id,
        "text": text or "",
        "chunks": session.chunk_count,
        "duration_ms": len(audio_float) * 1000 // SAMPLE_RATE
    })

def handle_command(cmd: Dict[str, Any]):
    """Handle incoming command"""
    cmd_type = cmd.get("cmd")
    session_id = cmd.get("id", "")

    if cmd_type == "ping":
        emit({"type": "pong", "timestamp": int(time.time() * 1000)})
        return

    if cmd_type == "shutdown":
        emit({"type": "shutdown_ack"})
        sys.exit(0)

    if cmd_type == "start":
        language = cmd.get("language", "en")
        sessions[session_id] = StreamingSession(session_id, language)
        emit({"type": "session_started", "id": session_id})
        return

    if cmd_type == "audio":
        session = sessions.get(session_id)
        if not session:
            emit({"type": "error", "id": session_id, "error": "Session not found"})
            return

        # Decode base64 audio
        try:
            audio_data = base64.b64decode(cmd.get("data", ""))
            process_audio_chunk(session, audio_data)
        except Exception as e:
            emit({"type": "error", "id": session_id, "error": f"Audio decode error: {e}"})
        return

    if cmd_type == "end":
        session = sessions.get(session_id)
        if session:
            finalize_session(session)
            del sessions[session_id]
        return

    emit({"type": "error", "error": f"Unknown command: {cmd_type}"})

def main():
    global model_name

    # Parse args
    import argparse
    parser = argparse.ArgumentParser()
    parser.add_argument("--model", default="tiny", choices=["tiny", "base"])
    args = parser.parse_args()

    model_name = f"moonshine/{args.model}"

    # Check availability
    if not MOONSHINE_AVAILABLE:
        emit({
            "type": "error",
            "error": "Moonshine not available. Install transformers+torch+librosa or moonshine-onnx"
        })
        sys.exit(1)

    # Warm up model
    backend = "transformers" if TRANSFORMERS_AVAILABLE else "onnx"
    emit({"type": "loading", "model": model_name, "backend": backend})
    try:
        # Extract model size for HuggingFace model name
        model_size = model_name.split("/")[-1] if "/" in model_name else model_name
        hf_model_name = f"UsefulSensors/moonshine-{model_size}"

        if TRANSFORMERS_AVAILABLE:
            # Warm up with transformers - create tiny silent audio
            warmup_audio = np.zeros(int(SAMPLE_RATE * 0.1), dtype=np.float32)
            transcribe_with_transformers(warmup_audio, hf_model_name)
        else:
            # Fall back to ONNX warmup
            import tempfile
            import os
            with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as f:
                temp_path = f.name
                with wave.open(temp_path, 'wb') as wav:
                    wav.setnchannels(1)
                    wav.setsampwidth(2)
                    wav.setframerate(SAMPLE_RATE)
                    wav.writeframes(np.zeros(8000, dtype=np.int16).tobytes())
            moonshine_onnx.transcribe(temp_path, model_name)
            os.unlink(temp_path)

        emit({"type": "ready", "model": model_name, "backend": backend})
    except Exception as e:
        emit({"type": "error", "error": f"Model load failed: {e}"})
        sys.exit(1)

    # Main loop - read JSONL from stdin
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue

        try:
            cmd = json.loads(line)
            handle_command(cmd)
        except json.JSONDecodeError as e:
            emit({"type": "error", "error": f"Invalid JSON: {e}"})
        except Exception as e:
            emit({"type": "error", "error": f"Command error: {e}"})

if __name__ == "__main__":
    main()
