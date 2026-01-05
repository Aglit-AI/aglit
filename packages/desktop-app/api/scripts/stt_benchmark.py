#!/usr/bin/env python3
"""
STT Benchmark: Compare Whisper vs Moonshine accuracy and speed.

Usage:
  python3 stt_benchmark.py [audio_file.wav]

If no audio file provided, generates test audio using TTS.
"""

import os
import sys
import time
import json
import tempfile
import subprocess
from pathlib import Path

# Find the script directory
SCRIPT_DIR = Path(__file__).parent

def run_whisper(audio_path: str, model: str = "small") -> dict:
    """Run Whisper transcription."""
    whisper_script = SCRIPT_DIR / "whisper_server.py"
    venv_python = Path.home() / ".aglit-ai-dev" / "python-venvs" / "whisper" / "bin" / "python3"

    if not venv_python.exists():
        venv_python = Path.home() / ".aglit-ai" / "python-venvs" / "whisper" / "bin" / "python3"

    start = time.time()

    # Run one-shot transcription
    cmd = [
        str(venv_python),
        "-c",
        f"""
import sys
sys.path.insert(0, '{SCRIPT_DIR}')
from faster_whisper import WhisperModel
import time

model = WhisperModel("{model}", device="auto", compute_type="auto")
start = time.time()
segments, info = model.transcribe("{audio_path}", language="en", vad_filter=False)
text = " ".join([s.text.strip() for s in segments])
elapsed = time.time() - start
print(f"TEXT: {{text}}")
print(f"TIME: {{elapsed:.2f}}")
print(f"LANG: {{info.language}} ({{info.language_probability:.2f}})")
"""
    ]

    try:
        result = subprocess.run(cmd, capture_output=True, text=True, timeout=60)
        output = result.stdout + result.stderr

        text = ""
        elapsed = time.time() - start
        for line in output.split("\n"):
            if line.startswith("TEXT: "):
                text = line[6:]
            elif line.startswith("TIME: "):
                elapsed = float(line[6:])

        return {"text": text, "time": elapsed, "error": None}
    except Exception as e:
        return {"text": "", "time": time.time() - start, "error": str(e)}


def run_moonshine(audio_path: str, model: str = "base") -> dict:
    """Run Moonshine transcription."""
    venv_python = Path.home() / ".aglit-ai-dev" / "python-venvs" / "moonshine" / "bin" / "python3"

    if not venv_python.exists():
        venv_python = Path.home() / ".aglit-ai" / "python-venvs" / "moonshine" / "bin" / "python3"

    start = time.time()

    cmd = [
        str(venv_python),
        "-c",
        f"""
import sys
import time
import wave
import numpy as np

# Load audio
with wave.open("{audio_path}", 'rb') as w:
    sample_rate = w.getframerate()
    frames = w.readframes(w.getnframes())
    audio = np.frombuffer(frames, dtype=np.int16).astype(np.float32) / 32768.0
    if w.getnchannels() == 2:
        audio = audio.reshape(-1, 2).mean(axis=1)

# Load model
from transformers import AutoProcessor, MoonshineForConditionalGeneration
import torch

device = torch.device("mps" if torch.backends.mps.is_available() else "cuda" if torch.cuda.is_available() else "cpu")
processor = AutoProcessor.from_pretrained("UsefulSensors/moonshine-{model}")
model = MoonshineForConditionalGeneration.from_pretrained("UsefulSensors/moonshine-{model}").to(device)

start = time.time()
inputs = processor(audio, sampling_rate=16000, return_tensors="pt")
inputs = {{k: v.to(device) for k, v in inputs.items()}}

with torch.no_grad():
    generated_ids = model.generate(**inputs, max_new_tokens=256)

text = processor.batch_decode(generated_ids, skip_special_tokens=True)[0]
elapsed = time.time() - start

print(f"TEXT: {{text}}")
print(f"TIME: {{elapsed:.2f}}")
"""
    ]

    try:
        result = subprocess.run(cmd, capture_output=True, text=True, timeout=120)
        output = result.stdout + result.stderr

        text = ""
        elapsed = time.time() - start
        for line in output.split("\n"):
            if line.startswith("TEXT: "):
                text = line[6:]
            elif line.startswith("TIME: "):
                elapsed = float(line[6:])

        return {"text": text, "time": elapsed, "error": None}
    except Exception as e:
        return {"text": "", "time": time.time() - start, "error": str(e)}


def generate_test_audio(text: str = "Hey Lucas, what time is it?") -> str:
    """Generate test audio using system TTS."""
    with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as f:
        output_path = f.name

    # Try macOS say command
    subprocess.run([
        "say", "-o", output_path, "--data-format=LEI16@16000", text
    ], check=True)

    return output_path


def get_audio_duration(audio_path: str) -> float:
    """Get audio duration in seconds."""
    import wave
    with wave.open(audio_path, 'rb') as w:
        return w.getnframes() / w.getframerate()


def main():
    print("=" * 60)
    print("STT Benchmark: Whisper vs Moonshine")
    print("=" * 60)

    # Get or generate test audio
    if len(sys.argv) > 1:
        audio_path = sys.argv[1]
        if not os.path.exists(audio_path):
            print(f"Error: File not found: {audio_path}")
            sys.exit(1)
        generated = False
    else:
        print("\nNo audio file provided. Generating test audio...")
        test_phrases = [
            "Hey Lucas, what time is it?",
            "Find top news on Yahoo",
            "What's the weather like today?",
        ]
        audio_path = generate_test_audio(test_phrases[0])
        generated = True
        print(f"Generated: {audio_path}")

    duration = get_audio_duration(audio_path)
    print(f"\nAudio duration: {duration:.2f}s")
    print("-" * 60)

    # Test Whisper models
    whisper_models = ["tiny", "small"]
    print("\n📊 WHISPER RESULTS:")
    for model in whisper_models:
        print(f"\n  Model: {model}")
        result = run_whisper(audio_path, model)
        if result["error"]:
            print(f"    ❌ Error: {result['error']}")
        else:
            rtf = result["time"] / duration if duration > 0 else 0
            print(f"    Text: \"{result['text']}\"")
            print(f"    Time: {result['time']:.2f}s (RTF: {rtf:.2f}x)")

    # Test Moonshine models
    moonshine_models = ["tiny", "base"]
    print("\n📊 MOONSHINE RESULTS:")
    for model in moonshine_models:
        print(f"\n  Model: {model}")
        result = run_moonshine(audio_path, model)
        if result["error"]:
            print(f"    ❌ Error: {result['error']}")
        else:
            rtf = result["time"] / duration if duration > 0 else 0
            print(f"    Text: \"{result['text']}\"")
            print(f"    Time: {result['time']:.2f}s (RTF: {rtf:.2f}x)")

    # Cleanup
    if generated:
        os.unlink(audio_path)

    print("\n" + "=" * 60)
    print("RTF = Real-Time Factor (lower is faster)")
    print("RTF < 1.0 means faster than real-time")
    print("=" * 60)


if __name__ == "__main__":
    main()
