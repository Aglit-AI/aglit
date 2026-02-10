#!/usr/bin/env python3
"""
Persistent Whisper STT server.

Uses mlx-whisper on macOS (Apple Silicon GPU acceleration) or openai-whisper
on Windows/Linux (PyTorch with optional CUDA GPU acceleration).

Keeps the model loaded in memory and processes transcription requests via stdin/stdout.
This avoids the ~1.5-2.5s model loading time on each transcription.

Protocol:
- Reads JSON requests from stdin (one per line)
- Writes JSON responses to stdout (one per line)
- Request: {"id": "uuid", "audio_path": "/path/to/file.wav", "model": "base", "language": "en"}
- Response: {"id": "uuid", "text": "...", "language": "en", "duration": 1.5, "elapsed": 0.15, "segments": [...]}
- Error: {"id": "uuid", "error": "message"}
"""

import json
import sys
import os
import time
import wave
from typing import Optional, Dict, Any, Tuple
import numpy as np

# Suppress warnings
os.environ['TF_CPP_MIN_LOG_LEVEL'] = '3'

# IMPORTANT: stdout is reserved for the JSON protocol (ready + responses). Some dependencies
# (notably huggingface_hub/tqdm during model downloads) can emit progress to stdout, which
# will break the Node-side JSON parser and cause the STT server to "hang" until timeout.
# Disable progress/telemetry as early as possible (before importing mlx_whisper).
os.environ.setdefault('HF_HUB_DISABLE_PROGRESS_BARS', '1')
os.environ.setdefault('HF_HUB_DISABLE_TELEMETRY', '1')
os.environ.setdefault('TQDM_DISABLE', '1')

# HF_HUB_OFFLINE is set AFTER the first successful model load (in main())
# to allow initial downloads while avoiding network checks on subsequent runs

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


# Enable verbose logging with AGLIT_STT_DEBUG=1
VERBOSE_LOG = os.environ.get('AGLIT_STT_DEBUG', '0') == '1'


def log(msg: str, verbose: bool = False) -> None:
    """Log to stderr (stdout is reserved for responses)."""
    if verbose and not VERBOSE_LOG:
        return
    print(f"[WhisperServer] {msg}", file=sys.stderr, flush=True)


def fast_load_audio(audio_path: str, target_sr: int = 16000) -> Tuple[np.ndarray, int]:
    """
    Fast audio loading optimized for voice-websocket WAV files.
    Uses stdlib wave module for WAV files instead of librosa.
    """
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

            # Resample if needed
            if sample_rate != target_sr:
                try:
                    import scipy.signal
                    audio = scipy.signal.resample(audio, int(len(audio) * target_sr / sample_rate))
                except ImportError:
                    import librosa
                    audio = librosa.resample(audio, orig_sr=sample_rate, target_sr=target_sr)
                sample_rate = target_sr

            return audio.astype(np.float32), sample_rate
        except Exception as e:
            log(f"Fast WAV load failed, falling back to librosa: {e}")

    # Fallback to librosa for non-WAV or if fast path fails
    import librosa
    return librosa.load(audio_path, sr=target_sr)


# ============================================================================
# Backend selection: mlx-whisper (macOS Apple Silicon) or openai-whisper (cross-platform)
# ============================================================================
BACKEND = None  # 'mlx' or 'openai'

try:
    import mlx_whisper
    BACKEND = 'mlx'
    log("Using mlx-whisper (Apple Silicon GPU)")
except ImportError:
    pass

if BACKEND is None:
    try:
        import whisper as openai_whisper
        BACKEND = 'openai'
        _device = "cuda" if hasattr(openai_whisper, 'available_models') else "cpu"
        try:
            import torch
            _device = "cuda" if torch.cuda.is_available() else "cpu"
        except ImportError:
            _device = "cpu"
        log(f"Using openai-whisper (device={_device})")
    except ImportError:
        pass

if BACKEND is None:
    print(json.dumps({"error": "No whisper backend found. Install mlx-whisper (macOS) or openai-whisper.", "fatal": True}), flush=True)
    sys.exit(1)


# Model name mapping: size -> HuggingFace repo (for mlx-whisper)
MLX_MODEL_REPOS = {
    "tiny": "mlx-community/whisper-tiny-mlx",
    "base": "mlx-community/whisper-base-mlx",
    "small": "mlx-community/whisper-small-mlx",
    "medium": "mlx-community/whisper-medium-mlx",
    "large": "mlx-community/whisper-large-v3-mlx",
    "large-v2": "mlx-community/whisper-large-v2-mlx",
    "large-v3": "mlx-community/whisper-large-v3-mlx",
    "turbo": "mlx-community/whisper-large-v3-turbo",
}

# OpenAI whisper model names (direct model size strings)
OPENAI_MODEL_NAMES = {
    "tiny": "tiny",
    "base": "base",
    "small": "small",
    "medium": "medium",
    "large": "large",
    "large-v2": "large",
    "large-v3": "large",
    "turbo": "turbo",
}

# Track which model is currently loaded
_current_model: Optional[str] = None
_openai_model = None  # Cached openai-whisper model instance


def get_model_repo(model_size: str) -> str:
    """Get HuggingFace repo for model size (mlx-whisper)."""
    return MLX_MODEL_REPOS.get(model_size, MLX_MODEL_REPOS["small"])


def ensure_model_loaded(model_size: str) -> str:
    """Ensure the model is loaded and return the repo path or model name."""
    global _current_model, _openai_model

    if BACKEND == 'mlx':
        repo = get_model_repo(model_size)
        if _current_model != repo:
            log(f"Loading model: {model_size} ({repo})")
            _current_model = repo
        return repo
    else:
        model_name = OPENAI_MODEL_NAMES.get(model_size, "small")
        if _current_model != model_name:
            log(f"Loading model: {model_size} ({model_name})")
            _openai_model = openai_whisper.load_model(model_name, device=_device)
            _current_model = model_name
        return model_name


def transcribe_buffer(
    audio_data_b64: str,
    model_size: str = "base",
    language: Optional[str] = None,
    sample_rate: int = 16000,
    disable_vad: bool = False
) -> Dict[str, Any]:
    """Transcribe audio directly from base64-encoded PCM buffer (16-bit, mono).

    Args:
        disable_vad: If True, disable Whisper's internal VAD filter. Useful when
                     the caller has already done VAD and wants all audio transcribed.
    """
    import base64
    import tempfile

    try:
        start = time.time()

        # Decode base64 to bytes
        audio_bytes = base64.b64decode(audio_data_b64)

        # Convert bytes to numpy array (16-bit signed PCM -> float32)
        audio_array = np.frombuffer(audio_bytes, dtype=np.int16).astype(np.float32) / 32768.0
        duration = len(audio_array) / sample_rate

        # Resample if not 16kHz
        if sample_rate != 16000:
            try:
                import scipy.signal
                audio_array = scipy.signal.resample(audio_array, int(len(audio_array) * 16000 / sample_rate))
            except ImportError:
                import librosa
                audio_array = librosa.resample(audio_array, orig_sr=sample_rate, target_sr=16000)

        # Apply audio preprocessing
        if PREPROCESSING_AVAILABLE:
            # High-pass, pre-emphasis, and Silero VAD apply to all languages.
            # Spectral denoising is disabled by default (harms Whisper accuracy).
            audio_array = preprocess_audio(
                audio_array, sr=16000, verbose=False,
                # Only enable high-pass/pre-emphasis for English (can corrupt tonal languages)
                enable_highpass=(language == 'en'),
                enable_preemphasis=(language == 'en'),
                # Silero VAD is safe for all languages
                enable_silero_vad=True,
            )

        # mlx-whisper requires a file path, so write to temp file
        # TODO: Check if mlx-whisper supports numpy arrays directly in future versions
        with tempfile.NamedTemporaryFile(suffix='.wav', delete=False) as f:
            temp_path = f.name
            # Write WAV file
            with wave.open(temp_path, 'w') as wf:
                wf.setnchannels(1)
                wf.setsampwidth(2)
                wf.setframerate(16000)
                wf.writeframes((audio_array * 32767).astype(np.int16).tobytes())

        try:
            model_id = ensure_model_loaded(model_size)

            if BACKEND == 'mlx':
                # Transcribe with mlx-whisper (optimized for Apple Silicon)
                result = mlx_whisper.transcribe(
                    temp_path,
                    path_or_hf_repo=model_id,
                    language=language,
                    word_timestamps=False,
                    temperature=0.0,
                    condition_on_previous_text=False,
                )
            else:
                # Transcribe with openai-whisper (PyTorch, cross-platform)
                result = _openai_model.transcribe(
                    temp_path,
                    language=language,
                    word_timestamps=False,
                    temperature=0.0,
                    condition_on_previous_text=False,
                    fp16=(_device == "cuda"),
                )
        finally:
            # Clean up temp file
            if os.path.exists(temp_path):
                os.remove(temp_path)

        text = result.get("text", "").strip()
        elapsed = time.time() - start

        # Extract language info
        detected_lang = result.get("language", language or "en")

        # Build segments from mlx-whisper output
        segments = []
        for seg in result.get("segments", []):
            seg_data = {
                "start": seg.get("start", 0),
                "end": seg.get("end", 0),
                "text": seg.get("text", "").strip(),
            }
            if "no_speech_prob" in seg:
                seg_data["no_speech_prob"] = seg["no_speech_prob"]
            if "avg_logprob" in seg:
                seg_data["avg_logprob"] = seg["avg_logprob"]
            segments.append(seg_data)

        log(f"Buffer transcribed {duration:.1f}s audio in {elapsed:.2f}s: lang={detected_lang}", verbose=True)
        if len(text) > 50:
            log(f"  Text: '{text[:50]}...'", verbose=True)

        return {
            "text": text,
            "language": detected_lang,
            "language_probability": 1.0,  # mlx-whisper doesn't expose this
            "duration": duration,
            "elapsed": elapsed,
            "segments": segments,
        }
    except Exception as e:
        log(f"Buffer transcription error: {e}")
        import traceback
        traceback.print_exc(file=sys.stderr)
        return {"error": str(e)}


def transcribe(audio_path: str, model_size: str = "base", language: Optional[str] = None) -> Dict[str, Any]:
    """Transcribe audio file using mlx-whisper."""
    try:
        start = time.time()

        # Get audio duration
        audio_array, sr = fast_load_audio(audio_path, target_sr=16000)
        duration = len(audio_array) / sr

        # Apply audio preprocessing
        # High-pass and pre-emphasis can corrupt tonal languages (Chinese, Korean, Japanese),
        # so they are only enabled for English. Silero VAD is safe for all languages.
        preprocessed_path = None
        if PREPROCESSING_AVAILABLE:
            audio_array = preprocess_audio(
                audio_array, sr=16000, verbose=False,
                enable_highpass=(language == 'en'),
                enable_preemphasis=(language == 'en'),
                enable_silero_vad=True,
            )
            # Write preprocessed audio to temp file
            import tempfile
            with tempfile.NamedTemporaryFile(suffix='.wav', delete=False) as f:
                preprocessed_path = f.name
                with wave.open(preprocessed_path, 'w') as wf:
                    wf.setnchannels(1)
                    wf.setsampwidth(2)
                    wf.setframerate(16000)
                    wf.writeframes((audio_array * 32767).astype(np.int16).tobytes())
            audio_path = preprocessed_path

        try:
            model_id = ensure_model_loaded(model_size)

            if BACKEND == 'mlx':
                # Transcribe with mlx-whisper (optimized for Apple Silicon)
                result = mlx_whisper.transcribe(
                    audio_path,
                    path_or_hf_repo=model_id,
                    language=language,
                    word_timestamps=False,
                    temperature=0.0,
                    condition_on_previous_text=False,
                )
            else:
                # Transcribe with openai-whisper (PyTorch, cross-platform)
                result = _openai_model.transcribe(
                    audio_path,
                    language=language,
                    word_timestamps=False,
                    temperature=0.0,
                    condition_on_previous_text=False,
                    fp16=(_device == "cuda"),
                )
        finally:
            # Clean up preprocessed temp file
            if preprocessed_path and os.path.exists(preprocessed_path):
                os.remove(preprocessed_path)

        text = result.get("text", "").strip()
        elapsed = time.time() - start

        # Extract language info
        detected_lang = result.get("language", language or "en")

        # Build segments from mlx-whisper output
        segments = []
        for seg in result.get("segments", []):
            seg_data = {
                "start": seg.get("start", 0),
                "end": seg.get("end", 0),
                "text": seg.get("text", "").strip(),
            }
            if "no_speech_prob" in seg:
                seg_data["no_speech_prob"] = seg["no_speech_prob"]
            if "avg_logprob" in seg:
                seg_data["avg_logprob"] = seg["avg_logprob"]
            segments.append(seg_data)

        log(f"Transcribed {duration:.1f}s audio in {elapsed:.2f}s: detected_lang={detected_lang}")
        if len(text) > 50:
            log(f"  Text: '{text[:50]}...'")

        return {
            "text": text,
            "language": detected_lang,
            "language_probability": 1.0,  # mlx-whisper doesn't expose this
            "duration": duration,
            "elapsed": elapsed,
            "segments": segments,
        }
    except Exception as e:
        log(f"Transcription error: {e}")
        import traceback
        traceback.print_exc(file=sys.stderr)
        return {"error": str(e)}


def main() -> int:
    backend_label = "mlx-whisper, Apple Silicon GPU" if BACKEND == 'mlx' else f"openai-whisper, device={_device}"
    log(f"Starting persistent Whisper server ({backend_label})...")

    # Log preprocessing capabilities
    if PREPROCESSING_AVAILABLE:
        status = get_preprocessing_status()
        log(f"Audio preprocessing: highpass={status.get('highpass_available', False)}, "
            f"denoise={status.get('denoise_available', False)} (enabled={status.get('denoise_enabled', False)}), "
            f"preemphasis={status.get('preemphasis_available', False)}, "
            f"silero_vad={status.get('silero_vad_available', False)}")
    else:
        log("Audio preprocessing: not available")

    # Preload model with a dummy transcription.
    # In smoke tests / fast startup modes, we allow skipping preload so we don't force a
    # Hugging Face model download just to validate the server protocol.
    skip_preload = os.environ.get("AGLIT_WHISPER_SKIP_PRELOAD", "").strip().lower() in ("1", "true", "yes")
    preload_start = time.time()
    preload_time = None

    if skip_preload:
        log("Skipping model preload (AGLIT_WHISPER_SKIP_PRELOAD=1)")
    else:
        log("Preloading model...")

        # Create a tiny silent WAV for preloading
        import struct
        import tempfile

        preload_path = os.path.join(tempfile.gettempdir(), "whisper_preload.wav")
        sample_rate = 16000
        num_samples = int(sample_rate * 0.1)  # 0.1 seconds

        with wave.open(preload_path, 'w') as wf:
            wf.setnchannels(1)
            wf.setsampwidth(2)
            wf.setframerate(sample_rate)
            wf.writeframes(struct.pack('<' + 'h' * num_samples, *([0] * num_samples)))

        # Preload the model specified by AGLIT_STT_MODEL env var (or "small" default)
        # Only load ONE model to conserve memory on consumer hardware
        preload_model = os.environ.get("AGLIT_STT_MODEL", "small")
        try:
            log(f"Preloading model: {preload_model}")
            transcribe(preload_path, preload_model)
            preload_time = time.time() - preload_start
            log(f"Model {preload_model} preloaded in {preload_time:.2f}s")
        except Exception as e:
            log(f"Preload failed: {e}")
            import traceback
            traceback.print_exc(file=sys.stderr)
        finally:
            if os.path.exists(preload_path):
                os.remove(preload_path)

        # Now enable offline mode to skip network checks on subsequent loads
        os.environ['HF_HUB_OFFLINE'] = '1'

    # Signal ready (stdout is JSON protocol)
    print(
        json.dumps(
            {
                "ready": True,
                "backend": BACKEND,
                "preload_time": preload_time,
                "skipped_preload": bool(skip_preload),
            }
        ),
        flush=True,
    )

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

        if request.get("cmd") == "warmup":
            # Keep model warm by transcribing tiny silent audio
            # This prevents the first real transcription from being slow after idle
            warmup_start = time.time()
            try:
                # Create tiny silent audio (0.1s) and transcribe
                import base64
                silent_samples = int(16000 * 0.1)  # 0.1 seconds
                silent_audio = b'\x00\x00' * silent_samples  # 16-bit silence
                audio_b64 = base64.b64encode(silent_audio).decode('ascii')
                model = request.get("model") or os.environ.get("AGLIT_STT_MODEL", "small")
                transcribe_buffer(audio_b64, model, "en", 16000, True)
                warmup_elapsed = time.time() - warmup_start
                log(f"Warmup complete in {warmup_elapsed:.2f}s", verbose=True)
                print(json.dumps({"id": request_id, "warmup": True, "elapsed": warmup_elapsed}), flush=True)
            except Exception as e:
                log(f"Warmup failed: {e}")
                print(json.dumps({"id": request_id, "warmup": False, "error": str(e)}), flush=True)
            continue

        if request.get("cmd") == "shutdown":
            log("Shutdown requested")
            print(json.dumps({"id": request_id, "shutdown": True}), flush=True)
            break

        audio_path = request.get("audio_path")
        audio_data = request.get("audio_data")  # base64-encoded PCM buffer

        if not audio_path and not audio_data:
            print(json.dumps({"id": request_id, "error": "Missing audio_path or audio_data"}), flush=True)
            continue

        # Use same default model as preload to avoid cold starts
        default_model = os.environ.get("AGLIT_STT_MODEL", "small")
        model = request.get("model") or default_model
        language = request.get("language")

        if audio_data:
            # Handle direct buffer transcription (faster, no file I/O)
            sample_rate = request.get("sample_rate", 16000)
            disable_vad = request.get("disable_vad", False)
            log(f"Transcribe buffer: model={model}, language={language or 'AUTO-DETECT'}, sample_rate={sample_rate}, disable_vad={disable_vad}")
            result = transcribe_buffer(audio_data, model, language, sample_rate, disable_vad)
        else:
            # Handle file-based transcription
            if not os.path.exists(audio_path):
                print(json.dumps({"id": request_id, "error": f"File not found: {audio_path}"}), flush=True)
                continue

            log(f"Transcribe file: model={model}, language={language or 'AUTO-DETECT'}, path={audio_path}")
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
