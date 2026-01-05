#!/usr/bin/env python3
"""
Persistent Whisper STT server (using faster-whisper).

Keeps the model loaded in memory and processes transcription requests via stdin/stdout.
This avoids the ~1.5-2.5s model loading time on each transcription.

Protocol (same as moonshine_server.py):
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


def log(msg: str) -> None:
    """Log to stderr (stdout is reserved for responses)."""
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


# Check for faster-whisper
try:
    from faster_whisper import WhisperModel
    WHISPER_AVAILABLE = True
except ImportError:
    WHISPER_AVAILABLE = False
    print(json.dumps({"error": "faster-whisper not installed", "fatal": True}), flush=True)
    sys.exit(1)


# Model cache
_model_cache: Dict[str, WhisperModel] = {}


def get_device() -> str:
    """Get the best available device for faster-whisper."""
    # faster-whisper uses different device strings
    try:
        import torch
        if torch.cuda.is_available():
            return "cuda"
        elif hasattr(torch.backends, 'mps') and torch.backends.mps.is_available():
            # MPS not directly supported by faster-whisper, use CPU
            return "cpu"
    except ImportError:
        pass
    return "cpu"


def get_compute_type() -> str:
    """Get the best compute type for the device."""
    device = get_device()
    if device == "cuda":
        return "float16"
    return "int8"  # Use int8 for CPU for better performance


def get_model(model_size: str = "base") -> WhisperModel:
    """Get or create a cached Whisper model."""
    global _model_cache

    if model_size not in _model_cache:
        device = get_device()
        compute_type = get_compute_type()
        log(f"Loading model: {model_size} on {device} ({compute_type})")

        _model_cache[model_size] = WhisperModel(
            model_size,
            device=device,
            compute_type=compute_type,
            download_root=None,  # Use default cache
        )
        log(f"Model {model_size} loaded")

    return _model_cache[model_size]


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

        model = get_model(model_size)

        # Apply audio preprocessing ONLY for English
        if PREPROCESSING_AVAILABLE and language == 'en':
            audio_array = preprocess_audio(audio_array, sr=16000, verbose=False)

        # Low-latency tuning
        beam_size_env = os.environ.get("AGLIT_STT_BEAM_SIZE")
        best_of_env = os.environ.get("AGLIT_STT_BEST_OF")
        try:
            beam_size = int(beam_size_env) if beam_size_env else 5
        except ValueError:
            beam_size = 5
        try:
            best_of = int(best_of_env) if best_of_env else 5
        except ValueError:
            best_of = 5

        # Use VAD filter unless explicitly disabled
        # Caller should disable VAD if they've already done speech detection
        use_vad = not disable_vad
        vad_params = dict(
            min_silence_duration_ms=500,
            speech_pad_ms=200,
        ) if use_vad else None

        segments_iter, info = model.transcribe(
            audio_array,
            language=language,
            beam_size=beam_size,
            best_of=best_of,
            temperature=0.0,
            vad_filter=use_vad,
            vad_parameters=vad_params,
        )

        # Collect segments
        segments = []
        full_text = []
        for segment in segments_iter:
            seg_data = {
                "start": segment.start,
                "end": segment.end,
                "text": segment.text.strip(),
            }
            if hasattr(segment, 'no_speech_prob'):
                seg_data["no_speech_prob"] = segment.no_speech_prob
            if hasattr(segment, 'avg_logprob'):
                seg_data["avg_logprob"] = segment.avg_logprob
            segments.append(seg_data)
            full_text.append(segment.text.strip())

        text = " ".join(full_text)
        elapsed = time.time() - start

        detected_lang = info.language if info else "unknown"
        lang_prob = info.language_probability if info else 0
        log(f"Buffer transcribed {duration:.1f}s audio in {elapsed:.2f}s: lang={detected_lang} (prob={lang_prob:.2f})")
        if len(text) > 50:
            log(f"  Text: '{text[:50]}...'")

        return {
            "text": text,
            "language": info.language if info else (language or "en"),
            "language_probability": info.language_probability if info else 1.0,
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
    """Transcribe audio file using faster-whisper."""
    try:
        start = time.time()

        model = get_model(model_size)

        # Load audio
        audio_array, sr = fast_load_audio(audio_path, target_sr=16000)
        duration = len(audio_array) / sr

        # Apply audio preprocessing ONLY for English
        # Preprocessing (high-pass, denoise, pre-emphasis) can corrupt tonal languages
        # like Chinese, Korean, and Japanese, causing Whisper to hallucinate English
        if PREPROCESSING_AVAILABLE and language == 'en':
            audio_array = preprocess_audio(audio_array, sr=sr, verbose=False)

        # Transcribe
        # Low-latency tuning: allow beam/best_of overrides via env to trade accuracy for speed
        beam_size_env = os.environ.get("AGLIT_STT_BEAM_SIZE")
        best_of_env = os.environ.get("AGLIT_STT_BEST_OF")
        try:
            beam_size = int(beam_size_env) if beam_size_env else 5
        except ValueError:
            beam_size = 5
        try:
            best_of = int(best_of_env) if best_of_env else 5
        except ValueError:
            best_of = 5

        segments_iter, info = model.transcribe(
            audio_array,
            language=language,
            beam_size=beam_size,
            best_of=best_of,
            temperature=0.0,
            vad_filter=True,  # Filter out non-speech
            vad_parameters=dict(
                min_silence_duration_ms=500,
                speech_pad_ms=200,
            ),
        )

        # Collect segments with confidence scores
        segments = []
        full_text = []
        for segment in segments_iter:
            seg_data = {
                "start": segment.start,
                "end": segment.end,
                "text": segment.text.strip(),
            }
            # Include confidence scores for filtering
            if hasattr(segment, 'no_speech_prob'):
                seg_data["no_speech_prob"] = segment.no_speech_prob
            if hasattr(segment, 'avg_logprob'):
                seg_data["avg_logprob"] = segment.avg_logprob
            segments.append(seg_data)
            full_text.append(segment.text.strip())

        text = " ".join(full_text)
        elapsed = time.time() - start

        detected_lang = info.language if info else "unknown"
        lang_prob = info.language_probability if info else 0
        log(f"Transcribed {duration:.1f}s audio in {elapsed:.2f}s: detected_lang={detected_lang} (prob={lang_prob:.2f})")
        if len(text) > 50:
            log(f"  Text: '{text[:50]}...'")

        return {
            "text": text,
            "language": info.language if info else (language or "en"),
            "language_probability": info.language_probability if info else 1.0,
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
    log("Starting persistent Whisper server (faster-whisper)...")

    # Log preprocessing capabilities
    if PREPROCESSING_AVAILABLE:
        status = get_preprocessing_status()
        log(f"Audio preprocessing: highpass={status.get('highpass_available', False)}, "
            f"denoise={status.get('denoise_available', False)}, "
            f"preemphasis={status.get('preemphasis_available', False)}")
    else:
        log("Audio preprocessing: not available")

    # Preload model with a dummy transcription
    log("Preloading model...")
    preload_start = time.time()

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
        preload_elapsed = time.time() - preload_start
        log(f"Model {preload_model} preloaded in {preload_elapsed:.2f}s")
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

        if request.get("cmd") == "warmup":
            # Keep model warm by transcribing tiny silent audio
            # This prevents the first real transcription from being slow after idle
            log("Warmup requested - running quick inference")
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
                log(f"Warmup complete in {warmup_elapsed:.2f}s")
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

        model = request.get("model", "base")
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
