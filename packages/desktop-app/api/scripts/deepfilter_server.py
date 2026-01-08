#!/usr/bin/env python3
"""
DeepFilterNet Noise Suppression Server

Persistent server for real-time noise suppression using DeepFilterNet.
Communicates via JSON over stdin/stdout (same pattern as STT servers).

Protocol:
  Request:  {"id": "<uuid>", "audio_data": "<base64>", "sample_rate": 16000}
  Response: {"id": "<uuid>", "audio_data": "<base64>", "time_ms": 50}

DeepFilterNet runs at 48kHz internally, so we resample 16kHz input/output.

Setup:
    pip install deepfilternet soundfile numpy scipy
"""

import sys
import os
import json
import base64
import time
import signal
import traceback
from typing import Optional
import numpy as np

# Configure logging BEFORE importing any df modules
# DeepFilterNet uses loguru internally and writes to stdout by default
import logging
logging.basicConfig(stream=sys.stderr, level=logging.WARNING)

# Suppress verbose loggers
for logger_name in ['df', 'DF', 'DeepFilterNet']:
    logging.getLogger(logger_name).setLevel(logging.WARNING)

# Set environment to reduce verbosity
os.environ['TF_CPP_MIN_LOG_LEVEL'] = '3'
os.environ['PYTORCH_ENABLE_MPS_FALLBACK'] = '1'
os.environ['DF_LOG_LEVEL'] = 'error'  # DeepFilterNet respects this

# Completely silence loguru by removing all handlers
from loguru import logger
logger.remove()  # Remove ALL handlers including stdout
# Don't add any new handlers - complete silence

# Also monkey-patch the logger.add to prevent df from adding back stdout
_original_add = logger.add
def _silent_add(*args, **kwargs):
    """Intercept logger.add calls and redirect all to stderr."""
    # If sink is stdout/sys.stdout, redirect to stderr
    if len(args) > 0:
        sink = args[0]
        if sink is sys.stdout or sink == sys.stdout:
            args = (sys.stderr,) + args[1:]
    if 'sink' in kwargs and (kwargs['sink'] is sys.stdout or kwargs['sink'] == sys.stdout):
        kwargs['sink'] = sys.stderr
    return _original_add(*args, **kwargs)

logger.add = _silent_add

# Global model state (lazy loaded)
_model = None
_df_state = None
# DeepFilterNet always operates at 48kHz
DF_SAMPLE_RATE = 48000

def log(msg: str) -> None:
    """Log to stderr (stdout reserved for JSON)."""
    print(f"[DeepFilterServer] {msg}", file=sys.stderr, flush=True)


def load_model():
    """Lazy-load DeepFilterNet model."""
    global _model, _df_state

    if _model is not None:
        return

    log("Loading DeepFilterNet model...")
    start = time.time()

    try:
        from df.enhance import enhance, init_df

        # init_df returns (model, state, model_name) - NOT sample rate
        _model, _df_state, model_name = init_df()
        elapsed = time.time() - start
        log(f"Model loaded in {elapsed:.2f}s (model={model_name}, sr={DF_SAMPLE_RATE}Hz)")
    except ImportError as e:
        log(f"ERROR: DeepFilterNet not installed: {e}")
        log("Install with: pip install deepfilternet")
        raise


def resample(audio: np.ndarray, orig_sr: int, target_sr: int) -> np.ndarray:
    """Resample audio from orig_sr to target_sr."""
    if orig_sr == target_sr:
        return audio

    from scipy import signal

    # Calculate new length
    duration = len(audio) / orig_sr
    target_length = int(duration * target_sr)

    # Use scipy resample (good quality, reasonable speed)
    resampled = signal.resample(audio, target_length)

    return resampled.astype(np.float32)


def enhance_audio(audio_data: bytes, sample_rate: int = 16000) -> tuple[bytes, float]:
    """
    Enhance audio using DeepFilterNet.

    Args:
        audio_data: PCM audio bytes (16-bit signed int, mono)
        sample_rate: Input sample rate (usually 16000)

    Returns:
        Tuple of (enhanced PCM bytes, processing time in ms)
    """
    global _model, _df_state

    load_model()

    from df.enhance import enhance
    import torch

    start = time.time()

    # Convert bytes to numpy array (16-bit PCM)
    audio = np.frombuffer(audio_data, dtype=np.int16).astype(np.float32) / 32768.0

    # Resample to DeepFilterNet's native rate (48kHz)
    if sample_rate != DF_SAMPLE_RATE:
        audio = resample(audio, sample_rate, DF_SAMPLE_RATE)

    # Convert to torch tensor [batch, samples] - DeepFilterNet expects 2D input
    audio_tensor = torch.from_numpy(audio).unsqueeze(0)

    # Enhance
    enhanced = enhance(_model, _df_state, audio_tensor)

    # Convert back to numpy - handle different return types
    if isinstance(enhanced, torch.Tensor):
        enhanced_np = enhanced.squeeze().cpu().numpy()
    elif isinstance(enhanced, np.ndarray):
        enhanced_np = enhanced.squeeze()
    elif isinstance(enhanced, (list, tuple)):
        # Some versions return tuple (enhanced, df_state)
        enhanced_np = enhanced[0]
        if isinstance(enhanced_np, torch.Tensor):
            enhanced_np = enhanced_np.squeeze().cpu().numpy()
    else:
        raise TypeError(f"Unexpected enhance return type: {type(enhanced)}")

    # Ensure it's a numpy array with correct dtype
    enhanced_np = np.asarray(enhanced_np, dtype=np.float32)

    # Resample back to original rate
    if sample_rate != DF_SAMPLE_RATE:
        enhanced_np = resample(enhanced_np, DF_SAMPLE_RATE, sample_rate)

    # Convert to 16-bit PCM bytes
    enhanced_int16 = (enhanced_np * 32767).clip(-32768, 32767).astype(np.int16)
    enhanced_bytes = enhanced_int16.tobytes()

    elapsed_ms = (time.time() - start) * 1000

    return enhanced_bytes, elapsed_ms


def handle_request(request: dict) -> dict:
    """Handle a single request."""
    req_id = request.get("id", "unknown")

    # Ping/health check
    if request.get("cmd") == "ping":
        return {"id": req_id, "pong": True}

    # Warmup - load model without processing
    if request.get("cmd") == "warmup":
        try:
            load_model()
            return {"id": req_id, "ready": True}
        except Exception as e:
            return {"id": req_id, "error": str(e)}

    # Audio enhancement
    audio_b64 = request.get("audio_data")
    if not audio_b64:
        return {"id": req_id, "error": "Missing audio_data"}

    sample_rate = request.get("sample_rate", 16000)

    try:
        # Decode base64 audio
        audio_bytes = base64.b64decode(audio_b64)

        # Enhance
        enhanced_bytes, time_ms = enhance_audio(audio_bytes, sample_rate)

        # Encode result
        enhanced_b64 = base64.b64encode(enhanced_bytes).decode("ascii")

        return {
            "id": req_id,
            "audio_data": enhanced_b64,
            "time_ms": round(time_ms, 1),
        }
    except Exception as e:
        log(f"Error processing request {req_id}: {e}")
        traceback.print_exc(file=sys.stderr)
        return {"id": req_id, "error": str(e)}


def main():
    """Main server loop."""
    log("DeepFilterNet server starting...")

    # Handle SIGTERM gracefully
    def signal_handler(sig, frame):
        log("Received shutdown signal")
        sys.exit(0)

    signal.signal(signal.SIGTERM, signal_handler)
    signal.signal(signal.SIGINT, signal_handler)

    # Signal ready
    print(json.dumps({"status": "ready"}), flush=True)
    log("Server ready, waiting for requests...")

    # Process requests from stdin
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue

        try:
            request = json.loads(line)
            response = handle_request(request)
            print(json.dumps(response), flush=True)
        except json.JSONDecodeError as e:
            log(f"Invalid JSON: {e}")
            print(json.dumps({"error": f"Invalid JSON: {e}"}), flush=True)
        except Exception as e:
            log(f"Unexpected error: {e}")
            traceback.print_exc(file=sys.stderr)
            print(json.dumps({"error": str(e)}), flush=True)

    log("Server shutting down")


if __name__ == "__main__":
    main()
