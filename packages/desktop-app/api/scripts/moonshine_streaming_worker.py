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

# Suppress warnings
import warnings
warnings.filterwarnings("ignore")

# Try to import moonshine
try:
    import moonshine_onnx
    MOONSHINE_AVAILABLE = True
except ImportError:
    MOONSHINE_AVAILABLE = False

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

def transcribe_chunk(audio_float: np.ndarray, session: StreamingSession) -> Optional[str]:
    """Transcribe an audio chunk and return partial result"""
    if not MOONSHINE_AVAILABLE:
        return None

    if len(audio_float) < 1600:  # Too short (< 0.1s)
        return None

    try:
        # Write to temp WAV for moonshine
        import tempfile
        with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as f:
            temp_path = f.name
            with wave.open(temp_path, 'wb') as wav:
                wav.setnchannels(1)
                wav.setsampwidth(2)
                wav.setframerate(SAMPLE_RATE)
                pcm = (audio_float * 32767).astype(np.int16).tobytes()
                wav.writeframes(pcm)

        # Transcribe
        result = moonshine_onnx.transcribe(temp_path, model_name)
        text = result[0] if result else ""

        # Clean up
        import os
        os.unlink(temp_path)

        return text.strip()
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
            "error": "Moonshine not available. Install with: pip install useful-moonshine-onnx@git+https://github.com/usefulsensors/moonshine.git#subdirectory=moonshine-onnx"
        })
        sys.exit(1)

    # Warm up model
    emit({"type": "loading", "model": model_name})
    try:
        # Create a tiny test audio to warm up
        import tempfile
        with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as f:
            temp_path = f.name
            with wave.open(temp_path, 'wb') as wav:
                wav.setnchannels(1)
                wav.setsampwidth(2)
                wav.setframerate(SAMPLE_RATE)
                # 0.5s of silence
                wav.writeframes(np.zeros(8000, dtype=np.int16).tobytes())

        moonshine_onnx.transcribe(temp_path, model_name)
        import os
        os.unlink(temp_path)

        emit({"type": "ready", "model": model_name})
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
