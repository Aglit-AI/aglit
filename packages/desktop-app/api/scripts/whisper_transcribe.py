#!/usr/bin/env python3
"""Whisper speech-to-text transcription bridge."""

import argparse
import json
import sys

try:
    import whisper
except ModuleNotFoundError as exc:
    sys.stdout.write(json.dumps({
        "error": (
            "Whisper is required (install with `pip install openai-whisper`). "
            f"Import failure: {exc}"
        ),
        "error_code": "WHISPER_MISSING"
    }))
    sys.stdout.flush()
    sys.exit(1)


def transcribe_audio(audio_path: str, model_name: str = "base", language: str | None = None) -> dict:
    """
    Transcribe audio file using Whisper.

    Args:
        audio_path: Path to audio file (supports mp3, wav, webm, flac, etc.)
        model_name: Whisper model to use (tiny, base, small, medium, large, turbo)
        language: Optional language code (e.g., 'en', 'es', 'fr')

    Returns:
        Dictionary with transcription result
    """
    try:
        # Load model (will auto-download if not cached)
        model = whisper.load_model(model_name)

        # Transcribe
        result = model.transcribe(
            audio_path,
            language=language,
            fp16=False  # Disable FP16 for better compatibility
        )

        return {
            "text": result["text"].strip(),
            "language": result.get("language"),
            "segments": [
                {
                    "start": seg["start"],
                    "end": seg["end"],
                    "text": seg["text"].strip()
                }
                for seg in result.get("segments", [])
            ]
        }
    except Exception as e:
        raise RuntimeError(f"Transcription failed: {str(e)}")


def main() -> int:
    parser = argparse.ArgumentParser(description="Whisper speech-to-text transcription")
    parser.add_argument("audio_path", help="Path to audio file")
    parser.add_argument("--model", default="base", choices=["tiny", "base", "small", "medium", "large", "turbo"],
                      help="Whisper model to use (default: base)")
    parser.add_argument("--language", help="Language code (e.g., en, es, fr). Auto-detect if not specified.")

    args = parser.parse_args()

    result = transcribe_audio(args.audio_path, args.model, args.language)

    sys.stdout.write(json.dumps(result, ensure_ascii=False))
    sys.stdout.flush()
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as exc:
        payload = {"error": str(exc)}
        sys.stdout.write(json.dumps(payload, ensure_ascii=False))
        sys.stdout.flush()
        raise
