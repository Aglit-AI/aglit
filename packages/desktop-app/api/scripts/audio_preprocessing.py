#!/usr/bin/env python3
"""
Audio preprocessing for STT (Speech-to-Text).

Applies signal processing to improve transcription quality:
1. High-pass filter (removes rumble from fans, HVAC, etc.)
2. Pre-emphasis (reduces reverb, improves clarity)
3. Silero VAD filtering (strips non-speech segments)

Note: Spectral denoising via noisereduce is DISABLED by default.
The DENOASR paper (Neuraz et al.) showed spectral gating increases
Whisper WER from 9.58% to 14.20%. The high-pass filter and pre-emphasis
are safe and beneficial for Whisper.
"""

import os
import sys
import numpy as np
from typing import Any, Optional, Tuple

# Track available preprocessing features
SCIPY_AVAILABLE = False
NOISEREDUCE_AVAILABLE = False
SILERO_VAD_AVAILABLE = False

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

try:
    import onnxruntime
    SILERO_VAD_AVAILABLE = True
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


# Silero VAD model cache (loaded once, reused across calls)
_silero_vad_session: Optional[Any] = None
_silero_vad_state: Optional[np.ndarray] = None
_silero_vad_state_shape: Optional[Tuple[int, int, int]] = None
_silero_vad_sr: Optional[np.ndarray] = None


def _get_silero_vad_model_path() -> Optional[str]:
    """Find the Silero VAD ONNX model, downloading if needed."""
    # Check common cache locations
    cache_dirs = [
        os.path.join(os.path.expanduser("~"), ".cache", "silero-vad"),
        os.path.join(os.path.dirname(__file__), ".silero-vad"),
    ]

    model_filename = "silero_vad.onnx"

    for cache_dir in cache_dirs:
        model_path = os.path.join(cache_dir, model_filename)
        if os.path.exists(model_path):
            return model_path

    # Download from GitHub release
    try:
        import urllib.request
        download_url = "https://github.com/snakers4/silero-vad/raw/master/src/silero_vad/data/silero_vad.onnx"
        dest_dir = cache_dirs[0]
        os.makedirs(dest_dir, exist_ok=True)
        dest_path = os.path.join(dest_dir, model_filename)
        log(f"Downloading Silero VAD model to {dest_path}...")
        urllib.request.urlretrieve(download_url, dest_path)
        log("Silero VAD model downloaded successfully")
        return dest_path
    except Exception as e:
        log(f"Failed to download Silero VAD model: {e}")
        return None


def _ensure_silero_vad():
    """Load the Silero VAD ONNX model (cached after first call)."""
    global _silero_vad_session, _silero_vad_state, _silero_vad_state_shape, _silero_vad_sr

    if _silero_vad_session is not None:
        return _silero_vad_session, _silero_vad_state, _silero_vad_sr

    model_path = _get_silero_vad_model_path()
    if model_path is None:
        return None, None, None

    try:
        opts = onnxruntime.SessionOptions()
        opts.inter_op_num_threads = 1
        opts.intra_op_num_threads = 1
        session = onnxruntime.InferenceSession(model_path, sess_options=opts)
        # Initialize hidden state based on model input shape (supports 64/128)
        state_shape = None
        try:
            state_input = next((inp for inp in session.get_inputs() if inp.name == "state"), None)
            if state_input and state_input.shape:
                # Replace dynamic dims with defaults
                default_shape = (2, 1, 128)
                filled = []
                for idx, dim in enumerate(state_input.shape):
                    if isinstance(dim, int):
                        filled.append(dim)
                    else:
                        filled.append(default_shape[idx] if idx < len(default_shape) else 1)
                state_shape = tuple(int(x) for x in filled)
        except Exception as e:
            log(f"Failed to read Silero VAD state shape: {e}")

        if state_shape is None:
            state_shape = (2, 1, 128)

        state = np.zeros(state_shape, dtype=np.float32)
        sr_tensor = np.array([16000], dtype=np.int64)
        _silero_vad_session = session
        _silero_vad_state = state
        _silero_vad_state_shape = state_shape
        _silero_vad_sr = sr_tensor
        log("Silero VAD model loaded (ONNX)")
        return session, state, sr_tensor
    except Exception as e:
        log(f"Failed to load Silero VAD model: {e}")
        return None, None, None


def silero_vad_filter(
    audio: np.ndarray,
    sr: int = 16000,
    threshold: float = 0.5,
    min_speech_duration_ms: int = 250,
    window_size_ms: int = 32,
    padding_ms: int = 30,
) -> np.ndarray:
    """
    Filter audio using Silero VAD to keep only speech segments.

    Uses the Silero VAD ONNX model to detect speech regions and strips
    non-speech segments. This is more accurate than energy-based VAD
    and catches noise that RMS-based detection misses.

    Args:
        audio: Audio samples as float32 numpy array (mono, 16kHz)
        sr: Sample rate in Hz (must be 16000 for Silero VAD)
        threshold: Speech probability threshold (0-1, default 0.5)
        min_speech_duration_ms: Minimum speech segment duration in ms
        window_size_ms: VAD window size in ms (must be 32, 64, or 96)
        padding_ms: Padding around speech segments in ms

    Returns:
        Audio with only speech segments (concatenated), or original if VAD unavailable
    """
    if not SILERO_VAD_AVAILABLE:
        return audio

    if len(audio) < sr * 0.1:  # Too short (< 0.1s)
        return audio

    try:
        session, state, sr_tensor = _ensure_silero_vad()
        if session is None:
            return audio

        # Reset state for each new audio clip
        reset_shape = _silero_vad_state_shape or (state.shape if state is not None else (2, 1, 128))
        state = np.zeros(reset_shape, dtype=np.float32)

        window_size = int(sr * window_size_ms / 1000)
        num_windows = len(audio) // window_size

        if num_windows == 0:
            return audio

        # Run VAD on each window
        speech_probs = []
        for i in range(num_windows):
            chunk = audio[i * window_size: (i + 1) * window_size]
            chunk_input = chunk.reshape(1, -1).astype(np.float32)

            ort_inputs = {
                'input': chunk_input,
                'state': state,
                'sr': sr_tensor,
            }
            ort_outputs = session.run(None, ort_inputs)
            prob = ort_outputs[0].item()
            state = ort_outputs[1]
            speech_probs.append(prob)

        # Find speech segments
        padding_windows = max(1, int(padding_ms / window_size_ms))
        min_speech_windows = max(1, int(min_speech_duration_ms / window_size_ms))

        is_speech = [p >= threshold for p in speech_probs]

        # Merge nearby speech segments and apply minimum duration
        speech_segments = []
        seg_start = None
        for i, s in enumerate(is_speech):
            if s and seg_start is None:
                seg_start = i
            elif not s and seg_start is not None:
                if (i - seg_start) >= min_speech_windows:
                    speech_segments.append((seg_start, i))
                seg_start = None
        if seg_start is not None and (num_windows - seg_start) >= min_speech_windows:
            speech_segments.append((seg_start, num_windows))

        if not speech_segments:
            # No speech detected.
            #
            # In practice we occasionally see false negatives from Silero VAD (especially on
            # short clips, quiet mics, or after upstream trimming). Returning near-empty audio
            # here causes Whisper to output an empty transcription even when speech is present,
            # which breaks wake word summon and voice chat.
            #
            # "Fail open" when the clip is clearly non-silent: keep the original audio and let
            # the caller's VAD / Whisper handle it. For true silence, keep the old behavior to
            # avoid hallucinations.
            rms = float(np.sqrt(np.mean(audio ** 2))) if len(audio) > 0 else 0.0
            if rms < 0.005:
                return np.zeros(int(sr * 0.01), dtype=np.float32)
            log(f"Silero VAD found no speech but RMS={rms:.4f}; returning original audio")
            return audio

        # Add padding and extract speech audio
        speech_audio_parts = []
        for start_win, end_win in speech_segments:
            start_sample = max(0, (start_win - padding_windows) * window_size)
            end_sample = min(len(audio), (end_win + padding_windows) * window_size)
            speech_audio_parts.append(audio[start_sample:end_sample])

        if not speech_audio_parts:
            return audio

        return np.concatenate(speech_audio_parts).astype(np.float32)

    except Exception as e:
        log(f"Silero VAD filter failed: {e}")
        return audio


def preprocess_audio(
    audio: np.ndarray,
    sr: int = 16000,
    enable_highpass: bool = True,
    enable_denoise: bool = False,  # Disabled: DENOASR paper showed spectral gating increases Whisper WER
    enable_preemphasis: bool = True,
    enable_silero_vad: bool = True,
    highpass_cutoff: int = 80,
    denoise_strength: float = 0.75,
    preemphasis_coef: float = 0.97,
    verbose: bool = False,
) -> np.ndarray:
    """
    Apply full audio preprocessing pipeline for STT.

    Applies (in order):
    1. High-pass filter (remove rumble)
    2. Spectral denoising (remove background noise) - DISABLED by default
    3. Pre-emphasis (reduce reverb, boost clarity)
    4. Silero VAD filtering (strip non-speech segments)

    All steps are optional and gracefully degrade if dependencies are missing.

    Args:
        audio: Audio samples as float32 numpy array (mono, any sample rate)
        sr: Sample rate in Hz (default 16000)
        enable_highpass: Apply high-pass filter (default True)
        enable_denoise: Apply spectral denoising (default False, harms Whisper accuracy)
        enable_preemphasis: Apply pre-emphasis (default True)
        enable_silero_vad: Apply Silero VAD to strip non-speech (default True)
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

    # 4. Silero VAD - strip non-speech segments
    if enable_silero_vad and SILERO_VAD_AVAILABLE:
        pre_vad_len = len(audio)
        audio = silero_vad_filter(audio, sr)
        if verbose:
            log(f"Applied Silero VAD filter ({pre_vad_len} -> {len(audio)} samples)")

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
        "denoise_enabled": False,  # Disabled by default (DENOASR paper)
        "preemphasis_available": True,  # Pure numpy, always available
        "silero_vad_available": SILERO_VAD_AVAILABLE,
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
