#!/usr/bin/env python3
"""
Speech-to-text transcription using Moonshine.

Moonshine is 5-15x faster than Whisper with comparable accuracy.
Optimized for real-time, low-latency voice applications.

Supports:
- English (moonshine/tiny, moonshine/base)
- Multilingual: Arabic, Chinese, Japanese, Korean, Spanish, Ukrainian, Vietnamese
"""

import argparse
import json
import sys
import os
import wave
from typing import Optional, Generator, Tuple
import numpy as np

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
    Fast audio loading using stdlib wave module for WAV files.
    Falls back to librosa for other formats.
    """
    if audio_path.lower().endswith('.wav'):
        try:
            with wave.open(audio_path, 'rb') as w:
                sample_rate = w.getframerate()
                n_channels = w.getnchannels()
                sample_width = w.getsampwidth()
                frames = w.readframes(w.getnframes())

            if sample_width == 2:
                audio = np.frombuffer(frames, dtype=np.int16).astype(np.float32) / 32768.0
            elif sample_width == 4:
                audio = np.frombuffer(frames, dtype=np.int32).astype(np.float32) / 2147483648.0
            else:
                raise ValueError(f"Unsupported sample width: {sample_width}")

            if n_channels == 2:
                audio = audio.reshape(-1, 2).mean(axis=1)
            elif n_channels > 2:
                audio = audio.reshape(-1, n_channels).mean(axis=1)

            if sample_rate != target_sr:
                import librosa
                audio = librosa.resample(audio, orig_sr=sample_rate, target_sr=target_sr)
                sample_rate = target_sr

            return audio.astype(np.float32), sample_rate
        except Exception:
            pass  # Fall through to librosa

    import librosa
    return librosa.load(audio_path, sr=target_sr)


# Check for moonshine backends
# Prefer transformers over ONNX because ONNX models are currently broken
TRANSFORMERS_MOONSHINE_AVAILABLE = False
try:
    from transformers import AutoProcessor, MoonshineForConditionalGeneration
    import torch
    import librosa
    TRANSFORMERS_MOONSHINE_AVAILABLE = True
except ModuleNotFoundError:
    pass

# ONNX as fallback (currently broken - always returns empty)
MOONSHINE_AVAILABLE = False
try:
    import moonshine_onnx
    MOONSHINE_AVAILABLE = True
except ModuleNotFoundError:
    pass


# Moonshine supported languages
SUPPORTED_LANGUAGES = {
    "en": "english",
    "ar": "arabic",
    "zh": "chinese",
    "ja": "japanese",
    "ko": "korean",
    "es": "spanish",
    "uk": "ukrainian",
    "vi": "vietnamese",
}

# Model cache
_model_cache = {}
_processor_cache = {}


def get_model_name(model_size: str = "tiny", language: str = "en") -> str:
    """Get the Moonshine model identifier.

    Moonshine only supports 'tiny' and 'base' models.
    If a Whisper-only model is requested (small/medium/large/turbo),
    it falls back to 'base'.
    """
    # Moonshine only supports tiny and base
    if model_size not in ("tiny", "base"):
        print(f"⚠️ Moonshine does not support '{model_size}' model, falling back to 'base'", file=sys.stderr)
        model_size = "base"

    base = f"moonshine/{model_size}"
    if language and language != "en":
        # Check if language-specific model exists
        lang_code = language[:2].lower()
        if lang_code in SUPPORTED_LANGUAGES and lang_code != "en":
            return f"{base}-{lang_code}"
    return base


def get_hf_model_name(model_size: str = "tiny") -> str:
    """Get the HuggingFace model identifier."""
    return f"UsefulSensors/moonshine-{model_size}"


def transcribe_with_onnx(
    audio_path: str,
    model_size: str = "tiny",
    language: Optional[str] = None,
) -> dict:
    """Transcribe using the ONNX runtime (fastest)."""
    import wave

    model_name = get_model_name(model_size, language or "en")

    try:
        # Debug: Log audio file info
        try:
            with wave.open(audio_path, 'rb') as wf:
                channels = wf.getnchannels()
                sample_width = wf.getsampwidth()
                frame_rate = wf.getframerate()
                n_frames = wf.getnframes()
                duration = n_frames / frame_rate
                print(f"🎤 [Moonshine] Audio: {audio_path}", file=sys.stderr)
                print(f"🎤 [Moonshine] Format: {channels}ch, {sample_width*8}bit, {frame_rate}Hz, {n_frames} frames ({duration:.2f}s)", file=sys.stderr)
        except Exception as e:
            print(f"⚠️ [Moonshine] Could not read audio info: {e}", file=sys.stderr)

        print(f"🎤 [Moonshine] Transcribing with model: {model_name}", file=sys.stderr)
        result = moonshine_onnx.transcribe(audio_path, model_name)
        print(f"🎤 [Moonshine] Raw result: {result}", file=sys.stderr)

        # Result is a list with the transcription text
        text = result[0] if result else ""

        return {
            "text": text.strip(),
            "language": language or "en",
            "language_probability": 1,  # Moonshine doesn't provide this
            "duration": duration if 'duration' in dir() else 0,
            "segments": [{
                "start": 0,
                "end": duration if 'duration' in dir() else 0,
                "text": text.strip(),
            }] if text.strip() else [],
        }
    except Exception as e:
        print(f"❌ [Moonshine] Error: {e}", file=sys.stderr)
        import traceback
        traceback.print_exc(file=sys.stderr)
        return {"error": str(e)}


def transcribe_with_transformers(
    audio_path: str,
    model_size: str = "tiny",
    language: Optional[str] = None,
) -> dict:
    """Transcribe using HuggingFace Transformers (more features but slower)."""
    global _model_cache, _processor_cache

    hf_model_name = get_hf_model_name(model_size)

    # Load model and processor (cached)
    if hf_model_name not in _processor_cache:
        _processor_cache[hf_model_name] = AutoProcessor.from_pretrained(hf_model_name)
    if hf_model_name not in _model_cache:
        _model_cache[hf_model_name] = MoonshineForConditionalGeneration.from_pretrained(hf_model_name)

    processor = _processor_cache[hf_model_name]
    model = _model_cache[hf_model_name]

    # Load audio (fast path for WAV files)
    audio_array, sr = fast_load_audio(audio_path, target_sr=16000)

    # Apply audio preprocessing (high-pass filter, denoise, pre-emphasis)
    if PREPROCESSING_AVAILABLE:
        audio_array = preprocess_audio(audio_array, sr=sr, verbose=False)

    # Process
    inputs = processor(audio_array, sampling_rate=16000, return_tensors="pt")

    with torch.no_grad():
        generated_ids = model.generate(**inputs, max_new_tokens=256)

    text = processor.batch_decode(generated_ids, skip_special_tokens=True)[0]

    return {
        "text": text.strip(),
        "language": language or "en",
        "segments": [{
            "start": 0,
            "end": len(audio_array) / sr,
            "text": text.strip(),
        }] if text.strip() else [],
    }


def transcribe_audio(
    audio_path: str,
    model_size: str = "tiny",
    language: Optional[str] = None,
) -> dict:
    """Transcribe audio file using Moonshine (auto-selects best backend).

    NOTE: Prefer transformers over ONNX because the ONNX models are currently
    broken (always return empty results). The transformers backend works correctly.
    """
    if TRANSFORMERS_MOONSHINE_AVAILABLE:
        return transcribe_with_transformers(audio_path, model_size, language)
    elif MOONSHINE_AVAILABLE:
        return transcribe_with_onnx(audio_path, model_size, language)
    else:
        return {
            "error": (
                "Moonshine is not installed. Install with: "
                "pip install transformers torch librosa"
            ),
            "error_code": "MOONSHINE_MISSING"
        }


def transcribe_streaming(
    audio_path: str,
    model_size: str = "tiny",
    language: Optional[str] = None,
) -> Generator[dict, None, None]:
    """Stream transcription results (Moonshine processes fast enough for pseudo-streaming)."""
    # Moonshine doesn't have native streaming, but it's fast enough that
    # we can just transcribe and emit the result

    yield {
        "type": "info",
        "language": language or "en",
    }

    result = transcribe_audio(audio_path, model_size, language)

    if "error" in result:
        yield {"type": "error", "message": result["error"]}
    elif result.get("text"):
        yield {
            "type": "segment",
            "start": 0,
            "end": 0,
            "text": result["text"],
        }

    yield {"type": "done"}


def main() -> int:
    parser = argparse.ArgumentParser(description="Moonshine speech-to-text transcription")
    parser.add_argument("audio_path", nargs="?", help="Path to audio file")
    parser.add_argument(
        "--model", default="tiny",
        choices=["tiny", "base"],
        help="Moonshine model to use (default: tiny)"
    )
    parser.add_argument("--language", help="Language code (e.g., en, ko, ja)")
    parser.add_argument("--streaming", action="store_true", help="Streaming mode (JSONL output)")
    parser.add_argument("--list-languages", action="store_true", help="List supported languages")
    parser.add_argument("--check", action="store_true", help="Check if Moonshine is available")

    args = parser.parse_args()

    if args.check:
        sys.stdout.write(json.dumps({
            "available": MOONSHINE_AVAILABLE or TRANSFORMERS_MOONSHINE_AVAILABLE,
            "backend": "onnx" if MOONSHINE_AVAILABLE else ("transformers" if TRANSFORMERS_MOONSHINE_AVAILABLE else None),
        }))
        sys.stdout.flush()
        return 0

    if args.list_languages:
        sys.stdout.write(json.dumps({
            "count": len(SUPPORTED_LANGUAGES),
            "languages": SUPPORTED_LANGUAGES,
            "available": MOONSHINE_AVAILABLE or TRANSFORMERS_MOONSHINE_AVAILABLE,
            "backend": "onnx" if MOONSHINE_AVAILABLE else ("transformers" if TRANSFORMERS_MOONSHINE_AVAILABLE else None),
        }, ensure_ascii=False))
        sys.stdout.flush()
        return 0

    if not args.audio_path:
        sys.stdout.write(json.dumps({"error": "Audio path is required"}))
        sys.stdout.flush()
        return 1

    if not os.path.exists(args.audio_path):
        sys.stdout.write(json.dumps({"error": f"File not found: {args.audio_path}"}))
        sys.stdout.flush()
        return 1

    try:
        if args.streaming:
            for item in transcribe_streaming(
                args.audio_path,
                model_size=args.model,
                language=args.language,
            ):
                sys.stdout.write(json.dumps(item, ensure_ascii=False) + "\n")
                sys.stdout.flush()
        else:
            result = transcribe_audio(
                args.audio_path,
                model_size=args.model,
                language=args.language,
            )
            sys.stdout.write(json.dumps(result, ensure_ascii=False))
            sys.stdout.flush()

        return 0

    except Exception as exc:
        sys.stdout.write(json.dumps({"error": str(exc)}, ensure_ascii=False))
        sys.stdout.flush()
        return 1


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as exc:
        sys.stdout.write(json.dumps({"error": str(exc)}, ensure_ascii=False))
        sys.stdout.flush()
        raise
