#!/usr/bin/env python3
"""
Speech-to-text transcription using faster-whisper with optional speaker diarization.

Supports:
- 4-8x faster transcription than openai-whisper
- 99 languages
- Speaker diarization (identify who said what)
- Streaming mode with partial results
"""

import argparse
import json
import sys
import os
from typing import Optional, Generator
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

# Optional MLX Whisper (Apple Silicon)
MLX_AVAILABLE = False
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

try:
    import mlx_whisper
    MLX_AVAILABLE = True
except Exception:
    MLX_AVAILABLE = False

USE_MLX = os.environ.get("AGLIT_WHISPER_USE_MLX", "1" if sys.platform == "darwin" else "0") == "1"

# Optional faster-whisper (required for non-MLX fallback paths)
FASTER_WHISPER_AVAILABLE = False
FASTER_WHISPER_IMPORT_ERROR = ""
WhisperModel = None

try:
    from faster_whisper import WhisperModel as _WhisperModel
    WhisperModel = _WhisperModel
    FASTER_WHISPER_AVAILABLE = True
except ModuleNotFoundError as exc:
    FASTER_WHISPER_IMPORT_ERROR = str(exc)

if not (USE_MLX and MLX_AVAILABLE and sys.platform == "darwin") and not FASTER_WHISPER_AVAILABLE:
    sys.stdout.write(json.dumps({
        "error": (
            "faster-whisper is required (install with `pip install faster-whisper`). "
            f"Import failure: {FASTER_WHISPER_IMPORT_ERROR or 'unknown'}"
        ),
        "error_code": "FASTER_WHISPER_MISSING"
    }))
    sys.stdout.flush()
    sys.exit(1)

# Decode tuning (quality vs speed). Defaults are left to faster-whisper unless env overrides.
def get_decode_options() -> dict:
    options = {}
    beam_size = os.getenv("AGLIT_STT_BEAM_SIZE")
    best_of = os.getenv("AGLIT_STT_BEST_OF")
    temperature = os.getenv("AGLIT_STT_TEMPERATURE")
    try:
        if beam_size:
            options["beam_size"] = int(beam_size)
    except ValueError:
        pass
    try:
        if best_of:
            options["best_of"] = int(best_of)
    except ValueError:
        pass
    try:
        if temperature:
            options["temperature"] = float(temperature)
    except ValueError:
        pass
    return options

NO_SPEECH_PROB_MAX = float(os.getenv("AGLIT_WHISPER_NO_SPEECH_PROB_MAX", "0.7"))

# Optional diarization backends
WHISPERX_AVAILABLE = False
RESEMBLYZER_AVAILABLE = False

try:
    import whisperx
    WHISPERX_AVAILABLE = True
except ModuleNotFoundError:
    pass

try:
    from resemblyzer import VoiceEncoder, preprocess_wav
    from sklearn.cluster import AgglomerativeClustering
    import librosa
    RESEMBLYZER_AVAILABLE = True
except ModuleNotFoundError:
    pass

# Local diarization tuning (env overrides are optional for quick experiments)
DIARIZE_THRESHOLD = float(os.environ.get("AGLIT_DIARIZE_THRESHOLD", "1.1"))
DIARIZE_WINDOW_S = float(os.environ.get("AGLIT_DIARIZE_WINDOW_S", "1.5"))
DIARIZE_MIN_SEGMENT_S = float(os.environ.get("AGLIT_DIARIZE_MIN_SEGMENT_S", "0.3"))
DIARIZE_FALLBACK_SPEAKERS = int(os.environ.get("AGLIT_DIARIZE_FALLBACK_SPEAKERS", "2"))


# Whisper supported languages (99 languages)
SUPPORTED_LANGUAGES = {
    "en": "english", "zh": "chinese", "de": "german", "es": "spanish",
    "ru": "russian", "ko": "korean", "fr": "french", "ja": "japanese",
    "pt": "portuguese", "tr": "turkish", "pl": "polish", "ca": "catalan",
    "nl": "dutch", "ar": "arabic", "sv": "swedish", "it": "italian",
    "id": "indonesian", "hi": "hindi", "fi": "finnish", "vi": "vietnamese",
    "he": "hebrew", "uk": "ukrainian", "el": "greek", "ms": "malay",
    "cs": "czech", "ro": "romanian", "da": "danish", "hu": "hungarian",
    "ta": "tamil", "no": "norwegian", "th": "thai", "ur": "urdu",
    "hr": "croatian", "bg": "bulgarian", "lt": "lithuanian", "la": "latin",
    "mi": "maori", "ml": "malayalam", "cy": "welsh", "sk": "slovak",
    "te": "telugu", "fa": "persian", "lv": "latvian", "bn": "bengali",
    "sr": "serbian", "az": "azerbaijani", "sl": "slovenian", "kn": "kannada",
    "et": "estonian", "mk": "macedonian", "br": "breton", "eu": "basque",
    "is": "icelandic", "hy": "armenian", "ne": "nepali", "mn": "mongolian",
    "bs": "bosnian", "kk": "kazakh", "sq": "albanian", "sw": "swahili",
    "gl": "galician", "mr": "marathi", "pa": "punjabi", "si": "sinhala",
    "km": "khmer", "sn": "shona", "yo": "yoruba", "so": "somali",
    "af": "afrikaans", "oc": "occitan", "ka": "georgian", "be": "belarusian",
    "tg": "tajik", "sd": "sindhi", "gu": "gujarati", "am": "amharic",
    "yi": "yiddish", "lo": "lao", "uz": "uzbek", "fo": "faroese",
    "ht": "haitian creole", "ps": "pashto", "tk": "turkmen", "nn": "nynorsk",
    "mt": "maltese", "sa": "sanskrit", "lb": "luxembourgish", "my": "myanmar",
    "bo": "tibetan", "tl": "tagalog", "mg": "malagasy", "as": "assamese",
    "tt": "tatar", "haw": "hawaiian", "ln": "lingala", "ha": "hausa",
    "ba": "bashkir", "jw": "javanese", "su": "sundanese", "yue": "cantonese",
}

# Model cache
_model_cache = {}
_diarize_pipeline = None
_voice_encoder = None

# Import wave for fast loading
import wave

# Import librosa for non-WAV formats (may already be available from diarization)
try:
    import librosa
    LIBROSA_AVAILABLE = True
except ImportError:
    LIBROSA_AVAILABLE = False


def fast_load_audio(audio_path: str, target_sr: int = 16000):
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

            if sample_rate != target_sr and LIBROSA_AVAILABLE:
                audio = librosa.resample(audio, orig_sr=sample_rate, target_sr=target_sr)

            return audio.astype(np.float32)
        except Exception:
            pass  # Fall through to librosa

    if LIBROSA_AVAILABLE:
        audio, _ = librosa.load(audio_path, sr=target_sr)
        return audio
    return None  # Can't load


def load_and_preprocess_audio(audio_path: str, sr: int = 16000) -> np.ndarray:
    """
    Load audio from file and apply preprocessing.

    Returns preprocessed audio as numpy array, or the path if loading fails
    (faster-whisper will load it internally without preprocessing).
    """
    # Try fast loading first
    audio = fast_load_audio(audio_path, target_sr=sr)

    if audio is None:
        # Can't load - return path for faster-whisper to load internally
        return audio_path

    # Apply preprocessing if available
    if PREPROCESSING_AVAILABLE:
        audio = preprocess_audio(audio, sr=sr, verbose=False)

    return audio


def get_model(model_name: str = "base", device: str = "auto", compute_type: str = "auto"):
    """Get or create a cached WhisperModel instance."""
    if not FASTER_WHISPER_AVAILABLE or WhisperModel is None:
        raise RuntimeError(
            "faster-whisper is required for this transcription path "
            f"(import error: {FASTER_WHISPER_IMPORT_ERROR or 'unknown'})"
        )

    cache_key = f"{model_name}_{device}_{compute_type}"

    if cache_key not in _model_cache:
        if device == "auto":
            try:
                import torch
                device = "cuda" if torch.cuda.is_available() else "cpu"
            except ImportError:
                device = "cpu"

        if compute_type == "auto":
            compute_type = "float16" if device == "cuda" else "int8"

        _model_cache[cache_key] = WhisperModel(
            model_name,
            device=device,
            compute_type=compute_type
        )

    return _model_cache[cache_key]


def mlx_transcribe(audio_path: str, model_name: str, language: Optional[str], word_timestamps: bool) -> dict:
    """Transcribe using mlx-whisper (Apple Silicon)."""
    repo = MLX_MODEL_REPOS.get(model_name, MLX_MODEL_REPOS["small"])
    result = mlx_whisper.transcribe(
        audio_path,
        path_or_hf_repo=repo,
        language=language,
        word_timestamps=word_timestamps,
        temperature=0.0,
        condition_on_previous_text=False,
    )

    segments = []
    for segment in result.get("segments", []):
        seg_data = {
            "start": segment.get("start"),
            "end": segment.get("end"),
            "text": (segment.get("text") or "").strip(),
        }
        if word_timestamps and segment.get("words"):
            seg_data["words"] = [
                {
                    "start": w.get("start"),
                    "end": w.get("end"),
                    "word": w.get("word"),
                    "probability": w.get("probability"),
                }
                for w in segment.get("words", [])
            ]
        segments.append(seg_data)

    return {
        "text": (result.get("text") or "").strip(),
        "language": result.get("language"),
        "language_probability": result.get("language_probability"),
        "duration": result.get("duration"),
        "segments": segments,
    }


def get_diarize_pipeline(hf_token: Optional[str] = None):
    """Get or create the whisperX diarization pipeline (requires HF token)."""
    global _diarize_pipeline

    if _diarize_pipeline is None:
        if not WHISPERX_AVAILABLE:
            raise RuntimeError("whisperx is required for diarization. Install with: pip install whisperx")

        token = hf_token or os.environ.get("HF_TOKEN")
        if not token:
            raise RuntimeError(
                "HuggingFace token required for diarization. "
                "Set HF_TOKEN environment variable or pass --hf-token. "
                "Get token at: https://huggingface.co/settings/tokens"
            )

        _diarize_pipeline = whisperx.DiarizationPipeline(use_auth_token=token)

    return _diarize_pipeline


def get_voice_encoder():
    """Get or create the Resemblyzer voice encoder (fully local, no API needed)."""
    global _voice_encoder

    if _voice_encoder is None:
        if not RESEMBLYZER_AVAILABLE:
            raise RuntimeError(
                "resemblyzer is required for local diarization. "
                "Install with: pip install resemblyzer librosa scikit-learn"
            )
        # Redirect stdout temporarily to suppress the "Loaded the voice encoder" message
        import io
        old_stdout = sys.stdout
        sys.stdout = io.StringIO()
        try:
            _voice_encoder = VoiceEncoder()
        finally:
            sys.stdout = old_stdout

    return _voice_encoder


def transcribe_with_local_diarization(
    audio_path: str,
    model_name: str = "base",
    language: Optional[str] = None,
    num_speakers: Optional[int] = None,
    threshold: float = DIARIZE_THRESHOLD,
) -> dict:
    """
    Transcribe audio with LOCAL speaker diarization (no API/token needed).

    Uses Resemblyzer for speaker embeddings + agglomerative clustering.

    Args:
        audio_path: Path to audio file
        model_name: Whisper model to use
        language: Language code or None for auto-detect
        num_speakers: Exact number of speakers (if known), or None to auto-detect
        threshold: Clustering distance threshold (higher = fewer speakers)

    Returns:
        Dict with text, speakers, and segments with speaker labels
    """
    if not RESEMBLYZER_AVAILABLE:
        raise RuntimeError(
            "resemblyzer is required for local diarization. "
            "Install with: pip install resemblyzer librosa scikit-learn"
        )

    import numpy as np

    # First, transcribe with faster-whisper to get segments with timestamps
    model = get_model(model_name)
    segments_gen, info = model.transcribe(
        audio_path,
        language=language,
        vad_filter=True,
        word_timestamps=True,
        **get_decode_options(),
    )

    # Collect all segments
    whisper_segments = []
    for seg in segments_gen:
        whisper_segments.append({
            "start": seg.start,
            "end": seg.end,
            "text": seg.text.strip(),
            "words": [
                {"start": w.start, "end": w.end, "word": w.word}
                for w in (seg.words or [])
            ]
        })

    if not whisper_segments:
        return {
            "text": "",
            "language": info.language,
            "language_probability": info.language_probability,
            "duration": info.duration,
            "speakers": [],
            "speaker_count": 0,
            "segments": [],
            "diarization_backend": "resemblyzer (local)",
        }

    # Split segments into smaller windows to improve speaker separation
    diarization_segments = []
    for seg in whisper_segments:
        words = seg.get("words") or []
        if not words:
            diarization_segments.append({
                "start": seg["start"],
                "end": seg["end"],
                "text": seg["text"],
                "words": [],
            })
            continue

        chunk_words = []
        chunk_start = None
        for word in words:
            if chunk_start is None:
                chunk_start = word["start"]
            chunk_words.append(word)
            if word["end"] - chunk_start >= DIARIZE_WINDOW_S:
                diarization_segments.append({
                    "start": chunk_start,
                    "end": word["end"],
                    "text": "".join(w["word"] for w in chunk_words).strip(),
                    "words": chunk_words,
                })
                chunk_words = []
                chunk_start = None

        if chunk_words:
            diarization_segments.append({
                "start": chunk_start if chunk_start is not None else seg["start"],
                "end": chunk_words[-1]["end"],
                "text": "".join(w["word"] for w in chunk_words).strip(),
                "words": chunk_words,
            })

    # Load audio and get embeddings for each segment
    encoder = get_voice_encoder()

    # Load audio file
    wav, sr = librosa.load(audio_path, sr=16000)

    # Get embeddings for each segment
    embeddings = []
    valid_segments = []

    for seg in diarization_segments:
        start_sample = int(seg["start"] * sr)
        end_sample = int(seg["end"] * sr)
        segment_wav = wav[start_sample:end_sample]

        # Skip very short segments
        if len(segment_wav) < sr * DIARIZE_MIN_SEGMENT_S:
            embeddings.append(None)
            continue

        try:
            # Preprocess and get embedding
            segment_wav = preprocess_wav(segment_wav)
            if len(segment_wav) > 0:
                embedding = encoder.embed_utterance(segment_wav)
                embeddings.append(embedding)
                valid_segments.append(len(embeddings) - 1)
            else:
                embeddings.append(None)
        except Exception:
            embeddings.append(None)

    # Filter valid embeddings for clustering
    valid_embeddings = [e for e in embeddings if e is not None]

    if len(valid_embeddings) < 2:
        # Not enough segments for clustering, assign all to speaker 0
        speaker_labels = [0] * len(diarization_segments)
    else:
        # Cluster embeddings
        embedding_matrix = np.array(valid_embeddings)

        if num_speakers is not None:
            clustering = AgglomerativeClustering(
                n_clusters=num_speakers,
                metric='cosine',
                linkage='average'
            )
        else:
            clustering = AgglomerativeClustering(
                n_clusters=None,
                distance_threshold=threshold,
                metric='cosine',
                linkage='average'
            )

        cluster_labels = clustering.fit_predict(embedding_matrix)

        # If auto-threshold collapses to one speaker, optionally retry with fallback count.
        if (
            num_speakers is None
            and DIARIZE_FALLBACK_SPEAKERS >= 2
            and len(set(cluster_labels)) < 2
            and len(valid_embeddings) >= DIARIZE_FALLBACK_SPEAKERS
        ):
            fallback_clustering = AgglomerativeClustering(
                n_clusters=DIARIZE_FALLBACK_SPEAKERS,
                metric='cosine',
                linkage='average'
            )
            cluster_labels = fallback_clustering.fit_predict(embedding_matrix)

        # Map back to all segments
        speaker_labels = []
        valid_idx = 0
        for emb in embeddings:
            if emb is not None:
                speaker_labels.append(int(cluster_labels[valid_idx]))
                valid_idx += 1
            else:
                # Assign to previous speaker or 0
                speaker_labels.append(speaker_labels[-1] if speaker_labels else 0)

    # Assign speakers to segments
    speakers_seen = set()
    result_segments = []

    for i, seg in enumerate(diarization_segments):
        speaker_id = speaker_labels[i] if i < len(speaker_labels) else 0
        speaker = f"SPEAKER_{speaker_id:02d}"
        speakers_seen.add(speaker)

        result_segments.append({
            "start": seg["start"],
            "end": seg["end"],
            "text": seg["text"],
            "speaker": speaker,
            "words": seg.get("words", []),
        })

    # Build per-speaker embedding centroids for cross-utterance matching
    speaker_embeddings = {}
    speaker_counts = {}
    for i, emb in enumerate(embeddings):
        if emb is None:
            continue
        speaker_id = speaker_labels[i] if i < len(speaker_labels) else 0
        speaker = f"SPEAKER_{speaker_id:02d}"
        if speaker not in speaker_embeddings:
            speaker_embeddings[speaker] = emb.copy()
            speaker_counts[speaker] = 1
        else:
            speaker_embeddings[speaker] += emb
            speaker_counts[speaker] += 1

    # Normalize and convert to lists
    for speaker, vec in speaker_embeddings.items():
        count = speaker_counts.get(speaker, 1)
        avg = vec / float(count)
        norm = np.linalg.norm(avg)
        if norm > 0:
            avg = avg / norm
        speaker_embeddings[speaker] = avg.tolist()

    # Build full text with speaker labels
    full_text_parts = []
    current_speaker = None
    current_text = []

    for seg in result_segments:
        if seg["speaker"] != current_speaker:
            if current_text:
                full_text_parts.append(f"[{current_speaker}]: {' '.join(current_text)}")
            current_speaker = seg["speaker"]
            current_text = [seg["text"]]
        else:
            current_text.append(seg["text"])

    if current_text:
        full_text_parts.append(f"[{current_speaker}]: {' '.join(current_text)}")

    return {
        "text": "\n".join(full_text_parts),
        "language": info.language,
        "language_probability": info.language_probability,
        "duration": info.duration,
        "speakers": sorted(list(speakers_seen)),
        "speaker_count": len(speakers_seen),
        "segments": result_segments,
        "speaker_embeddings": speaker_embeddings,
        "diarization_backend": "resemblyzer (local)",
    }


def transcribe_audio(
    audio_path: str,
    model_name: str = "base",
    language: Optional[str] = None,
    task: str = "transcribe",
    vad_filter: bool = True,  # Re-enabled - faster-whisper VAD improves accuracy
    word_timestamps: bool = False,
) -> dict:
    """Transcribe audio file using faster-whisper."""
    if USE_MLX and MLX_AVAILABLE and sys.platform == "darwin" and task == "transcribe":
        return mlx_transcribe(audio_path, model_name, language, word_timestamps)

    model = get_model(model_name)

    # Load and preprocess audio (or use path directly if librosa unavailable)
    audio_input = load_and_preprocess_audio(audio_path)

    segments, info = model.transcribe(
        audio_input,
        language=language,
        task=task,
        vad_filter=vad_filter,
        word_timestamps=word_timestamps,
        **get_decode_options(),
    )

    result_segments = []
    full_text = []

    for segment in segments:
        # Skip segments with high no_speech probability (likely noise)
        if hasattr(segment, 'no_speech_prob') and segment.no_speech_prob > NO_SPEECH_PROB_MAX:
            continue

        seg_data = {
            "start": segment.start,
            "end": segment.end,
            "text": segment.text.strip(),
            "no_speech_prob": getattr(segment, 'no_speech_prob', None),
            "avg_logprob": getattr(segment, 'avg_logprob', None),
        }

        if word_timestamps and segment.words:
            seg_data["words"] = [
                {
                    "start": w.start,
                    "end": w.end,
                    "word": w.word,
                    "probability": w.probability
                }
                for w in segment.words
            ]

        result_segments.append(seg_data)
        full_text.append(segment.text.strip())

    return {
        "text": " ".join(full_text),
        "language": info.language,
        "language_probability": info.language_probability,
        "duration": info.duration,
        "segments": result_segments
    }


def transcribe_with_diarization(
    audio_path: str,
    model_name: str = "base",
    language: Optional[str] = None,
    hf_token: Optional[str] = None,
    min_speakers: Optional[int] = None,
    max_speakers: Optional[int] = None,
) -> dict:
    """
    Transcribe audio with speaker diarization.

    Returns segments with speaker labels (SPEAKER_00, SPEAKER_01, etc.)
    """
    if not WHISPERX_AVAILABLE:
        raise RuntimeError("whisperx is required for diarization. Install with: pip install whisperx")

    import torch
    if hasattr(torch.backends, 'mps') and torch.backends.mps.is_available():
        device = "mps"
    else:
        device = "cuda" if torch.cuda.is_available() else "cpu"
    compute_type = "float16" if device in ("cuda", "mps") else "int8"

    # Load audio
    audio = whisperx.load_audio(audio_path)

    # Transcribe with whisperx
    model = whisperx.load_model(model_name, device, compute_type=compute_type)
    result = model.transcribe(audio, language=language)

    # Align whisper output for word-level timestamps
    model_a, metadata = whisperx.load_align_model(
        language_code=result["language"],
        device=device
    )
    result = whisperx.align(
        result["segments"],
        model_a,
        metadata,
        audio,
        device,
        return_char_alignments=False
    )

    # Diarize
    diarize_pipeline = get_diarize_pipeline(hf_token)
    diarize_kwargs = {}
    if min_speakers is not None:
        diarize_kwargs["min_speakers"] = min_speakers
    if max_speakers is not None:
        diarize_kwargs["max_speakers"] = max_speakers

    diarize_segments = diarize_pipeline(audio_path, **diarize_kwargs)

    # Assign speakers to words/segments
    result = whisperx.assign_word_speakers(diarize_segments, result)

    # Build output
    segments = []
    speakers_seen = set()

    for seg in result.get("segments", []):
        speaker = seg.get("speaker", "UNKNOWN")
        speakers_seen.add(speaker)

        seg_data = {
            "start": seg.get("start", 0),
            "end": seg.get("end", 0),
            "text": seg.get("text", "").strip(),
            "speaker": speaker,
        }

        if "words" in seg:
            seg_data["words"] = [
                {
                    "start": w.get("start", 0),
                    "end": w.get("end", 0),
                    "word": w.get("word", ""),
                    "speaker": w.get("speaker", speaker),
                }
                for w in seg["words"]
            ]

        segments.append(seg_data)

    # Full text with speaker labels
    full_text_parts = []
    current_speaker = None
    current_text = []

    for seg in segments:
        if seg["speaker"] != current_speaker:
            if current_text:
                full_text_parts.append(f"[{current_speaker}]: {' '.join(current_text)}")
            current_speaker = seg["speaker"]
            current_text = [seg["text"]]
        else:
            current_text.append(seg["text"])

    if current_text:
        full_text_parts.append(f"[{current_speaker}]: {' '.join(current_text)}")

    return {
        "text": "\n".join(full_text_parts),
        "language": result.get("language", language),
        "speakers": sorted(list(speakers_seen)),
        "speaker_count": len(speakers_seen),
        "segments": segments,
    }


def transcribe_streaming(
    audio_path: str,
    model_name: str = "base",
    language: Optional[str] = None,
    vad_filter: bool = True,  # Re-enabled - faster-whisper VAD improves accuracy
) -> Generator[dict, None, None]:
    """Stream transcription results as segments are processed."""
    model = get_model(model_name)

    # Load and preprocess audio (or use path directly if librosa unavailable)
    audio_input = load_and_preprocess_audio(audio_path)

    segments, info = model.transcribe(
        audio_input,
        language=language,
        vad_filter=vad_filter,
        word_timestamps=True,
        **get_decode_options(),
    )

    yield {
        "type": "info",
        "language": info.language,
        "language_probability": info.language_probability,
        "duration": info.duration,
    }

    for segment in segments:
        yield {
            "type": "segment",
            "start": segment.start,
            "end": segment.end,
            "text": segment.text.strip(),
        }

    yield {"type": "done"}


def main() -> int:
    parser = argparse.ArgumentParser(description="Whisper speech-to-text transcription")
    parser.add_argument("audio_path", nargs="?", help="Path to audio file")
    parser.add_argument(
        "--model", default="small",
        choices=["tiny", "base", "small", "medium", "large-v2", "large-v3", "turbo"],
        help="Whisper model to use (default: small)"
    )
    parser.add_argument("--language", help="Language code (e.g., en, es, fr)")
    parser.add_argument(
        "--task", default="transcribe", choices=["transcribe", "translate"],
        help="transcribe or translate to English"
    )
    parser.add_argument("--streaming", action="store_true", help="Streaming mode (JSONL output)")
    parser.add_argument("--no-vad", action="store_true", help="Disable VAD filtering")
    parser.add_argument("--word-timestamps", action="store_true", help="Include word timestamps")
    parser.add_argument("--list-languages", action="store_true", help="List supported languages")

    # Diarization options
    parser.add_argument("--diarize", action="store_true", help="Enable speaker diarization (whisperX, requires HF token)")
    parser.add_argument("--diarize-local", action="store_true", help="Enable LOCAL speaker diarization (no API needed)")
    parser.add_argument("--hf-token", help="HuggingFace token for whisperX diarization")
    parser.add_argument("--num-speakers", type=int, help="Exact number of speakers (for local diarization)")
    parser.add_argument("--min-speakers", type=int, help="Minimum number of speakers (whisperX)")
    parser.add_argument("--max-speakers", type=int, help="Maximum number of speakers (whisperX)")

    args = parser.parse_args()

    if args.list_languages:
        sys.stdout.write(json.dumps({
            "count": len(SUPPORTED_LANGUAGES),
            "languages": SUPPORTED_LANGUAGES,
            "diarization": {
                "whisperx_available": WHISPERX_AVAILABLE,
                "local_available": SIMPLE_DIARIZER_AVAILABLE,
            },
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
        if args.diarize_local:
            # Local diarization mode (no API needed)
            result = transcribe_with_local_diarization(
                args.audio_path,
                model_name=args.model,
                language=args.language,
                num_speakers=args.num_speakers,
            )
            sys.stdout.write(json.dumps(result, ensure_ascii=False))
            sys.stdout.flush()

        elif args.diarize:
            # WhisperX diarization mode (requires HF token)
            result = transcribe_with_diarization(
                args.audio_path,
                model_name=args.model,
                language=args.language,
                hf_token=args.hf_token,
                min_speakers=args.min_speakers,
                max_speakers=args.max_speakers,
            )
            sys.stdout.write(json.dumps(result, ensure_ascii=False))
            sys.stdout.flush()

        elif args.streaming:
            # Streaming mode
            for item in transcribe_streaming(
                args.audio_path,
                model_name=args.model,
                language=args.language,
                vad_filter=not args.no_vad,
            ):
                sys.stdout.write(json.dumps(item, ensure_ascii=False) + "\n")
                sys.stdout.flush()

        else:
            # Standard transcription
            result = transcribe_audio(
                args.audio_path,
                model_name=args.model,
                language=args.language,
                task=args.task,
                vad_filter=not args.no_vad,
                word_timestamps=args.word_timestamps,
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
