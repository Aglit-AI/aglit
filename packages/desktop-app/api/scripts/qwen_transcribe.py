#!/usr/bin/env python3
"""
One-shot NVIDIA Canary-Qwen-2.5B transcription script.

This loads the model fresh each time (slower than the server approach).
Use qwen_server.py for persistent/fast transcription.

Model: nvidia/canary-qwen-2.5b (2.5B params, #1 on Open ASR Leaderboard)
- WER: 5.63% (average), 1.60% (LibriSpeech clean)
- English only
- Optimal for audio <= 40s

Usage:
    python qwen_transcribe.py /path/to/audio.wav [--language en]

Output: JSON with transcription result
"""

import json
import sys
import os
import time
import argparse
import wave

# Suppress warnings
os.environ['TF_CPP_MIN_LOG_LEVEL'] = '3'


def log(msg: str) -> None:
    """Log to stderr (stdout is reserved for JSON output)."""
    print(f"[QwenSTT] {msg}", file=sys.stderr, flush=True)


def get_device():
    """Get the best available device for inference."""
    import torch
    if torch.cuda.is_available():
        return torch.device("cuda")
    elif hasattr(torch.backends, 'mps') and torch.backends.mps.is_available():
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
        try:
            import librosa
            y, sr = librosa.load(audio_path, sr=None)
            return len(y) / sr
        except Exception:
            return 0.0


def transcribe(audio_path: str) -> dict:
    """Transcribe audio file using Canary-Qwen-2.5B."""
    try:
        # Import here to get better error messages
        import torch
        from nemo.collections.speechlm2.models import SALM
    except ModuleNotFoundError as e:
        return {
            "error": f"NeMo toolkit not installed: {e}. Run: pip install 'nemo_toolkit[asr] @ git+https://github.com/NVIDIA/NeMo.git'"
        }

    try:
        start = time.time()

        device = get_device()
        log(f"Using device: {device}")

        # Load model
        log("Loading nvidia/canary-qwen-2.5b model...")
        model = SALM.from_pretrained('nvidia/canary-qwen-2.5b')
        if device.type == 'cuda':
            model = model.to(device)
        model.eval()

        load_time = time.time() - start
        log(f"Model loaded in {load_time:.2f}s")

        duration = get_audio_duration(audio_path)

        # Generate transcription
        infer_start = time.time()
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
        infer_time = time.time() - infer_start
        total_time = time.time() - start

        log(f"Transcribed {duration:.1f}s audio in {infer_time:.2f}s (total: {total_time:.2f}s)")

        return {
            "text": text.strip(),
            "language": "en",  # Canary-Qwen is English-only
            "duration": duration,
            "elapsed": total_time,
            "segments": [{
                "start": 0,
                "end": duration,
                "text": text.strip(),
            }] if text.strip() else [],
        }

    except Exception as e:
        log(f"Transcription error: {e}")
        import traceback
        traceback.print_exc(file=sys.stderr)
        return {"error": str(e)}


def main():
    parser = argparse.ArgumentParser(description='Transcribe audio using NVIDIA Canary-Qwen-2.5B')
    parser.add_argument('audio_path', help='Path to audio file')
    parser.add_argument('--language', '-l', default='en', help='Language hint (ignored, English only)')

    args = parser.parse_args()

    if not os.path.exists(args.audio_path):
        print(json.dumps({"error": f"File not found: {args.audio_path}"}))
        return 1

    result = transcribe(args.audio_path)
    print(json.dumps(result))

    return 0 if "error" not in result else 1


if __name__ == "__main__":
    sys.exit(main())
