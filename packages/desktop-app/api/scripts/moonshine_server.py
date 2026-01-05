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
import base64
from typing import Optional, Dict, Any, Tuple
import numpy as np

# Suppress warnings
os.environ['TF_CPP_MIN_LOG_LEVEL'] = '3'

# Import audio preprocessing (gracefully degrades if dependencies missing)
try:
    from audio_preprocessing import preprocess_audio, get_preprocessing_status
    PREPROCESSING_AVAILABLE = True
except ImportError:
    PREPROCESSING_AVAILABLE = False
    def preprocess_audio(audio, sr=16000, **kwargs):
        return audio
    def get_preprocessing_status():
        return {"available": False}


def fast_load_audio(audio_path: str, target_sr: int = 16000) -> Tuple[np.ndarray, int]:
    """
    Fast audio loading optimized for voice-websocket WAV files.

    Uses stdlib wave module for WAV files (0.005s) instead of librosa (14s+).
    Falls back to librosa for other formats or if resampling is needed.
    """
    # Try fast path for WAV files
    if audio_path.lower().endswith('.wav'):
        try:
            with wave.open(audio_path, 'rb') as w:
                sample_rate = w.getframerate()
                n_channels = w.getnchannels()
                sample_width = w.getsampwidth()
                frames = w.readframes(w.getnframes())

            # Convert to numpy float32
            if sample_width == 2:  # 16-bit
                audio = np.frombuffer(frames, dtype=np.int16).astype(np.float32) / 32768.0
            elif sample_width == 4:  # 32-bit
                audio = np.frombuffer(frames, dtype=np.int32).astype(np.float32) / 2147483648.0
            else:
                raise ValueError(f"Unsupported sample width: {sample_width}")

            # Handle stereo -> mono
            if n_channels == 2:
                audio = audio.reshape(-1, 2).mean(axis=1)
            elif n_channels > 2:
                audio = audio.reshape(-1, n_channels).mean(axis=1)

            # Resample if needed (rare for voice-websocket which outputs 16kHz)
            if sample_rate != target_sr:
                try:
                    import scipy.signal
                    audio = scipy.signal.resample(audio, int(len(audio) * target_sr / sample_rate))
                except ImportError:
                    # Fall back to librosa for resampling
                    import librosa
                    audio = librosa.resample(audio, orig_sr=sample_rate, target_sr=target_sr)
                sample_rate = target_sr

            return audio.astype(np.float32), sample_rate
        except Exception as e:
            log(f"Fast WAV load failed, falling back to librosa: {e}")

    # Fallback to librosa for non-WAV or if fast path fails
    import librosa
    return librosa.load(audio_path, sr=target_sr)

# Check for moonshine backends
# Prefer transformers over ONNX because ONNX models are currently broken
TRANSFORMERS_AVAILABLE = False
ONNX_AVAILABLE = False

try:
    from transformers import AutoProcessor, MoonshineForConditionalGeneration
    import torch
    import librosa
    TRANSFORMERS_AVAILABLE = True
except ModuleNotFoundError:
    pass

try:
    import moonshine_onnx
    ONNX_AVAILABLE = True
except ModuleNotFoundError:
    pass

if not TRANSFORMERS_AVAILABLE and not ONNX_AVAILABLE:
    print(json.dumps({"error": "Moonshine not installed (need transformers+torch or moonshine_onnx)", "fatal": True}), flush=True)
    sys.exit(1)

# Model cache for transformers
_processor_cache = {}
_model_cache = {}

# Determine best device for inference
def get_device():
    """Get the best available device for inference."""
    if torch.backends.mps.is_available():
        return torch.device("mps")
    elif torch.cuda.is_available():
        return torch.device("cuda")
    return torch.device("cpu")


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


def transcribe_with_transformers(audio_path: str, model_size: str = "tiny", language: Optional[str] = None) -> Dict[str, Any]:
    """Transcribe using HuggingFace Transformers."""
    global _processor_cache, _model_cache

    hf_model_name = f"UsefulSensors/moonshine-{model_size}"

    # Get device for inference
    device = get_device()

    # Load model and processor (cached)
    if hf_model_name not in _processor_cache:
        log(f"Loading processor: {hf_model_name}")
        _processor_cache[hf_model_name] = AutoProcessor.from_pretrained(hf_model_name)
    if hf_model_name not in _model_cache:
        log(f"Loading model: {hf_model_name} on {device}")
        model = MoonshineForConditionalGeneration.from_pretrained(hf_model_name)
        model = model.to(device)
        _model_cache[hf_model_name] = model

    processor = _processor_cache[hf_model_name]
    model = _model_cache[hf_model_name]

    # Load audio (fast path for WAV files from voice-websocket)
    audio_array, sr = fast_load_audio(audio_path, target_sr=16000)
    duration = len(audio_array) / sr

    # Apply audio preprocessing (high-pass filter, denoise, pre-emphasis)
    if PREPROCESSING_AVAILABLE:
        audio_array = preprocess_audio(audio_array, sr=sr, verbose=False)

    # Process - move inputs to same device as model
    inputs = processor(audio_array, sampling_rate=16000, return_tensors="pt")
    inputs = {k: v.to(device) for k, v in inputs.items()}

    with torch.no_grad():
        generated_ids = model.generate(**inputs, max_new_tokens=256)

    text = processor.batch_decode(generated_ids, skip_special_tokens=True)[0]

    return {
        "text": text.strip(),
        "language": language or "en",
        "duration": duration,
        "segments": [{
            "start": 0,
            "end": duration,
            "text": text.strip(),
        }] if text.strip() else [],
    }


def transcribe_with_onnx(audio_path: str, model_size: str = "tiny", language: Optional[str] = None) -> Dict[str, Any]:
    """Transcribe using ONNX (currently broken - returns empty)."""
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
    result = moonshine_onnx.transcribe(audio_path, model_name)
    text = result[0] if result else ""

    return {
        "text": text.strip(),
        "language": language or "en",
        "language_probability": 1,
        "duration": duration,
        "segments": [{
            "start": 0,
            "end": duration,
            "text": text.strip(),
        }] if text.strip() else [],
    }


def transcribe_from_bytes(audio_bytes: bytes, model_size: str = "tiny", language: Optional[str] = None, sample_rate: int = 16000) -> Dict[str, Any]:
    """Transcribe directly from PCM bytes (16-bit, mono) - skips file I/O."""
    global _processor_cache, _model_cache

    if not TRANSFORMERS_AVAILABLE:
        return {"error": "Transformers backend required for direct audio transcription"}

    try:
        start = time.time()

        hf_model_name = f"UsefulSensors/moonshine-{model_size}"
        device = get_device()

        # Load model and processor (cached)
        if hf_model_name not in _processor_cache:
            log(f"Loading processor: {hf_model_name}")
            _processor_cache[hf_model_name] = AutoProcessor.from_pretrained(hf_model_name)
        if hf_model_name not in _model_cache:
            log(f"Loading model: {hf_model_name} on {device}")
            model = MoonshineForConditionalGeneration.from_pretrained(hf_model_name)
            model = model.to(device)
            _model_cache[hf_model_name] = model

        processor = _processor_cache[hf_model_name]
        model = _model_cache[hf_model_name]

        # Convert PCM bytes to float32 array
        audio_array = np.frombuffer(audio_bytes, dtype=np.int16).astype(np.float32) / 32768.0
        duration = len(audio_array) / sample_rate

        # Debug: log audio stats before preprocessing
        rms_before = np.sqrt(np.mean(audio_array ** 2))
        max_before = np.max(np.abs(audio_array))
        log(f"Audio stats BEFORE preprocessing: rms={rms_before:.4f}, max={max_before:.4f}, duration={duration:.1f}s")

        # NOTE: Preprocessing and normalization disabled - they were causing issues
        # with close-mic speech recognition. Keep audio as-is for Moonshine.

        # Process
        inputs = processor(audio_array, sampling_rate=16000, return_tensors="pt")
        inputs = {k: v.to(device) for k, v in inputs.items()}

        with torch.no_grad():
            generated_ids = model.generate(**inputs, max_new_tokens=256)

        text = processor.batch_decode(generated_ids, skip_special_tokens=True)[0]

        elapsed = time.time() - start
        log(f"Direct transcribed {duration:.1f}s in {elapsed:.2f}s: '{text[:50]}'" if len(text) > 50 else f"Direct transcribed {duration:.1f}s in {elapsed:.2f}s: '{text}'")

        return {
            "text": text.strip(),
            "language": language or "en",
            "duration": duration,
            "elapsed": elapsed,
            "segments": [{
                "start": 0,
                "end": duration,
                "text": text.strip(),
            }] if text.strip() else [],
        }
    except Exception as e:
        log(f"Direct transcription error: {e}")
        import traceback
        traceback.print_exc(file=sys.stderr)
        return {"error": str(e)}


def transcribe(audio_path: str, model_size: str = "tiny", language: Optional[str] = None) -> Dict[str, Any]:
    """Transcribe audio file (prefers transformers over ONNX)."""
    try:
        start = time.time()

        if TRANSFORMERS_AVAILABLE:
            result = transcribe_with_transformers(audio_path, model_size, language)
        elif ONNX_AVAILABLE:
            result = transcribe_with_onnx(audio_path, model_size, language)
        else:
            return {"error": "No transcription backend available"}

        elapsed = time.time() - start
        result["elapsed"] = elapsed

        text = result.get("text", "")
        duration = result.get("duration", 0)
        log(f"Transcribed {duration:.1f}s audio in {elapsed:.2f}s: '{text[:50]}...' " if len(text) > 50 else f"Transcribed {duration:.1f}s audio in {elapsed:.2f}s: '{text}'")

        return result
    except Exception as e:
        log(f"Transcription error: {e}")
        import traceback
        traceback.print_exc(file=sys.stderr)
        return {"error": str(e)}


def main() -> int:
    log("Starting persistent Moonshine server...")

    # Log preprocessing capabilities
    if PREPROCESSING_AVAILABLE:
        status = get_preprocessing_status()
        log(f"Audio preprocessing: highpass={status.get('highpass_available', False)}, "
            f"denoise={status.get('denoise_available', False)}, "
            f"preemphasis={status.get('preemphasis_available', False)}")
    else:
        log("Audio preprocessing: not available (install scipy, noisereduce)")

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
        backend = "transformers" if TRANSFORMERS_AVAILABLE else "onnx"
        log(f"Using backend: {backend}")
        transcribe(preload_path, "base")  # Use base for better accuracy
        preload_elapsed = time.time() - preload_start
        log(f"Model preloaded in {preload_elapsed:.2f}s")
    except Exception as e:
        log(f"Preload failed: {e}")
        import traceback
        traceback.print_exc(file=sys.stderr)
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

        model = request.get("model", "tiny")
        language = request.get("language")
        sample_rate = request.get("sample_rate", 16000)

        # Check for direct audio data (base64 encoded PCM) - faster, skips file I/O
        audio_data = request.get("audio_data")
        if audio_data:
            try:
                audio_bytes = base64.b64decode(audio_data)
                result = transcribe_from_bytes(audio_bytes, model, language, sample_rate)
                result["id"] = request_id
                print(json.dumps(result), flush=True)
                continue
            except Exception as e:
                print(json.dumps({"id": request_id, "error": f"Failed to decode audio_data: {e}"}), flush=True)
                continue

        # Fallback to file-based transcription
        audio_path = request.get("audio_path")
        if not audio_path:
            print(json.dumps({"id": request_id, "error": "Missing audio_path or audio_data"}), flush=True)
            continue

        if not os.path.exists(audio_path):
            print(json.dumps({"id": request_id, "error": f"File not found: {audio_path}"}), flush=True)
            continue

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
