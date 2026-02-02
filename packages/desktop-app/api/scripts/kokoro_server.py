#!/usr/bin/env python3
"""
Persistent Kokoro TTS server.

Keeps the model loaded in memory and processes TTS requests via stdin/stdout.
This avoids the model loading time on each synthesis.

Protocol:
- Reads JSON requests from stdin (one per line)
- Writes JSON responses to stdout (one per line)
- Request: {"id": "uuid", "text": "...", "voice": "af_nicole", "speed": 1.2, "lang": "en-us", "output_path": "/tmp/out.wav"}
- Response: {"id": "uuid", "output_path": "/tmp/out.wav", "duration": 1.5}
- Error: {"id": "uuid", "error": "message"}
"""

import json
import sys
import os
import time
from typing import Optional

# Ensure UTF-8 stdio on Windows to avoid charmap decode errors
if hasattr(sys, "stdin") and hasattr(sys.stdin, "reconfigure"):
    try:
        sys.stdin.reconfigure(encoding="utf-8", errors="replace")
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
        sys.stderr.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass

# Suppress warnings
os.environ['TF_CPP_MIN_LOG_LEVEL'] = '3'

# Configure ONNX runtime - single thread uses less memory (~140MB less) with minimal speed penalty
os.environ['OMP_NUM_THREADS'] = '1'
os.environ['OMP_WAIT_POLICY'] = 'PASSIVE'  # Reduce CPU spin-wait

# CoreML can accelerate inference on Apple Silicon. Enable by default on macOS unless overridden.
USE_COREML = os.environ.get("AGLIT_KOKORO_USE_COREML", "1" if sys.platform == "darwin" else "0") == "1"

# Try to load espeakng-loader for multilingual support
try:
    import espeakng_loader
    os.environ['PHONEMIZER_ESPEAK_LIBRARY'] = espeakng_loader.get_library_path()
    os.environ['PHONEMIZER_ESPEAK_DATA_PATH'] = espeakng_loader.get_data_path()
except ImportError:
    pass

# Monkey-patch numpy to allow pickle loading for kokoro voice files.
# kokoro_onnx calls np.load() on .bin/.npz voice files that contain pickled
# object arrays. Newer numpy (1.16.3+) defaults allow_pickle=False, causing:
#   "ValueError: Object arrays cannot be loaded when allow_pickle=False"
import numpy as _np
_np_load_original = _np.load
def _np_load_allow_pickle(*args, **kwargs):
    kwargs.setdefault('allow_pickle', True)
    return _np_load_original(*args, **kwargs)
_np.load = _np_load_allow_pickle

# Check for kokoro
try:
    from kokoro_onnx import Kokoro
    import soundfile as sf
    KOKORO_AVAILABLE = True
except ModuleNotFoundError:
    KOKORO_AVAILABLE = False
    print(json.dumps({"error": "Kokoro not installed", "fatal": True}), flush=True)
    sys.exit(1)

# Try to load Misaki G2P for pronunciation control syntax: [word](/phonemes/)
MISAKI_AVAILABLE = False
misaki_g2p = {}  # Language -> G2P instance cache
try:
    from misaki import en as misaki_en
    # Initialize English G2P (most common)
    misaki_g2p['en'] = misaki_en.G2P(trf=False, british=False, fallback=None)
    MISAKI_AVAILABLE = True
except ImportError:
    pass  # Misaki not installed, pronunciation syntax won't work

# Try to load additional language G2P modules
try:
    from misaki import ja as misaki_ja
    misaki_g2p['ja'] = misaki_ja.G2P()
except ImportError:
    pass  # Japanese G2P not available (needs fugashi)

try:
    from misaki import ko as misaki_ko
    misaki_g2p['ko'] = misaki_ko.G2P()
except ImportError:
    pass  # Korean G2P not available

try:
    from misaki import zh as misaki_zh
    misaki_g2p['zh'] = misaki_zh.G2P()
except ImportError:
    pass  # Chinese G2P not available

try:
    from misaki import vi as misaki_vi
    misaki_g2p['vi'] = misaki_vi.G2P()
except ImportError:
    pass  # Vietnamese G2P not available


import re

# IPA vowels for timing estimation (vowels take longer to pronounce)
IPA_VOWELS = set('aɑæʌəɔoɒeɛiɪuʊyøœɐɜɞɘɵʉɨɶɤʏɚɝ')
# Diphthongs and long vowels (even longer)
IPA_DIPHTHONGS = {'aɪ', 'aʊ', 'eɪ', 'oʊ', 'ɔɪ', 'ɪə', 'eə', 'ʊə', 'aɪə', 'aʊə'}


def parse_ipa_phonemes(phonemes_str: str) -> list[str]:
    """
    Parse IPA string into individual phonemes, handling diphthongs.
    Skips stress markers (ˈˌ), syllable boundaries (.), and spaces.
    """
    result = []
    i = 0
    skip_chars = set('ˈˌ. ')  # Stress markers, syllable boundaries, spaces

    while i < len(phonemes_str):
        char = phonemes_str[i]

        # Skip non-phoneme characters
        if char in skip_chars:
            i += 1
            continue

        # Check for diphthongs (2-3 character combinations)
        for length in [3, 2]:
            if i + length <= len(phonemes_str):
                segment = phonemes_str[i:i+length]
                # Clean segment of stress markers
                clean = ''.join(c for c in segment if c not in skip_chars)
                if clean in IPA_DIPHTHONGS:
                    result.append(clean)
                    i += length
                    break
        else:
            # Single phoneme
            result.append(char)
            i += 1

    return result


def get_phoneme_timing(text: str, duration: float, lang: str) -> list[dict]:
    """
    Extract phonemes from text and estimate timing based on audio duration.

    Uses Misaki G2P to convert text to IPA phonemes, then distributes
    the audio duration proportionally (vowels take ~1.5x longer than consonants).

    Args:
        text: The text that was synthesized
        duration: The actual audio duration in seconds
        lang: Language code (e.g., 'en-us', 'ja', 'ko')

    Returns:
        List of dicts with 'phoneme', 'start', 'end' keys
    """
    if not MISAKI_AVAILABLE:
        return []

    # Get the appropriate G2P for the language
    lang_key = lang.split('-')[0]  # 'en-us' -> 'en'
    g2p = misaki_g2p.get(lang_key)

    if not g2p:
        return []

    try:
        # Convert text to phonemes
        phonemes_str, _ = g2p(text)
        if not phonemes_str:
            return []

        # Parse into individual phonemes
        phonemes = parse_ipa_phonemes(phonemes_str)
        if not phonemes:
            return []

        # Calculate timing weights
        # Vowels: 1.5x weight, Diphthongs: 2.0x weight, Consonants: 1.0x weight
        def get_weight(p: str) -> float:
            if p in IPA_DIPHTHONGS:
                return 2.0
            elif p in IPA_VOWELS or any(c in IPA_VOWELS for c in p):
                return 1.5
            else:
                return 1.0

        weights = [get_weight(p) for p in phonemes]
        total_weight = sum(weights)

        if total_weight == 0:
            return []

        time_per_weight = duration / total_weight

        # Build timing list
        timing = []
        current_time = 0.0
        for phoneme, weight in zip(phonemes, weights):
            phoneme_duration = time_per_weight * weight
            timing.append({
                "phoneme": phoneme,
                "start": round(current_time, 4),
                "end": round(current_time + phoneme_duration, 4)
            })
            current_time += phoneme_duration

        return timing

    except Exception as e:
        log(f"Phoneme timing error: {e}")
        return []

def preprocess_ssml(text: str) -> str:
    """
    Convert SSML markup to Misaki G2P syntax.

    Supported SSML tags:
    - <speak>...</speak> - wrapper, just extract content
    - <phoneme alphabet="ipa" ph="...">text</phoneme> - pronunciation
    - <break time="500ms"/> - converted to punctuation pause
    - <prosody>, <emphasis> - stripped, content preserved
    - <say-as> - stripped, content preserved

    This adds negligible latency (<1ms) since it's just regex processing.
    The main bottleneck is always the TTS synthesis itself.
    """
    if not text or '<' not in text:
        return text

    result = text

    # Extract content from <speak> wrapper
    speak_match = re.search(r'<speak[^>]*>(.*?)</speak>', result, re.DOTALL | re.IGNORECASE)
    if speak_match:
        result = speak_match.group(1).strip()

    # Convert <phoneme> tags to Misaki [word](/phonemes/) syntax
    # Pattern: <phoneme alphabet="ipa" ph="phonemes">word</phoneme>
    def phoneme_to_misaki(match):
        ph = match.group(1) or match.group(2)  # ph attribute value
        word = match.group(3)
        if ph and word:
            return f'[{word}](/{ph}/)'
        return word or ''

    # Match both attribute orders: alphabet="ipa" ph="..." or ph="..." alphabet="ipa"
    result = re.sub(
        r'<phoneme[^>]*?(?:ph=["\']([^"\']+)["\']|alphabet=["\'][^"\']+["\'])[^>]*?(?:ph=["\']([^"\']+)["\'])?[^>]*>([^<]*)</phoneme>',
        phoneme_to_misaki,
        result,
        flags=re.IGNORECASE
    )

    # Convert <break> tags to punctuation (comma = short pause, period = longer)
    # <break time="200ms"/> or <break strength="medium"/>
    def break_to_punctuation(match):
        time_ms = match.group(1)
        strength = match.group(2)
        if time_ms:
            ms = int(time_ms)
            if ms >= 500:
                return '... '  # Long pause
            elif ms >= 200:
                return ', '    # Medium pause
            else:
                return ' '     # Short pause
        elif strength:
            strength = strength.lower()
            if strength in ('strong', 'x-strong'):
                return '... '
            elif strength in ('medium', 'weak'):
                return ', '
        return ' '

    result = re.sub(
        r'<break[^>]*?(?:time=["\'](\d+)ms["\']|strength=["\']([^"\']+)["\'])[^>]*/?>',
        break_to_punctuation,
        result,
        flags=re.IGNORECASE
    )

    # Strip remaining SSML tags but keep their content
    # This handles: <prosody>, <emphasis>, <say-as>, <voice>, etc.
    result = re.sub(r'</?(?:prosody|emphasis|say-as|voice|sub|lang|p|s)[^>]*>', '', result, flags=re.IGNORECASE)

    # Clean up any remaining XML-style tags
    result = re.sub(r'<[^>]+>', '', result)

    # Clean up extra whitespace
    result = re.sub(r'\s+', ' ', result).strip()

    return result


# Namespaced marker pattern: ${namespace:value} or ${namespace:value:option}
# Examples: ${action:wave}, ${action:nod:loop}, ${action:thinking:3.5}, ${knowledge:weather}
# Fallback syntax supported: ${namespace:value || 'default'} or ${namespace:value:option || 'default'}
NAMESPACED_MARKER_REGEX = re.compile(r'\$\{(\w+):(\w+)(?::([^}|]+))?(?:\s*\|\|\s*[\'"]([^"\']+)[\'"])?\}')

# Known marker namespaces
MARKER_NAMESPACE_ACTION = 'action'      # Animation/action markers
MARKER_NAMESPACE_KNOWLEDGE = 'knowledge'  # Knowledge injection markers
MARKER_NAMESPACE_EMOTION = 'emotion'    # Emotion expression markers


def parse_markers(text: str) -> tuple[str, dict[str, list[dict]]]:
    """
    Parse namespaced markers from text and return clean text + markers by namespace.

    Marker format: ${namespace:value} or ${namespace:value:option}
    Fallback syntax: ${namespace:value || 'default'} or ${namespace:value:option || 'default'}

    Supported namespaces:
      - action: Avatar animations
        ${action:wave}        - play animation once, starting at this position
        ${action:wave:loop}   - loop animation for entire speech duration
        ${action:wave:2.5}    - play animation for 2.5 seconds

      - knowledge: Knowledge injection (passed through to LLM context)
        ${knowledge:weather}  - inject weather knowledge
        ${knowledge:calendar} - inject calendar knowledge
        ${knowledge:firstName || 'friend'}  - with fallback if not available

      - emotion: Emotion expression
        ${emotion:happy}      - express emotion at this position

    Returns: (clean_text, markers_by_namespace)
      markers_by_namespace: {
        "action": [{"name": "wave", "position": 0.25, "loop": False, "duration": None}],
        "knowledge": [{"topic": "weather", "position": 0.0, "fallback": None}],
        "emotion": [{"name": "happy", "position": 0.5}]
      }
      position is 0.0-1.0 ratio through the text
    """
    if not text or '${' not in text:
        return text, {}

    markers: dict[str, list[dict]] = {}
    clean_parts = []
    last_end = 0
    text_without_markers_len = len(NAMESPACED_MARKER_REGEX.sub('', text))

    for match in NAMESPACED_MARKER_REGEX.finditer(text):
        # Add text before this marker
        clean_parts.append(text[last_end:match.start()])

        namespace = match.group(1).lower()
        value = match.group(2).lower()
        option = match.group(3).strip() if match.group(3) else None
        fallback = match.group(4)  # Fallback value from || 'default' syntax

        # Calculate position as ratio of clean text
        clean_so_far = len(''.join(clean_parts))
        position = clean_so_far / text_without_markers_len if text_without_markers_len > 0 else 0.0

        # Initialize namespace list if needed
        if namespace not in markers:
            markers[namespace] = []

        if namespace == MARKER_NAMESPACE_ACTION:
            # Action/animation marker
            marker = {
                "name": value,
                "position": position,  # 0.0 to 1.0
                "loop": False,
                "duration": None,
                "fallback": fallback,
            }
            if option:
                if option.lower() == 'loop':
                    marker["loop"] = True
                else:
                    try:
                        marker["duration"] = float(option)
                    except ValueError:
                        pass  # Invalid option, ignore
            markers[namespace].append(marker)

        elif namespace == MARKER_NAMESPACE_KNOWLEDGE:
            # Knowledge injection marker
            marker = {
                "topic": value,
                "position": position,
                "context": option,  # Optional additional context
                "fallback": fallback,
            }
            markers[namespace].append(marker)

        elif namespace == MARKER_NAMESPACE_EMOTION:
            # Emotion marker
            marker = {
                "name": value,
                "position": position,
                "intensity": None,
                "fallback": fallback,
            }
            if option:
                try:
                    marker["intensity"] = float(option)
                except ValueError:
                    pass
            markers[namespace].append(marker)

        else:
            # Generic marker for unknown namespaces
            marker = {
                "value": value,
                "position": position,
                "option": option,
                "fallback": fallback,
            }
            markers[namespace].append(marker)

        last_end = match.end()

    # Add remaining text
    clean_parts.append(text[last_end:])
    clean_text = ''.join(clean_parts).strip()
    clean_text = re.sub(r'\s+', ' ', clean_text)  # Normalize whitespace

    return clean_text, markers


def parse_animation_markers(text: str) -> tuple[str, list[dict]]:
    """
    Parse animation markers from text. Wrapper for backward compatibility.

    Returns: (clean_text, animations)
      animations: [{"name": "wave", "position": 0.25, "loop": False, "duration": None}]
    """
    clean_text, markers = parse_markers(text)
    animations = markers.get(MARKER_NAMESPACE_ACTION, [])
    return clean_text, animations


def calculate_animation_times(animations: list[dict], audio_duration: float) -> list[dict]:
    """
    Convert animation position ratios to actual timestamps.

    Input:  [{"name": "wave", "position": 0.0, "loop": True}]
    Output: [{"name": "wave", "time": 0.0, "loop": True, "duration": 3.5}]

    When no duration or loop is specified, defaults to playing the animation
    for the remainder of the audio (same as loop but without looping).
    """
    result = []
    for anim in animations:
        time = anim["position"] * audio_duration
        remaining_time = round(audio_duration - time, 3)
        entry = {
            "name": anim["name"],
            "time": round(time, 3),
        }
        if anim["loop"]:
            entry["loop"] = True
            entry["duration"] = remaining_time  # Loop until end
        elif anim["duration"]:
            entry["duration"] = anim["duration"]  # Explicit duration
        else:
            # No duration specified - play for remainder of audio (but don't loop)
            entry["duration"] = remaining_time
        result.append(entry)
    return result


# Enable verbose logging with AGLIT_KOKORO_DEBUG=1
VERBOSE_LOG = os.environ.get('AGLIT_KOKORO_DEBUG', '0') == '1'


def log(msg: str, verbose: bool = False) -> None:
    """Log to stderr (stdout is reserved for responses).

    Args:
        msg: Message to log
        verbose: If True, only log when AGLIT_KOKORO_DEBUG=1
    """
    if verbose and not VERBOSE_LOG:
        return
    print(f"[KokoroServer] {msg}", file=sys.stderr, flush=True)


# Global model instance
kokoro: Optional[Kokoro] = None

# Voice embedding cache - avoids recomputing embeddings on every request
# Keys are voice names (e.g., "af_nicole"), values are numpy arrays
_voice_embedding_cache: dict[str, any] = {}

DEFAULT_VOICE = 'am_adam:0.5+af_nicole:0.5'
DEFAULT_SPEED = 1.2


def get_model_dir() -> str:
    """Get the directory containing Kokoro models."""
    # Check environment variable first
    if os.environ.get('KOKORO_MODEL_DIR'):
        return os.environ['KOKORO_MODEL_DIR']

    # Default to venv models directory
    venv_dir = os.path.dirname(os.path.dirname(sys.executable))
    return os.path.join(venv_dir, 'models')


def initialize_model() -> bool:
    """Load the Kokoro model."""
    global kokoro

    model_dir = get_model_dir()
    model_path = os.path.join(model_dir, 'kokoro-v1.0.onnx')
    voices_path = os.path.join(model_dir, 'voices-v1.0.bin')

    if not os.path.exists(model_path):
        log(f"Model not found: {model_path}")
        return False

    if not os.path.exists(voices_path):
        log(f"Voices not found: {voices_path}")
        return False

    log(f"Loading model from {model_path}")
    start = time.time()
    kokoro = Kokoro(model_path, voices_path)

    # Enable CoreML for ~1.45x speedup on Apple Silicon
    if USE_COREML:
        try:
            import onnxruntime as ort
            sess = ort.InferenceSession(
                model_path,
                providers=['CoreMLExecutionProvider', 'CPUExecutionProvider']
            )
            kokoro.sess = sess  # Replace with CoreML-enabled session
            log("CoreML acceleration enabled")
        except Exception as e:
            log(f"CoreML not available, using CPU: {e}")

    elapsed = time.time() - start

    # Log which execution provider is being used
    try:
        providers = kokoro.sess.get_providers()
        log(f"Model loaded in {elapsed:.2f}s using providers: {providers}")
    except Exception:
        log(f"Model loaded in {elapsed:.2f}s")

    return True


def get_single_voice_embedding(voice_name: str):
    """Get embedding for a single voice, using cache."""
    global kokoro, _voice_embedding_cache

    voice_name = voice_name.strip()
    if voice_name in _voice_embedding_cache:
        return _voice_embedding_cache[voice_name]

    emb = kokoro.get_voice_style(voice_name)
    _voice_embedding_cache[voice_name] = emb
    log(f"Cached voice embedding: {voice_name}")
    return emb


def get_voice_embedding(voice_spec: str):
    """Get voice embedding, handling blended voices with caching."""
    global kokoro, _voice_embedding_cache

    # Check if the full spec is already cached (for blended voices)
    if voice_spec in _voice_embedding_cache:
        return _voice_embedding_cache[voice_spec]

    if '+' in voice_spec:
        # Parse blended voice: "voice1:weight1+voice2:weight2"
        parts = voice_spec.split('+')
        parsed: list[tuple[str, float]] = []
        for part in parts:
            name = part
            weight = 1.0
            if ':' in part:
                name, weight_str = part.split(':', 1)
                try:
                    weight = float(weight_str)
                except ValueError:
                    log(f"Invalid weight '{weight_str}' in voice spec: {voice_spec}")
                    weight = 1.0
            parsed.append((name.strip(), weight))

        total_weight = sum(weight for _, weight in parsed if weight > 0)
        if total_weight <= 0:
            log(f"Invalid blended weights for voice spec: {voice_spec}, falling back to equal weights")
            total_weight = float(len(parsed)) if parsed else 1.0

        blended = None
        for name, weight in parsed:
            emb = get_single_voice_embedding(name)
            normalized_weight = weight / total_weight if total_weight else 1.0
            if blended is None:
                blended = emb * normalized_weight
            else:
                blended = blended + emb * normalized_weight

        # Cache the blended result
        _voice_embedding_cache[voice_spec] = blended
        log(f"Cached blended voice embedding: {voice_spec}")
        return blended
    else:
        return get_single_voice_embedding(voice_spec)


def preprocess_with_misaki(text: str, lang: str) -> tuple[str, bool]:
    """
    Preprocess text with Misaki G2P if available.
    Handles pronunciation syntax: [word](/phonemes/)

    Returns: (processed_text, is_phonemes)
    """
    if not MISAKI_AVAILABLE:
        return text, False

    # Check if text contains pronunciation syntax
    if '[' not in text or '](/' not in text:
        return text, False

    # Get the appropriate G2P for the language
    lang_key = lang.split('-')[0]  # 'en-us' -> 'en'
    g2p = misaki_g2p.get(lang_key)

    if not g2p:
        # Only English G2P is initialized for now
        if lang_key == 'en':
            return text, False
        # For other languages, skip G2P processing
        return text, False

    try:
        phonemes, _ = g2p(text)
        log(f"Misaki G2P: '{text[:30]}...' -> '{phonemes[:30]}...'")
        return phonemes, True
    except Exception as e:
        log(f"Misaki G2P error: {e}")
        return text, False


def synthesize(
    text: str,
    output_path: str,
    voice: str = DEFAULT_VOICE,
    speed: float = DEFAULT_SPEED,
    lang: str = 'en-us'
) -> dict:
    """Synthesize text to speech with optional namespaced markers."""
    global kokoro

    if kokoro is None:
        return {"error": "Model not loaded"}

    try:
        start = time.time()

        # Step 1: Parse namespaced markers ${action:wave}, ${knowledge:weather}, etc.
        text_no_markers, markers = parse_markers(text)
        actions = markers.get(MARKER_NAMESPACE_ACTION, [])
        knowledge = markers.get(MARKER_NAMESPACE_KNOWLEDGE, [])
        emotions = markers.get(MARKER_NAMESPACE_EMOTION, [])

        # Debug: Log the cleaned text to verify markers are stripped (verbose mode only)
        log(f"Original text: '{text[:60]}...' " if len(text) > 60 else f"Original text: '{text}'", verbose=True)
        log(f"Cleaned text: '{text_no_markers[:60]}...' " if len(text_no_markers) > 60 else f"Cleaned text: '{text_no_markers}'", verbose=True)

        if actions:
            log(f"Actions: {[a['name'] for a in actions]}", verbose=True)
        if knowledge:
            log(f"Knowledge: {[k['topic'] for k in knowledge]}", verbose=True)
        if emotions:
            log(f"Emotions: {[e['name'] for e in emotions]}", verbose=True)

        # Step 2: Convert SSML to Misaki syntax (if SSML present)
        preprocessed = preprocess_ssml(text_no_markers)
        if preprocessed != text_no_markers:
            log(f"SSML preprocessed: '{text_no_markers[:40]}...' -> '{preprocessed[:40]}...'", verbose=True)

        # Step 3: Process Misaki G2P for pronunciation control [word](/phonemes/)
        processed_text, is_phonemes = preprocess_with_misaki(preprocessed, lang)

        voice_emb = get_voice_embedding(voice)
        try:
            samples, sr = kokoro.create(
                processed_text,
                voice=voice_emb,
                speed=speed,
                lang=lang,
                is_phonemes=is_phonemes
            )
        except TypeError as err:
            # Older kokoro_onnx does not support is_phonemes
            if "is_phonemes" in str(err):
                samples, sr = kokoro.create(
                    processed_text,
                    voice=voice_emb,
                    speed=speed,
                    lang=lang
                )
            else:
                raise

        # Ensure parent directory exists before writing
        output_dir = os.path.dirname(output_path)
        if output_dir and not os.path.exists(output_dir):
            os.makedirs(output_dir, exist_ok=True)

        sf.write(output_path, samples, sr)

        duration = len(samples) / sr
        elapsed = time.time() - start

        log(f"Synthesized {duration:.1f}s audio in {elapsed:.2f}s: '{text[:50]}...' " if len(text) > 50 else f"Synthesized {duration:.1f}s audio in {elapsed:.2f}s: '{text}'", verbose=True)

        result = {
            "output_path": output_path,
            "duration": duration,
            "elapsed": elapsed,
        }

        # Step 4: Calculate marker times based on actual audio duration
        if actions:
            result["animations"] = calculate_animation_times(actions, duration)
            log(f"Animation timeline: {result['animations']}", verbose=True)

        # Include knowledge markers for upstream processing (e.g., LLM context injection)
        if knowledge:
            result["knowledge"] = knowledge

        # Include emotion markers for avatar expression control
        if emotions:
            result["emotions"] = emotions

        # Include any other namespaced markers
        other_namespaces = {k: v for k, v in markers.items()
                          if k not in (MARKER_NAMESPACE_ACTION, MARKER_NAMESPACE_KNOWLEDGE, MARKER_NAMESPACE_EMOTION)}
        if other_namespaces:
            result["markers"] = other_namespaces

        # Step 5: Extract phoneme timing for lip sync
        # Use the original text (before marker removal) for G2P
        phoneme_timing = get_phoneme_timing(text_no_markers, duration, lang)
        if phoneme_timing:
            result["phonemes"] = phoneme_timing
            log(f"Phoneme timing: {len(phoneme_timing)} phonemes", verbose=True)

        return result
    except Exception as e:
        log(f"Synthesis error: {e}")
        import traceback
        traceback.print_exc(file=sys.stderr)
        return {"error": str(e)}


def main() -> int:
    log("Starting persistent Kokoro TTS server...")

    # Initialize model
    if not initialize_model():
        print(json.dumps({"error": "Failed to load model", "fatal": True}), flush=True)
        return 1

    # Warm up with short phrases (JIT compilation happens on first runs)
    log("Warming up model...")
    import tempfile
    warmup_path = os.path.join(tempfile.gettempdir(), "kokoro_warmup.wav")
    # Run 2 warmup passes - JIT is stable after 2 iterations
    for i in range(2):
        synthesize("Hi", warmup_path, speed=1.5)
    if os.path.exists(warmup_path):
        os.remove(warmup_path)
    log("Warmup complete")

    # Signal ready
    print(json.dumps({"ready": True}), flush=True)
    log("Ready for TTS requests")

    # Process requests
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue

        try:
            request = json.loads(line)
        except json.JSONDecodeError as e:
            print(json.dumps({"error": f"Invalid JSON: {e}"}), flush=True)
            continue

        request_id = request.get("id", "unknown")

        if request.get("cmd") == "ping":
            print(json.dumps({"id": request_id, "pong": True}), flush=True)
            continue

        if request.get("cmd") == "shutdown":
            log("Shutdown requested")
            print(json.dumps({"id": request_id, "shutdown": True}), flush=True)
            break

        text = request.get("text")
        if not text:
            print(json.dumps({"id": request_id, "error": "Missing text"}), flush=True)
            continue

        output_path = request.get("output_path")
        if not output_path:
            import tempfile
            output_path = os.path.join(tempfile.gettempdir(), f"kokoro_{request_id}.wav")

        voice = request.get("voice", DEFAULT_VOICE)
        speed = request.get("speed", DEFAULT_SPEED)
        lang = request.get("lang", "en-us")

        result = synthesize(text, output_path, voice, speed, lang)
        result["id"] = request_id

        print(json.dumps(result), flush=True)

    log("Server shutting down")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except KeyboardInterrupt:
        log("Interrupted")
        sys.exit(0)
    except Exception as e:
        log(f"Fatal error: {e}")
        import traceback
        traceback.print_exc(file=sys.stderr)
        print(json.dumps({"error": str(e), "fatal": True}), flush=True)
        sys.exit(1)
