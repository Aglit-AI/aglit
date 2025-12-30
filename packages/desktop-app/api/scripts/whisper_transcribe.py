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

# Check for faster-whisper
try:
    from faster_whisper import WhisperModel
except ModuleNotFoundError as exc:
    sys.stdout.write(json.dumps({
        "error": (
            "faster-whisper is required (install with `pip install faster-whisper`). "
            f"Import failure: {exc}"
        ),
        "error_code": "FASTER_WHISPER_MISSING"
    }))
    sys.stdout.flush()
    sys.exit(1)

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


def get_model(model_name: str = "base", device: str = "auto", compute_type: str = "auto") -> WhisperModel:
    """Get or create a cached WhisperModel instance."""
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
    threshold: float = 1.5,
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

    # Load audio and get embeddings for each segment
    encoder = get_voice_encoder()

    # Load audio file
    wav, sr = librosa.load(audio_path, sr=16000)

    # Get embeddings for each segment
    embeddings = []
    valid_segments = []

    for seg in whisper_segments:
        start_sample = int(seg["start"] * sr)
        end_sample = int(seg["end"] * sr)
        segment_wav = wav[start_sample:end_sample]

        # Skip very short segments
        if len(segment_wav) < sr * 0.5:  # Less than 0.5 seconds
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
        speaker_labels = [0] * len(whisper_segments)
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

    for i, seg in enumerate(whisper_segments):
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
    model = get_model(model_name)

    # Load and preprocess audio (or use path directly if librosa unavailable)
    audio_input = load_and_preprocess_audio(audio_path)

    segments, info = model.transcribe(
        audio_input,
        language=language,
        task=task,
        vad_filter=vad_filter,
        word_timestamps=word_timestamps,
    )

    result_segments = []
    full_text = []

    for segment in segments:
        # Skip segments with high no_speech probability (likely noise)
        if hasattr(segment, 'no_speech_prob') and segment.no_speech_prob > 0.7:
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
    device = "cuda" if torch.cuda.is_available() else "cpu"
    compute_type = "float16" if device == "cuda" else "int8"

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
        "--model", default="base",
        choices=["tiny", "base", "small", "medium", "large-v2", "large-v3", "turbo"],
        help="Whisper model to use (default: base)"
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
