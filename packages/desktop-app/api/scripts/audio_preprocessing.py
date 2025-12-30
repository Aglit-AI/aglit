#!/usr/bin/env python3
"""
Audio preprocessing for STT (Speech-to-Text).

Applies signal processing to improve transcription quality:
1. High-pass filter (removes rumble from fans, HVAC, etc.)
2. Spectral denoising (removes background noise)
3. Pre-emphasis (reduces reverb, improves clarity)

These techniques are safe for all STT backends (Moonshine, Whisper, etc.)
and provide significant quality improvements for small/fast models.
"""

import sys
import numpy as np
from typing import Optional, Tuple

# Track available preprocessing features
SCIPY_AVAILABLE = False
NOISEREDUCE_AVAILABLE = False

try:
    import scipy.signal
    SCIPY_AVAILABLE = True
except ImportError:
    pass

try:
    import noisereduce as nr
    NOISEREDUCE_AVAILABLE = True
except ImportError:
    pass


def log(msg: str) -> None:
    """Log to stderr (stdout may be reserved for JSON output)."""
    print(f"[AudioPreprocess] {msg}", file=sys.stderr, flush=True)


def high_pass_filter(
    audio: np.ndarray,
    sr: int = 16000,
    cutoff_hz: int = 80,
    order: int = 2,
) -> np.ndarray:
    """
    Apply a high-pass filter to remove low-frequency rumble.

    Removes frequencies below cutoff_hz (default 80Hz) which typically
    contain fan noise, HVAC rumble, traffic, etc. Speech fundamentals
    are generally above 85Hz for adult males and 165Hz for females.

    Args:
        audio: Audio samples as float32 numpy array
        sr: Sample rate in Hz
        cutoff_hz: Cutoff frequency (default 80Hz)
        order: Filter order (default 2, higher = sharper cutoff)

    Returns:
        Filtered audio as float32 numpy array
    """
    if not SCIPY_AVAILABLE:
        return audio

    if len(audio) < 100:  # Too short to filter
        return audio

    try:
        # Design Butterworth high-pass filter
        nyquist = sr / 2
        normalized_cutoff = cutoff_hz / nyquist

        # Ensure cutoff is valid (between 0 and 1)
        if normalized_cutoff <= 0 or normalized_cutoff >= 1:
            return audio

        b, a = scipy.signal.butter(order, normalized_cutoff, btype='high')

        # Apply zero-phase filtering (no phase distortion)
        filtered = scipy.signal.filtfilt(b, a, audio)

        return filtered.astype(np.float32)
    except Exception as e:
        log(f"High-pass filter failed: {e}")
        return audio


def denoise(
    audio: np.ndarray,
    sr: int = 16000,
    stationary: bool = True,
    prop_decrease: float = 0.75,
) -> np.ndarray:
    """
    Apply spectral noise reduction.

    Uses the noisereduce library for spectral gating. This is particularly
    effective for stationary noise like fans, air conditioning, etc.

    Args:
        audio: Audio samples as float32 numpy array
        sr: Sample rate in Hz
        stationary: If True, assumes noise is constant (faster, good for most cases)
        prop_decrease: How much to reduce noise (0-1, default 0.75)

    Returns:
        Denoised audio as float32 numpy array
    """
    if not NOISEREDUCE_AVAILABLE:
        return audio

    if len(audio) < sr * 0.1:  # Too short (< 0.1s)
        return audio

    try:
        # Apply noise reduction
        denoised = nr.reduce_noise(
            y=audio,
            sr=sr,
            stationary=stationary,
            prop_decrease=prop_decrease,
            n_fft=512,  # Smaller FFT for faster processing
            hop_length=128,
        )

        return denoised.astype(np.float32)
    except Exception as e:
        log(f"Denoising failed: {e}")
        return audio


def pre_emphasis(
    audio: np.ndarray,
    coef: float = 0.97,
) -> np.ndarray:
    """
    Apply pre-emphasis filter to reduce reverb and boost high frequencies.

    This is a standard speech processing technique that:
    - Flattens the spectral tilt of speech
    - Reduces room reverb effects
    - Makes consonants clearer

    Args:
        audio: Audio samples as float32 numpy array
        coef: Pre-emphasis coefficient (default 0.97, range 0.9-0.99)

    Returns:
        Pre-emphasized audio as float32 numpy array
    """
    if len(audio) < 2:
        return audio

    try:
        # y[n] = x[n] - coef * x[n-1]
        emphasized = np.append(audio[0], audio[1:] - coef * audio[:-1])
        return emphasized.astype(np.float32)
    except Exception as e:
        log(f"Pre-emphasis failed: {e}")
        return audio


def preprocess_audio(
    audio: np.ndarray,
    sr: int = 16000,
    enable_highpass: bool = True,
    enable_denoise: bool = True,
    enable_preemphasis: bool = True,
    highpass_cutoff: int = 80,
    denoise_strength: float = 0.75,
    preemphasis_coef: float = 0.97,
    verbose: bool = False,
) -> np.ndarray:
    """
    Apply full audio preprocessing pipeline for STT.

    Applies (in order):
    1. High-pass filter (remove rumble)
    2. Spectral denoising (remove background noise)
    3. Pre-emphasis (reduce reverb, boost clarity)

    All steps are optional and gracefully degrade if dependencies are missing.

    Args:
        audio: Audio samples as float32 numpy array (mono, any sample rate)
        sr: Sample rate in Hz (default 16000)
        enable_highpass: Apply high-pass filter (default True)
        enable_denoise: Apply spectral denoising (default True)
        enable_preemphasis: Apply pre-emphasis (default True)
        highpass_cutoff: High-pass cutoff frequency in Hz (default 80)
        denoise_strength: Noise reduction strength 0-1 (default 0.75)
        preemphasis_coef: Pre-emphasis coefficient (default 0.97)
        verbose: Log preprocessing steps (default False)

    Returns:
        Preprocessed audio as float32 numpy array
    """
    if len(audio) == 0:
        return audio

    # Ensure float32
    if audio.dtype != np.float32:
        audio = audio.astype(np.float32)

    original_rms = np.sqrt(np.mean(audio ** 2))

    # 1. High-pass filter
    if enable_highpass and SCIPY_AVAILABLE:
        audio = high_pass_filter(audio, sr, highpass_cutoff)
        if verbose:
            log(f"Applied high-pass filter at {highpass_cutoff}Hz")

    # 2. Spectral denoising
    if enable_denoise and NOISEREDUCE_AVAILABLE:
        audio = denoise(audio, sr, prop_decrease=denoise_strength)
        if verbose:
            log(f"Applied spectral denoising (strength={denoise_strength})")

    # 3. Pre-emphasis
    if enable_preemphasis:
        audio = pre_emphasis(audio, preemphasis_coef)
        if verbose:
            log(f"Applied pre-emphasis (coef={preemphasis_coef})")

    # Normalize to maintain similar loudness
    processed_rms = np.sqrt(np.mean(audio ** 2))
    if processed_rms > 1e-6 and original_rms > 1e-6:
        audio = audio * (original_rms / processed_rms)

    # Clip to valid range
    audio = np.clip(audio, -1.0, 1.0)

    return audio.astype(np.float32)


def get_preprocessing_status() -> dict:
    """
    Get the status of available preprocessing features.

    Returns:
        Dict with availability of each feature
    """
    return {
        "scipy_available": SCIPY_AVAILABLE,
        "noisereduce_available": NOISEREDUCE_AVAILABLE,
        "highpass_available": SCIPY_AVAILABLE,
        "denoise_available": NOISEREDUCE_AVAILABLE,
        "preemphasis_available": True,  # Pure numpy, always available
    }


# Quick test when run directly
if __name__ == "__main__":
    print("Audio Preprocessing Module")
    print("=" * 40)
    status = get_preprocessing_status()
    for key, value in status.items():
        symbol = "+" if value else "-"
        print(f"  [{symbol}] {key}: {value}")

    # Test with dummy audio
    print("\nTesting with 1 second of white noise...")
    test_audio = np.random.randn(16000).astype(np.float32) * 0.1
    processed = preprocess_audio(test_audio, verbose=True)
    print(f"Input shape: {test_audio.shape}, Output shape: {processed.shape}")
    print(f"Input RMS: {np.sqrt(np.mean(test_audio ** 2)):.4f}")
    print(f"Output RMS: {np.sqrt(np.mean(processed ** 2)):.4f}")
