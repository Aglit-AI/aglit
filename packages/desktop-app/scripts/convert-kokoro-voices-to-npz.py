#!/usr/bin/env python3
"""
Convert individual Kokoro voice safetensors to a single voices.npz file.
This is needed because the Swift MLX helper expects voices.npz format.
"""

import os
import sys
import numpy as np
from pathlib import Path
from safetensors import safe_open

def find_hf_cache_voices():
    """Find voice files in HuggingFace cache."""
    hf_cache = Path.home() / ".cache/huggingface/hub"

    # Look for Kokoro repos
    for repo_dir in hf_cache.glob("models--*Kokoro*"):
        voices_dir = repo_dir / "snapshots"
        for snapshot in voices_dir.iterdir():
            voice_dir = snapshot / "voices"
            if voice_dir.exists():
                safetensor_files = list(voice_dir.glob("*.safetensors"))
                if safetensor_files:
                    return voice_dir
    return None

def find_hf_cache_model():
    """Find model file in HuggingFace cache."""
    hf_cache = Path.home() / ".cache/huggingface/hub"

    for repo_dir in hf_cache.glob("models--*Kokoro*"):
        for snapshot in (repo_dir / "snapshots").glob("*"):
            model_file = snapshot / "kokoro-v1_0.safetensors"
            if model_file.exists():
                return model_file
    return None

def convert_voices_to_npz(voices_dir: Path, output_path: Path):
    """Convert individual safetensors to a single NPZ file."""
    voices = {}

    for voice_file in sorted(voices_dir.glob("*.safetensors")):
        # Use just the stem (e.g., "af_heart") - NpyzReader adds .npy when loading
        voice_name = voice_file.stem

        with safe_open(voice_file, framework="numpy") as f:
            # Each safetensors file should have one key with the voice embedding
            keys = list(f.keys())
            if keys:
                voice_data = f.get_tensor(keys[0])
                voices[voice_name] = voice_data
                print(f"  Loaded {voice_name}: shape={voice_data.shape}, dtype={voice_data.dtype}")

    if not voices:
        print("No voices found!")
        return False

    # Save as NPZ
    np.savez(output_path, **voices)
    print(f"\nSaved {len(voices)} voices to {output_path}")
    return True

def main():
    # Determine output directory
    if len(sys.argv) > 1:
        output_dir = Path(sys.argv[1])
    else:
        # Default to dev user data path
        output_dir = Path.home() / "Library/Application Support/Aglit AI (Dev)/models/kokoro"

    output_dir.mkdir(parents=True, exist_ok=True)

    # Find voice files
    voices_dir = find_hf_cache_voices()
    if not voices_dir:
        print("Could not find Kokoro voice files in HuggingFace cache")
        print("Please download from: https://huggingface.co/prince-canuma/Kokoro-82M")
        return 1

    print(f"Found voices at: {voices_dir}")

    # Convert voices to NPZ
    npz_output = output_dir / "voices.npz"
    print(f"\nConverting voices to NPZ...")
    if not convert_voices_to_npz(voices_dir, npz_output):
        return 1

    # Copy model file
    model_src = find_hf_cache_model()
    if model_src:
        model_dest = output_dir / "kokoro-v1_0.safetensors"
        if not model_dest.exists():
            print(f"\nCopying model from {model_src}...")
            import shutil
            shutil.copy2(model_src, model_dest)
            print(f"Copied to {model_dest}")
        else:
            print(f"\nModel already exists at {model_dest}")
    else:
        print("\nWarning: Could not find model file in HF cache")

    print(f"\nDone! Models are in: {output_dir}")
    return 0

if __name__ == "__main__":
    sys.exit(main())
