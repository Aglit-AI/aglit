#!/usr/bin/env python3
"""
TTS Engine Benchmark Script

Compares three TTS engines:
1. kokoro_onnx (current production setup)
2. mlx_bark (Bark model ported to MLX)
3. mlx-audio Kokoro (Kokoro with MLX acceleration)

Usage:
    python3 tts_benchmark.py [--runs N] [--text "custom text"]
"""

import os
import sys
import time
import json
import argparse
import tempfile
from pathlib import Path

PLATFORM = sys.platform
VENV_ROOT = os.path.expanduser(f"~/.aglit-ai/python-venvs/{PLATFORM}")

def get_venv_python(env_name: str) -> str:
    bin_dir = "Scripts" if PLATFORM == "win32" else "bin"
    python_bin = "python.exe" if PLATFORM == "win32" else "python3"
    return os.path.join(VENV_ROOT, env_name, bin_dir, python_bin)

# Test phrases of varying lengths
TEST_PHRASES = [
    "Hello, how are you today?",  # Short
    "The quick brown fox jumps over the lazy dog near the riverbank.",  # Medium
    "In a world where technology advances at an unprecedented pace, we must carefully consider the implications of artificial intelligence on society, economy, and human relationships.",  # Long
]

WARMUP_PHRASE = "This is a warmup phrase for the TTS engine."

def benchmark_kokoro_onnx(text: str, output_path: str) -> dict:
    """Benchmark kokoro_onnx (our current production TTS)."""
    try:
        # Use the existing kokoro venv
        kokoro_python = get_venv_python("kokoro-tts")
        model_dir = os.path.join(VENV_ROOT, "kokoro-tts", "models")

        if not os.path.exists(kokoro_python):
            return {"error": "kokoro-tts venv not found", "latency_ms": None}
        if not os.path.exists(model_dir):
            return {"error": f"models not found at {model_dir}", "latency_ms": None}

        # Import via subprocess to isolate environments
        import subprocess

        # Escape text for embedding in script
        escaped_text = text.replace('\\', '\\\\').replace('"', '\\"').replace('\n', '\\n')

        script = f'''
import os
os.environ['TF_CPP_MIN_LOG_LEVEL'] = '3'
os.environ['OMP_NUM_THREADS'] = '4'
os.environ['OMP_WAIT_POLICY'] = 'PASSIVE'

import time
start = time.perf_counter()

from kokoro_onnx import Kokoro
import soundfile as sf

model_path = "{model_dir}/kokoro-v1.0.onnx"
voices_path = "{model_dir}/voices-v1.0.bin"

kokoro = Kokoro(model_path, voices_path)

# Enable CoreML for speedup
try:
    import onnxruntime as ort
    sess = ort.InferenceSession(
        model_path,
        providers=['CoreMLExecutionProvider', 'CPUExecutionProvider']
    )
    kokoro.sess = sess
except Exception:
    pass

load_time = time.perf_counter() - start

synth_start = time.perf_counter()
samples, sr = kokoro.create(
    text="{escaped_text}",
    voice="af_nicole",
    speed=1.0,
    lang="en-us"
)
synth_time = time.perf_counter() - synth_start

sf.write("{output_path}", samples, sr)
duration = len(samples) / sr

print(f"load_ms:{{load_time*1000:.1f}}")
print(f"synth_ms:{{synth_time*1000:.1f}}")
print(f"duration_s:{{duration:.2f}}")
'''

        result = subprocess.run(
            [kokoro_python, "-c", script],
            capture_output=True,
            text=True,
            timeout=120
        )

        if result.returncode != 0:
            return {"error": result.stderr[:500], "latency_ms": None}

        # Parse output
        metrics = {}
        for line in result.stdout.strip().split('\n'):
            if ':' in line:
                key, val = line.split(':', 1)
                try:
                    metrics[key] = float(val)
                except:
                    pass

        return {
            "load_ms": metrics.get("load_ms"),
            "synth_ms": metrics.get("synth_ms"),
            "latency_ms": metrics.get("synth_ms"),  # Use synth time as latency
            "duration_s": metrics.get("duration_s"),
            "error": None
        }

    except Exception as e:
        return {"error": str(e), "latency_ms": None}


def benchmark_mlx_bark(text: str, output_path: str) -> dict:
    """Benchmark mlx_bark (Bark ported to MLX)."""
    try:
        mlx_bark_python = get_venv_python("mlx-bark")
        mlx_bark_dir = os.path.join(VENV_ROOT, "mlx-bark", "mlx_bark")
        weights_dir = os.path.join(mlx_bark_dir, "weights")

        if not os.path.exists(mlx_bark_python):
            return {"error": "mlx-bark venv not found", "latency_ms": None}
        if not os.path.exists(weights_dir):
            return {"error": "mlx_bark weights not found", "latency_ms": None}

        import subprocess

        script = f'''
import sys
sys.path.insert(0, "{mlx_bark_dir}")
import os
os.chdir("{mlx_bark_dir}")

import time
start = time.perf_counter()

from model import BarkModel
import scipy.io.wavfile as wavfile
import numpy as np

# Load model (small variant)
model = BarkModel(model_size="small")
model.load_weights("weights/")

load_time = time.perf_counter() - start

synth_start = time.perf_counter()
audio = model.generate(text="""{text}""")
synth_time = time.perf_counter() - synth_start

# Save audio
sr = 24000  # Bark default sample rate
audio_np = np.array(audio).astype(np.float32)
wavfile.write("{output_path}", sr, audio_np)
duration = len(audio_np) / sr

print(f"load_ms:{load_time*1000:.1f}")
print(f"synth_ms:{synth_time*1000:.1f}")
print(f"duration_s:{duration:.2f}")
'''

        result = subprocess.run(
            [mlx_bark_python, "-c", script],
            capture_output=True,
            text=True,
            timeout=300,
            cwd=mlx_bark_dir
        )

        if result.returncode != 0:
            return {"error": result.stderr[:500], "latency_ms": None}

        metrics = {}
        for line in result.stdout.strip().split('\n'):
            if ':' in line:
                key, val = line.split(':', 1)
                try:
                    metrics[key] = float(val)
                except:
                    pass

        return {
            "load_ms": metrics.get("load_ms"),
            "synth_ms": metrics.get("synth_ms"),
            "latency_ms": metrics.get("synth_ms"),
            "duration_s": metrics.get("duration_s"),
            "error": None
        }

    except Exception as e:
        return {"error": str(e), "latency_ms": None}


def benchmark_mlx_audio_kokoro(text: str, output_path: str) -> dict:
    """Benchmark mlx-audio Kokoro (MLX-accelerated Kokoro)."""
    try:
        mlx_audio_python = get_venv_python("mlx-audio")

        if not os.path.exists(mlx_audio_python):
            return {"error": "mlx-audio venv not found", "latency_ms": None}

        import subprocess

        script = f'''
import time
import os

# Suppress warnings
os.environ['TF_CPP_MIN_LOG_LEVEL'] = '3'

start = time.perf_counter()

from mlx_audio.tts.generate import generate_audio
import soundfile as sf

load_time = time.perf_counter() - start

synth_start = time.perf_counter()
generate_audio(
    text="""{text}""",
    model_path="prince-canuma/Kokoro-82M",
    voice="af_heart",
    speed=1.0,
    lang_code="a",
    file_prefix="{output_path.replace('.wav', '')}",
    audio_format="wav",
    sample_rate=24000,
    join_audio=True,
    verbose=False
)
synth_time = time.perf_counter() - synth_start

# Get audio duration
try:
    data, sr = sf.read("{output_path}")
    duration = len(data) / sr
except:
    duration = 0

print(f"load_ms:{load_time*1000:.1f}")
print(f"synth_ms:{synth_time*1000:.1f}")
print(f"duration_s:{duration:.2f}")
'''

        result = subprocess.run(
            [mlx_audio_python, "-c", script],
            capture_output=True,
            text=True,
            timeout=300
        )

        if result.returncode != 0:
            return {"error": result.stderr[:500], "latency_ms": None}

        metrics = {}
        for line in result.stdout.strip().split('\n'):
            if ':' in line:
                key, val = line.split(':', 1)
                try:
                    metrics[key] = float(val)
                except:
                    pass

        return {
            "load_ms": metrics.get("load_ms"),
            "synth_ms": metrics.get("synth_ms"),
            "latency_ms": metrics.get("synth_ms"),
            "duration_s": metrics.get("duration_s"),
            "error": None
        }

    except Exception as e:
        return {"error": str(e), "latency_ms": None}


def run_benchmark(engine_name: str, benchmark_fn, text: str, runs: int = 3) -> dict:
    """Run benchmark for a single engine."""
    print(f"\n{'='*60}")
    print(f"Benchmarking: {engine_name}")
    print(f"{'='*60}")

    results = []

    # Warmup run
    print(f"  Warmup run...")
    with tempfile.NamedTemporaryFile(suffix='.wav', delete=False) as f:
        warmup_result = benchmark_fn(WARMUP_PHRASE, f.name)
        if warmup_result.get("error"):
            print(f"  ❌ Warmup failed: {warmup_result['error']}")
            return {"engine": engine_name, "error": warmup_result["error"], "runs": []}
        print(f"  ✓ Warmup complete (load: {warmup_result.get('load_ms', 0):.0f}ms)")
        os.unlink(f.name)

    # Benchmark runs
    for i in range(runs):
        print(f"  Run {i+1}/{runs}...", end=" ", flush=True)
        with tempfile.NamedTemporaryFile(suffix='.wav', delete=False) as f:
            result = benchmark_fn(text, f.name)
            os.unlink(f.name)

        if result.get("error"):
            print(f"❌ Error: {result['error']}")
            results.append(result)
        else:
            print(f"✓ {result['synth_ms']:.0f}ms (audio: {result.get('duration_s', 0):.2f}s)")
            results.append(result)

    # Calculate stats
    latencies = [r["latency_ms"] for r in results if r.get("latency_ms")]
    if latencies:
        avg = sum(latencies) / len(latencies)
        min_lat = min(latencies)
        max_lat = max(latencies)
        return {
            "engine": engine_name,
            "avg_ms": avg,
            "min_ms": min_lat,
            "max_ms": max_lat,
            "runs": results,
            "error": None
        }
    else:
        return {
            "engine": engine_name,
            "error": "All runs failed",
            "runs": results
        }


def main():
    parser = argparse.ArgumentParser(description="TTS Engine Benchmark")
    parser.add_argument("--runs", type=int, default=3, help="Number of runs per engine")
    parser.add_argument("--text", type=str, default=None, help="Custom text to synthesize")
    parser.add_argument("--engine", type=str, choices=["kokoro_onnx", "mlx_bark", "mlx_audio", "all"],
                        default="all", help="Which engine to benchmark")
    args = parser.parse_args()

    test_text = args.text or TEST_PHRASES[1]  # Use medium phrase by default

    print("="*60)
    print("TTS ENGINE BENCHMARK")
    print("="*60)
    print(f"Test text: \"{test_text[:50]}{'...' if len(test_text) > 50 else ''}\"")
    print(f"Runs per engine: {args.runs}")

    engines = {
        "kokoro_onnx": ("Kokoro ONNX (Current)", benchmark_kokoro_onnx),
        "mlx_bark": ("MLX Bark", benchmark_mlx_bark),
        "mlx_audio": ("MLX-Audio Kokoro", benchmark_mlx_audio_kokoro),
    }

    results = []

    if args.engine == "all":
        engine_list = list(engines.keys())
    else:
        engine_list = [args.engine]

    for engine_key in engine_list:
        name, fn = engines[engine_key]
        result = run_benchmark(name, fn, test_text, args.runs)
        results.append(result)

    # Print summary
    print("\n" + "="*60)
    print("SUMMARY")
    print("="*60)
    print(f"{'Engine':<25} {'Avg (ms)':<12} {'Min (ms)':<12} {'Max (ms)':<12}")
    print("-"*60)

    for r in results:
        if r.get("error"):
            print(f"{r['engine']:<25} {'ERROR':<12} {r['error'][:30]}")
        else:
            print(f"{r['engine']:<25} {r['avg_ms']:<12.0f} {r['min_ms']:<12.0f} {r['max_ms']:<12.0f}")

    print("\n" + "="*60)

    # Find fastest
    valid_results = [r for r in results if not r.get("error")]
    if valid_results:
        fastest = min(valid_results, key=lambda x: x["avg_ms"])
        print(f"🏆 Fastest: {fastest['engine']} ({fastest['avg_ms']:.0f}ms avg)")

        # Compare to target
        target_ms = 2000
        if fastest["avg_ms"] <= target_ms:
            print(f"✅ Meets target (<{target_ms}ms)")
        else:
            print(f"❌ Above target (need <{target_ms}ms, got {fastest['avg_ms']:.0f}ms)")


if __name__ == "__main__":
    main()
