#!/usr/bin/env python3
"""
MLX-backed runner for ACE-Step (p1_music) that actually generates audio.

Goal:
- Avoid PyTorch MPS slow-paths by running the diffusion denoiser in MLX (Metal GPU).
- Keep audio encoding/decoding (MusicDCAE + vocoder) and text/lyric encoding in PyTorch.

Scope (intentionally minimal for now):
- action=create  -> text2music
- action=edit with mask_mode=repaint -> repaint (masked retake) using src_audio_path

This does NOT implement FlowEdit (task=edit without repaint), because FlowEdit relies on
calc_v() and additional logic that isn't ported to MLX yet.

Protocol:
- CLI: --request /abs/path/to/request.json (same as p1_music_ace_runner.py)
- Writes a single JSON object to stdout (compatible with music-tool.ts parseRunnerJson()).
"""

from __future__ import annotations

import argparse
import json
import math
import os
import re
import sys
import time
from pathlib import Path

# Avoid tokenizer fork deadlocks when we spawn subprocesses (ffmpeg/afconvert).
os.environ.setdefault("TOKENIZERS_PARALLELISM", "false")


def _bool(value, default=False):
    if value is None:
        return default
    if isinstance(value, bool):
        return value
    text = str(value).strip().lower()
    if text in ("1", "true", "yes", "on"):
        return True
    if text in ("0", "false", "no", "off"):
        return False
    return default


def _number(value, default):
    if value is None:
        return default
    try:
        return float(value)
    except Exception:
        return default


def _integer(value, default):
    if value is None:
        return default
    try:
        return int(value)
    except Exception:
        return default


def _resolve_output_path(raw_path: str) -> str:
    output_path = Path(raw_path).expanduser().resolve()
    output_path.parent.mkdir(parents=True, exist_ok=True)
    return str(output_path)


def _resolve_result_path(result, explicit_output_path: str) -> str:
    if isinstance(result, list) and len(result) > 0:
        first = result[0]
        if isinstance(first, str):
            return first
    if isinstance(result, str):
        return result
    return explicit_output_path


def _maybe_autogain_audio(wav, *, max_gain_db: float = 24.0, target_peak: float = 0.95):
    """
    wav: torch tensor [C, T] float
    If the peak is extremely low, apply a capped gain so the segment isn't "blank"
    after saving/splicing.
    """
    import torch  # pylint: disable=import-error,import-outside-toplevel

    if wav is None:
        return wav, {"applied": False, "reason": "none"}
    x = wav.detach().float()
    if x.numel() == 0:
        return wav, {"applied": False, "reason": "empty"}
    # If NaNs/Infs slip through (typically from a bad diffusion step), don't attempt
    # gain staging; report it so the caller can fail loudly.
    if not torch.isfinite(x).all():
        return wav, {"applied": False, "reason": "non_finite"}
    peak = float(torch.max(torch.abs(x)).item())
    if peak <= 0.0:
        return wav, {"applied": False, "reason": "zero_peak"}
    # If already audible enough, leave it alone.
    if peak >= 0.02:
        return wav, {"applied": False, "peak": peak}

    desired_gain = float(target_peak) / peak
    max_gain = 10.0 ** (float(max_gain_db) / 20.0)
    gain = min(desired_gain, max_gain)
    y = (x * gain).clamp(-1.0, 1.0)
    return y.to(dtype=wav.dtype, device=wav.device), {"applied": True, "peak_before": peak, "gain": gain}


def _soundfile_write_wav(path: str, data, sample_rate: int):
    """
    Write PCM16 WAV for maximum playback compatibility (QuickTime, browser audio tags, etc.).
    soundfile expects [T, C].
    """
    import numpy as np  # pylint: disable=import-outside-toplevel
    import soundfile as sf  # pylint: disable=import-error,import-outside-toplevel
    import torch  # pylint: disable=import-error,import-outside-toplevel

    if isinstance(data, torch.Tensor):
        arr = data.detach().cpu().float().numpy()
    else:
        arr = np.asarray(data, dtype=np.float32)
    if arr.ndim == 2 and arr.shape[0] <= 8:
        arr = arr.T
    sf.write(str(path), arr.astype(np.float32, copy=False), int(sample_rate), subtype="PCM_16")


def _as_list(value):
    if value is None:
        return None
    if isinstance(value, list):
        return value
    return [value]


def _which_ffmpeg() -> str:
    import shutil  # pylint: disable=import-outside-toplevel

    p = shutil.which("ffmpeg")
    return p or ""


def _which_afconvert() -> str:
    import shutil  # pylint: disable=import-outside-toplevel

    return shutil.which("afconvert") or ""


def _which_afinfo() -> str:
    import shutil  # pylint: disable=import-outside-toplevel

    return shutil.which("afinfo") or ""


def _probe_duration_sec_via_afinfo(path: str) -> float | None:
    """
    Best-effort duration probe using macOS `afinfo` (no ffprobe dependency).
    Returns seconds or None if unavailable/unparseable.
    """
    import subprocess  # pylint: disable=import-outside-toplevel

    afinfo = _which_afinfo()
    if not afinfo:
        return None
    try:
        out = subprocess.check_output([afinfo, str(path)], stderr=subprocess.STDOUT, text=True)
    except Exception:
        return None
    for line in out.splitlines():
        # Example: "estimated duration: 14.628571 sec"
        if "duration:" in line and (" sec" in line or " secs" in line):
            try:
                tail = line.split("duration:", 1)[1].strip()
                val = tail.split(" ", 1)[0].strip()
                return float(val)
            except Exception:
                continue
    return None


def _decode_to_wav_44100_stereo(src_path: str, *, out_path: str) -> str:
    """
    Decode any audio input (mp3/wav/etc) to 44.1kHz stereo WAV using ffmpeg.
    """
    out_path = str(Path(out_path).expanduser().resolve())
    Path(out_path).parent.mkdir(parents=True, exist_ok=True)
    src_path = str(Path(src_path).expanduser().resolve())

    import subprocess  # pylint: disable=import-outside-toplevel

    ffmpeg = _which_ffmpeg()
    if ffmpeg:
        cmd = [
            ffmpeg,
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-i",
            str(src_path),
            "-ac",
            "2",
            "-ar",
            "44100",
            out_path,
        ]
        subprocess.check_call(cmd)
        return out_path

    afconvert = _which_afconvert()
    if not afconvert:
        raise FileNotFoundError("Neither ffmpeg nor afconvert found in PATH; cannot decode audio inputs.")

    # `F32@44100` emits float32 PCM at 44.1kHz. Force 2 channels for consistent downstream logic.
    subprocess.check_call(
        [
            afconvert,
            "-f",
            "WAVE",
            "-d",
            "F32@44100",
            "-c",
            "2",
            str(src_path),
            str(out_path),
        ]
    )
    return out_path


def _clip_audio_for_repaint(
    *,
    src_audio_path: str,
    clip_start_sec: float,
    clip_duration_sec: float,
    out_path: str,
) -> str:
    """
    ffmpeg-based clipper:
    - Works for MP3 inputs without torchaudio/torchcodec.
    - Ensures the output is exactly clip_duration_sec by padding then trimming.
    """
    out_path = str(Path(out_path).expanduser().resolve())
    Path(out_path).parent.mkdir(parents=True, exist_ok=True)

    start = max(0.0, float(clip_start_sec))
    dur = max(0.05, float(clip_duration_sec))

    ffmpeg = _which_ffmpeg()
    if ffmpeg:
        import subprocess  # pylint: disable=import-outside-toplevel

        # apad ensures we always get enough samples; atrim enforces exact duration.
        af = f"apad=pad_dur={dur+0.5},atrim=0:{dur}"
        cmd = [
            ffmpeg,
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-ss",
            f"{start:.6f}",
            "-i",
            str(src_audio_path),
            "-t",
            f"{dur:.6f}",
            "-ac",
            "2",
            "-ar",
            "44100",
            "-af",
            af,
            out_path,
        ]
        subprocess.check_call(cmd)
        return out_path

    # Fallback: decode using afconvert then slice using numpy.
    import numpy as np  # pylint: disable=import-outside-toplevel
    import soundfile as sf  # pylint: disable=import-error,import-outside-toplevel

    tmp_wav = str(Path(out_path).with_suffix("")) + "__full_decode.wav"
    _decode_to_wav_44100_stereo(src_audio_path, out_path=tmp_wav)
    x, sr = sf.read(tmp_wav, always_2d=True, dtype="float32")
    if int(sr) != 44100:
        raise ValueError(f"Unexpected sample rate after decode: {sr}")

    s0 = int(round(start * sr))
    n = int(round(dur * sr))
    s1 = s0 + n
    seg = x[s0:s1, :]
    if seg.shape[0] < n:
        pad = np.zeros((n - seg.shape[0], seg.shape[1]), dtype=np.float32)
        seg = np.concatenate([seg, pad], axis=0)
    sf.write(out_path, seg, int(sr), subtype="PCM_16")
    return out_path


def _splice_repaint_segment(
    *,
    source_audio_path: str,
    repaint_clip_output_path: str,
    target_duration_sec: float,
    clip_start_sec: float,
    repaint_start_sec_in_clip: float,
    repaint_end_sec_in_clip: float,
    out_path: str,
    crossfade_sec: float = 0.02,
) -> dict:
    """
    Numpy-based splicer:
    - Decodes source (mp3/wav) via ffmpeg to wav.
    - Reads wavs with soundfile and splices the repainted region.
    """
    import numpy as np  # pylint: disable=import-outside-toplevel
    import soundfile as sf  # pylint: disable=import-error,import-outside-toplevel

    tmp_dir = Path(out_path).expanduser().resolve().parent
    tmp_dir.mkdir(parents=True, exist_ok=True)

    src_wav = str(tmp_dir / (Path(out_path).stem + "__src_decode.wav"))
    clip_wav = str(tmp_dir / (Path(out_path).stem + "__clip_decode.wav"))
    _decode_to_wav_44100_stereo(source_audio_path, out_path=src_wav)
    _decode_to_wav_44100_stereo(repaint_clip_output_path, out_path=clip_wav)

    src, sr = sf.read(src_wav, always_2d=True, dtype="float32")  # [T, C]
    edited, sr2 = sf.read(clip_wav, always_2d=True, dtype="float32")
    if int(sr2) != int(sr):
        raise RuntimeError(f"sample rate mismatch after decode: src={sr}, clip={sr2}")

    # Crop source to requested duration to match pipeline behavior.
    target_frames = max(1, int(float(target_duration_sec) * float(sr)))
    if src.shape[0] > target_frames:
        src = src[:target_frames, :]

    clip_i0 = max(0, int(float(repaint_start_sec_in_clip) * float(sr)))
    clip_i1 = max(clip_i0 + 1, int(float(repaint_end_sec_in_clip) * float(sr)))
    src_i0 = max(0, int((float(clip_start_sec) + float(repaint_start_sec_in_clip)) * float(sr)))
    src_i1 = src_i0 + (clip_i1 - clip_i0)

    clip_i1 = min(clip_i1, edited.shape[0])
    src_i1 = min(src_i1, src.shape[0])
    frames = min(clip_i1 - clip_i0, src_i1 - src_i0)
    if frames <= 0:
        raise RuntimeError("repaint splice resulted in empty segment")

    clip_i1 = clip_i0 + frames
    src_i1 = src_i0 + frames

    seg = edited[clip_i0:clip_i1, :].copy()
    orig_seg = src[src_i0:src_i1, :]

    fade = int(float(crossfade_sec) * float(sr))
    fade = max(0, min(fade, frames // 2))
    if fade > 0:
        ramp = np.linspace(0.0, 1.0, num=fade, dtype=np.float32)[:, None]
        seg[:fade, :] = seg[:fade, :] * ramp + orig_seg[:fade, :] * (1.0 - ramp)
        seg[-fade:, :] = seg[-fade:, :] * (1.0 - ramp) + orig_seg[-fade:, :] * ramp

    src[src_i0:src_i1, :] = seg

    out_path = str(Path(out_path).expanduser().resolve())
    Path(out_path).parent.mkdir(parents=True, exist_ok=True)
    sf.write(out_path, src, int(sr), subtype="PCM_16")
    return {
        "out_path": out_path,
        "sample_rate": int(sr),
        "src_frames": int(src.shape[0]),
        "splice_src_frames": int(frames),
        "splice_src_range": [int(src_i0), int(src_i1)],
        "splice_clip_range": [int(clip_i0), int(clip_i1)],
        "crossfade_frames": int(fade),
    }


def _load_audio_soundfile(path: str):
    """
    Load audio with soundfile (no torchaudio/torchcodec dependency).
    Returns (torch_tensor [C,T] float32, sample_rate int).
    """
    import numpy as np  # pylint: disable=import-outside-toplevel
    import soundfile as sf  # pylint: disable=import-error,import-outside-toplevel
    import torch  # pylint: disable=import-error,import-outside-toplevel

    data, sr = sf.read(str(path), always_2d=True, dtype="float32")  # [T, C]
    if data.shape[1] == 1:
        data = np.repeat(data, 2, axis=1)
    if data.shape[1] > 2:
        data = data[:, :2]
    # [C, T]
    wav = torch.from_numpy(data.T.copy())
    return wav, int(sr)


_SUPPORT_LANGUAGES = {
    "en",
    "de",
    "fr",
    "es",
    "it",
    "pt",
    "pl",
    "tr",
    "ru",
    "cs",
    "nl",
    "ar",
    "zh",
    "ja",
    "hu",
    "ko",
    "hi",
}
_STRUCTURE_PATTERN = re.compile(r"\[.*?\]")


def _should_force_english_lyrics(line: str) -> bool:
    """
    Heuristic: keep short ASCII lyric lines in English to avoid unstable auto-language
    detection on fragments like "we are brian mouse".
    """
    text = str(line or "").strip()
    if not text:
        return True
    if _STRUCTURE_PATTERN.match(text):
        return True
    # Non-ASCII usually means multilingual lyrics where auto-detection is useful.
    if any(ord(ch) > 127 for ch in text):
        return False
    letters = [ch for ch in text if ch.isalpha()]
    if not letters:
        return True
    latin_letters = [ch for ch in letters if "a" <= ch.lower() <= "z"]
    return (len(latin_letters) / max(1, len(letters))) >= 0.9


def _tokenize_lyrics_runtime_compatible(lyrics: str) -> list[int]:
    """
    Match ACE-Step's runtime lyric tokenization:
    - per-line language detection
    - structure tags encoded as English
    """
    # Import from runtime (acestep) path; caller inserts runtime_path to sys.path.
    from acestep.models.lyrics_utils.lyric_tokenizer import (  # pylint: disable=import-error,import-outside-toplevel
        VoiceBpeTokenizer,
    )

    tok = VoiceBpeTokenizer()
    lang_segment = None
    try:
        from acestep.language_segmentation import (  # pylint: disable=import-error,import-outside-toplevel
            LangSegment,
            language_filters,
        )

        lang_segment = LangSegment()
        lang_segment.setfilters(language_filters.default)
    except Exception:
        lang_segment = None

    def _detect_lang(text: str) -> str:
        if lang_segment is None:
            return "en"
        try:
            _ = lang_segment.getTexts(text)
            counts = lang_segment.getCounts()
            lang = str(counts[0][0]) if counts else "en"
            if len(counts) > 1 and lang == "en":
                lang = str(counts[1][0])
        except Exception:
            lang = "en"
        if lang not in _SUPPORT_LANGUAGES:
            lang = "en"
        if "zh" in lang:
            lang = "zh"
        if "spa" in lang:
            lang = "es"
        return lang

    lines = str(lyrics or "").split("\n")
    lyric_token_idx: list[int] = [261]  # start token (matches pipeline_ace_step.py)
    for line in lines:
        line = str(line).strip()
        if not line:
            lyric_token_idx += [2]
            continue
        lang = "en" if _should_force_english_lyrics(line) else _detect_lang(line)
        try:
            if _STRUCTURE_PATTERN.match(line):
                token_idx = tok.encode(line, "en")
            else:
                token_idx = tok.encode(line, lang)
        except Exception:
            token_idx = tok.encode(line, "en")
        lyric_token_idx = lyric_token_idx + list(token_idx) + [2]
    return lyric_token_idx


def _load_encoder_modules_torch(*, safetensors_path: str, device: str, dtype):
    """
    Load only the ACE-Step *encoder* modules (speaker/genre/lyric encoder) in torch, without
    loading the full 3.5B diffusion transformer blocks.
    """
    import torch  # pylint: disable=import-error,import-outside-toplevel
    from safetensors.torch import load_file  # pylint: disable=import-error,import-outside-toplevel
    from torch import nn  # pylint: disable=import-error,import-outside-toplevel

    from acestep.models.lyrics_utils.lyric_encoder import (  # pylint: disable=import-error,import-outside-toplevel
        ConformerEncoder,
    )

    state = load_file(safetensors_path, device="cpu")

    inner_dim = int(state["genre_embedder.weight"].shape[0])
    text_dim = int(state["genre_embedder.weight"].shape[1])
    spk_dim = int(state["speaker_embedder.weight"].shape[1])
    lyric_vocab = int(state["lyric_embs.weight"].shape[0])
    lyric_hidden = int(state["lyric_embs.weight"].shape[1])

    speaker = nn.Linear(spk_dim, inner_dim, bias=True)
    genre = nn.Linear(text_dim, inner_dim, bias=True)
    lyric_embs = nn.Embedding(lyric_vocab, lyric_hidden)
    lyric_enc = ConformerEncoder(input_size=lyric_hidden, static_chunk_size=0)
    lyric_proj = nn.Linear(lyric_hidden, inner_dim, bias=True)

    # Load weights (subset)
    speaker.load_state_dict(
        {"weight": state["speaker_embedder.weight"], "bias": state["speaker_embedder.bias"]},
        strict=True,
    )
    genre.load_state_dict(
        {"weight": state["genre_embedder.weight"], "bias": state["genre_embedder.bias"]},
        strict=True,
    )
    lyric_embs.load_state_dict({"weight": state["lyric_embs.weight"]}, strict=True)

    lyric_enc_sd = {k.replace("lyric_encoder.", "", 1): v for k, v in state.items() if k.startswith("lyric_encoder.")}
    lyric_enc.load_state_dict(lyric_enc_sd, strict=True)

    lyric_proj.load_state_dict(
        {"weight": state["lyric_proj.weight"], "bias": state["lyric_proj.bias"]},
        strict=True,
    )

    # IMPORTANT:
    # - These encoder modules run once per request, but their outputs are *load-bearing* for lyric adherence.
    # - float16 on CPU can materially degrade lyric conditioning (and sometimes produces near-identical edits).
    #   If the main torch device is MPS we still default to CPU for these modules to avoid starving MLX,
    #   but we force float32 on CPU for quality.
    enc_device = str(device or "cpu").lower()
    if enc_device not in ("cpu", "mps"):
        enc_device = "cpu"
    enc_dtype = torch.float32 if enc_device == "cpu" else dtype

    speaker = speaker.to(enc_device).eval().to(enc_dtype)
    genre = genre.to(enc_device).eval().to(enc_dtype)
    lyric_embs = lyric_embs.to(enc_device).eval().to(enc_dtype)
    lyric_enc = lyric_enc.to(enc_device).eval().to(enc_dtype)
    lyric_proj = lyric_proj.to(enc_device).eval().to(enc_dtype)

    # Avoid autograd overhead.
    for m in (speaker, genre, lyric_embs, lyric_enc, lyric_proj):
        m.requires_grad_(False)

    return {
        "inner_dim": inner_dim,
        "enc_device": enc_device,
        "speaker": speaker,
        "genre": genre,
        "lyric_embs": lyric_embs,
        "lyric_enc": lyric_enc,
        "lyric_proj": lyric_proj,
    }


def _encode_conditioning_torch(
    *,
    text_hidden_states,
    text_attention_mask,
    speaker_embeds,
    lyric_token_ids,
    lyric_mask,
    enc_modules,
):
    """
    Equivalent to ACEStepTransformer2DModel.encode(), but using the lightweight torch modules
    loaded from safetensors.
    """
    import torch  # pylint: disable=import-error,import-outside-toplevel

    bs = int(text_hidden_states.shape[0])
    enc_device = str(enc_modules.get("enc_device") or "cpu")
    # Keep input dtypes aligned with module weights to avoid CPU float16 pitfalls.
    try:
        enc_dtype = next(enc_modules["speaker"].parameters()).dtype
    except Exception:
        enc_dtype = None
    speaker = enc_modules["speaker"]
    genre = enc_modules["genre"]
    lyric_embs = enc_modules["lyric_embs"]
    lyric_enc = enc_modules["lyric_enc"]
    lyric_proj = enc_modules["lyric_proj"]

    # Speaker: [B, 1, dim]
    spk_in = speaker_embeds.to(enc_device)
    if enc_dtype is not None:
        spk_in = spk_in.to(dtype=enc_dtype)
    spk_h = speaker(spk_in).unsqueeze(1)
    # Match ACE-Step: speaker_mask is float and concatenated with text/lyric masks.
    spk_mask = torch.ones((bs, 1), device=enc_device)

    # Genre/text: [B, T, dim]
    txt_in = text_hidden_states.to(enc_device)
    if enc_dtype is not None:
        txt_in = txt_in.to(dtype=enc_dtype)
    txt_h = genre(txt_in)
    txt_mask = text_attention_mask.to(enc_device)

    # Lyric: [B, L, dim]
    le = lyric_embs(lyric_token_ids.to(enc_device))
    if enc_dtype is not None and le.dtype != enc_dtype:
        le = le.to(dtype=enc_dtype)
    # ConformerEncoder returns (out, mask)
    lyr_out, _mask = lyric_enc(le, lyric_mask.to(enc_device), decoding_chunk_size=1, num_decoding_left_chunks=-1)
    lyr_h = lyric_proj(lyr_out)
    lyr_mask2 = lyric_mask.to(enc_device)

    enc_h = torch.cat([spk_h, txt_h, lyr_h], dim=1)
    enc_mask = torch.cat([spk_mask, txt_mask, lyr_mask2], dim=1)
    return enc_h, enc_mask


def _trim_text_hidden_states(text_hidden_states, attention_mask):
    """
    Avoid padded tokens (MLX cross-attn implementation currently ignores masks).
    For batch size 1, we just slice to the last non-zero mask.
    """
    import torch  # pylint: disable=import-error,import-outside-toplevel

    if text_hidden_states is None or attention_mask is None:
        return text_hidden_states, attention_mask
    if int(text_hidden_states.shape[0]) != 1:
        return text_hidden_states, attention_mask
    m = attention_mask[0].detach().cpu()
    if m.ndim != 1:
        return text_hidden_states, attention_mask
    idx = torch.nonzero(m, as_tuple=False)
    if idx.numel() == 0:
        return text_hidden_states[:, :1, :], attention_mask[:, :1]
    last = int(idx[-1].item()) + 1
    return text_hidden_states[:, :last, :], attention_mask[:, :last]


def _mlx_set_strict_gpu():
    import mlx.core as mx  # pylint: disable=import-error,import-outside-toplevel

    try:
        mx.set_default_device(mx.gpu)
    except Exception:
        pass
    dev = str(mx.default_device())
    if "gpu" not in dev.lower():
        raise SystemExit("mlx default device is not gpu: " + dev)
    return dev


_MLX_WARM_DEVICE: str | None = None
_MLX_WARM_CACHE: dict[tuple, dict] = {}


def _mlx_get_warm_device() -> str:
    global _MLX_WARM_DEVICE
    if isinstance(_MLX_WARM_DEVICE, str) and _MLX_WARM_DEVICE:
        return _MLX_WARM_DEVICE
    _MLX_WARM_DEVICE = _mlx_set_strict_gpu()
    return _MLX_WARM_DEVICE


def _load_mlx_models_and_weights_uncached(
    *,
    checkpoint_path: str,
    st_path: str,
    tcfg,
    device: str,
    dtype,
    encoder_device: str,
) -> dict:
    """
    Heavy init for MLX backend (weights + torch-side encoders).
    The warm server should call _load_mlx_models_and_weights_cached() to reuse these objects.
    """
    import time  # pylint: disable=import-outside-toplevel

    import mlx.core as mx  # pylint: disable=import-error,import-outside-toplevel
    import torch  # pylint: disable=import-error,import-outside-toplevel
    from transformers import (  # pylint: disable=import-error,import-outside-toplevel
        AutoTokenizer,
        UMT5EncoderModel,
    )

    from acestep.music_dcae.music_dcae_pipeline import (  # pylint: disable=import-error,import-outside-toplevel
        MusicDCAE,
    )

    from p1_music_mlx.mlx_weights_loader import (  # pylint: disable=import-error,import-outside-toplevel
        SafeTensorsNumpyReader,
        required_block_suffixes,
    )
    from p1_music_mlx.mlx_ace_step_decode import (  # pylint: disable=import-error,import-outside-toplevel
        DecodeWeights,
        FinalLayerWeights,
        PatchEmbedWeights,
        TimestepEmbedderWeights,
    )
    from p1_music_mlx.mlx_transformer_stack import (  # pylint: disable=import-error,import-outside-toplevel
        TransformerStackWeights,
    )
    from p1_music_mlx.mlx_block import BlockWeights  # pylint: disable=import-error,import-outside-toplevel
    from p1_music_mlx.mlx_lite_la_attention import LiteLAWeights  # pylint: disable=import-error,import-outside-toplevel
    from p1_music_mlx.mlx_sdp_attention import SDPAWeights  # pylint: disable=import-error,import-outside-toplevel

    st_path_p = Path(str(st_path))
    suffixes = required_block_suffixes()

    t_load0 = time.time()
    with SafeTensorsNumpyReader(str(st_path_p)) as st:
        # PatchEmbed
        pe_conv0_w = st.get_tensor("proj_in.early_conv_layers.0.weight")
        pe_conv0_b = st.get_tensor("proj_in.early_conv_layers.0.bias")
        pe_gn_w = st.get_tensor("proj_in.early_conv_layers.1.weight")
        pe_gn_b = st.get_tensor("proj_in.early_conv_layers.1.bias")
        pe_conv2_w = st.get_tensor("proj_in.early_conv_layers.2.weight")
        pe_conv2_b = st.get_tensor("proj_in.early_conv_layers.2.bias")

        # Timestep embedder
        te_l1_w = st.get_tensor("timestep_embedder.linear_1.weight")
        te_l1_b = st.get_tensor("timestep_embedder.linear_1.bias")
        te_l2_w = st.get_tensor("timestep_embedder.linear_2.weight")
        te_l2_b = st.get_tensor("timestep_embedder.linear_2.bias")

        # t_block
        tblock_w = st.get_tensor("t_block.1.weight")
        tblock_b = st.get_tensor("t_block.1.bias")

        # Final layer
        fl_ss = st.get_tensor("final_layer.scale_shift_table")
        fl_w = st.get_tensor("final_layer.linear.weight")
        fl_b = st.get_tensor("final_layer.linear.bias")

        # Transformer blocks
        mlx_blocks = []
        for bi in range(int(tcfg.num_layers)):
            prefix = f"transformer_blocks.{bi}."
            np_state = {suf: st.get_tensor(prefix + suf) for suf in suffixes}

            def mxw(name: str):
                return mx.array(np_state[name])

            mlx_blocks.append(
                BlockWeights(
                    scale_shift_table=mxw("scale_shift_table"),
                    self_attn=LiteLAWeights(
                        to_q_w=mxw("attn.to_q.weight"),
                        to_q_b=mxw("attn.to_q.bias"),
                        to_k_w=mxw("attn.to_k.weight"),
                        to_k_b=mxw("attn.to_k.bias"),
                        to_v_w=mxw("attn.to_v.weight"),
                        to_v_b=mxw("attn.to_v.bias"),
                        to_out_w=mxw("attn.to_out.0.weight"),
                        to_out_b=mxw("attn.to_out.0.bias"),
                    ),
                    cross_attn=SDPAWeights(
                        to_q_w=mxw("cross_attn.to_q.weight"),
                        to_q_b=mxw("cross_attn.to_q.bias"),
                        to_k_w=mxw("cross_attn.to_k.weight"),
                        to_k_b=mxw("cross_attn.to_k.bias"),
                        to_v_w=mxw("cross_attn.to_v.weight"),
                        to_v_b=mxw("cross_attn.to_v.bias"),
                        to_out_w=mxw("cross_attn.to_out.0.weight"),
                        to_out_b=mxw("cross_attn.to_out.0.bias"),
                    ),
                    ff_inv_w=mxw("ff.inverted_conv.conv.weight"),
                    ff_inv_b=mxw("ff.inverted_conv.conv.bias"),
                    ff_depth_w=mxw("ff.depth_conv.conv.weight"),
                    ff_depth_b=mxw("ff.depth_conv.conv.bias"),
                    ff_point_w=mxw("ff.point_conv.conv.weight"),
                )
            )
    ms_load_weights = int((time.time() - t_load0) * 1000)

    decode_weights = DecodeWeights(
        timestep_embedder=TimestepEmbedderWeights(
            linear_1_w=mx.array(te_l1_w),
            linear_1_b=mx.array(te_l1_b),
            linear_2_w=mx.array(te_l2_w),
            linear_2_b=mx.array(te_l2_b),
        ),
        t_block_w=mx.array(tblock_w),
        t_block_b=mx.array(tblock_b),
        patch_embed=PatchEmbedWeights(
            conv0_w=mx.array(pe_conv0_w),
            conv0_b=mx.array(pe_conv0_b),
            gn_w=mx.array(pe_gn_w),
            gn_b=mx.array(pe_gn_b),
            conv2_w=mx.array(pe_conv2_w),
            conv2_b=mx.array(pe_conv2_b),
        ),
        transformer_stack=TransformerStackWeights(blocks=mlx_blocks),
        final_layer=FinalLayerWeights(
            scale_shift_table=mx.array(fl_ss),
            linear_w=mx.array(fl_w),
            linear_b=mx.array(fl_b),
            out_channels=8,
            patch_h=16,
            patch_w=1,
        ),
        rope_theta=float(tcfg.rope_theta),
        attention_head_dim=int(tcfg.attention_head_dim),
    )

    # Torch text encoder (UMT5) and tokenizer
    t_text0 = time.time()
    text_ckpt = str((Path(checkpoint_path) / "umt5-base").resolve())
    if not os.path.exists(text_ckpt):
        text_ckpt = str((st_path_p.parent.parent / "umt5-base").resolve())
    if not os.path.exists(text_ckpt):
        raise FileNotFoundError(f"umt5-base not found under {checkpoint_path}")
    tokenizer = AutoTokenizer.from_pretrained(text_ckpt)
    text_model = UMT5EncoderModel.from_pretrained(text_ckpt)
    text_model = text_model.to(device).eval().to(dtype)
    text_model.requires_grad_(False)
    ms_load_text = int((time.time() - t_text0) * 1000)

    # Torch audio decoder/encoder + vocoder
    audio0 = time.time()
    dcae_root = Path(st_path_p).parent.parent / "music_dcae_f8c8"
    voc_root = Path(st_path_p).parent.parent / "music_vocoder"
    if not dcae_root.exists() or not voc_root.exists():
        dcae_root = Path(checkpoint_path) / "music_dcae_f8c8"
        voc_root = Path(checkpoint_path) / "music_vocoder"
    if not dcae_root.exists() or not voc_root.exists():
        raise FileNotFoundError(f"music_dcae_f8c8/music_vocoder not found under {checkpoint_path}")
    music_dcae = MusicDCAE(
        dcae_checkpoint_path=str(dcae_root), vocoder_checkpoint_path=str(voc_root)
    )
    music_dcae = music_dcae.to(device).eval().to(dtype)
    music_dcae.requires_grad_(False)
    ms_load_audio = int((time.time() - audio0) * 1000)

    # Torch-side lightweight encoder modules (speaker/genre/lyric encoder)
    enc0 = time.time()
    enc_modules = _load_encoder_modules_torch(
        safetensors_path=str(st_path_p),
        device=encoder_device,
        dtype=dtype,
    )
    ms_load_enc = int((time.time() - enc0) * 1000)

    return {
        "decode_weights": decode_weights,
        "tokenizer": tokenizer,
        "text_model": text_model,
        "music_dcae": music_dcae,
        "enc_modules": enc_modules,
        "ms_load_weights": ms_load_weights,
        "ms_load_text": ms_load_text,
        "ms_load_audio": ms_load_audio,
        "ms_load_enc": ms_load_enc,
    }


def _load_mlx_models_and_weights_cached(
    *,
    checkpoint_path: str,
    st_path: str,
    tcfg,
    device: str,
    dtype,
    encoder_device: str,
) -> dict:
    cache_key = (str(checkpoint_path), str(st_path), str(device), str(dtype), str(encoder_device))
    cached = _MLX_WARM_CACHE.get(cache_key)
    if cached is None:
        cached = _load_mlx_models_and_weights_uncached(
            checkpoint_path=str(checkpoint_path),
            st_path=str(st_path),
            tcfg=tcfg,
            device=str(device),
            dtype=dtype,
            encoder_device=str(encoder_device),
        )
        _MLX_WARM_CACHE[cache_key] = cached
        return cached
    # Return a shallow copy that zeroes out load timings for reporting purposes.
    out = dict(cached)
    out["ms_load_weights"] = 0
    out["ms_load_text"] = 0
    out["ms_load_audio"] = 0
    out["ms_load_enc"] = 0
    return out


def _run_mlx_diffusion_repaint_or_create(
    *,
    task: str,
    src_latents_torch,  # torch tensor or None
    seed: int,
    duration_seconds: float,
    repaint_start: float,
    repaint_end: float,
    steps: int,
    guidance_scale: float,
    guidance_scale_text: float | None,
    guidance_scale_lyric: float | None,
    omega_scale: float,
    cfg_type: str,
    guidance_interval: float,
    guidance_interval_decay: float,
    min_guidance_scale: float,
    retake_variance: float,
    encoder_full_mx,
    encoder_null_mx,
    encoder_only_text_mx,
    encoder_full_mask_mx,
    encoder_null_mask_mx,
    encoder_only_text_mask_mx,
    decode_weights,
    rope_theta: float,
    attention_head_dim: int,
    attn_fp32: bool,
    parity_fp32: bool,
    accum_fp32: bool,
    cross_attn_accum_fp32: bool,
    use_fast_sdp: bool,
):
    import numpy as np  # pylint: disable=import-error,import-outside-toplevel
    import mlx.core as mx  # pylint: disable=import-error,import-outside-toplevel

    from p1_music_mlx.mlx_ace_step_decode import (  # pylint: disable=import-error,import-outside-toplevel
        decode_forward,
    )
    from p1_music_mlx.mlx_apg_guidance import (  # pylint: disable=import-error,import-outside-toplevel
        MomentumBufferMLX,
        apg_forward as apg_forward_mlx,
        cfg_forward as cfg_forward_mlx,
        cfg_double_condition_forward as cfg_double_forward_mlx,
    )
    from p1_music_mlx.mlx_scheduler_flow_match_euler_discrete import (  # pylint: disable=import-error,import-outside-toplevel
        FlowMatchEulerDiscreteSchedulerMLX,
    )

    bsz = 1
    if src_latents_torch is not None:
        frame_length = int(src_latents_torch.shape[-1])
    else:
        frame_length = int(float(duration_seconds) * 44100.0 / 512.0 / 8.0)
        frame_length = max(1, frame_length)

    # Scheduler (match ACE-Step defaults: shift=3.0, 1000 steps)
    scheduler = FlowMatchEulerDiscreteSchedulerMLX(num_train_timesteps=1000, shift=3.0)
    scheduler.set_timesteps(num_inference_steps=int(steps))
    timesteps = list(scheduler.timesteps_np.tolist())

    # Guidance interval (match pipeline)
    start_idx = int(int(steps) * ((1.0 - float(guidance_interval)) / 2.0))
    end_idx = int(int(steps) * (float(guidance_interval) / 2.0 + 0.5))

    do_cfg = not (float(guidance_scale) == 0.0 or float(guidance_scale) == 1.0)
    do_double = (
        guidance_scale_text is not None
        and float(guidance_scale_text) > 1.0
        and guidance_scale_lyric is not None
        and float(guidance_scale_lyric) > 1.0
        and encoder_only_text_mx is not None
    )

    # Latents init
    mx.random.seed(int(seed))
    target_latents = mx.random.normal((bsz, 8, 16, frame_length), dtype=mx.float16)

    # Repaint init (subset: non-extend repaint)
    is_repaint = False
    n_min = 0
    repaint_mask = None
    x0 = None
    z0 = None

    if task == "repaint":
        if src_latents_torch is None:
            raise ValueError("repaint requires src_latents")
        # Convert src latents once.
        x0_np = src_latents_torch.detach().cpu().numpy().astype(np.float16, copy=False)
        x0 = mx.array(x0_np)

        # Replicate pipeline logic.
        n_min = int(int(steps) * (1.0 - float(retake_variance)))
        var = float(retake_variance) * math.pi / 2.0
        retake_latents = mx.random.normal((bsz, 8, 16, frame_length), dtype=mx.float16)

        repaint_start_frame = int(float(repaint_start) * 44100.0 / 512.0 / 8.0)
        repaint_end_frame = int(float(repaint_end) * 44100.0 / 512.0 / 8.0)
        repaint_start_frame = max(0, min(repaint_start_frame, frame_length))
        repaint_end_frame = max(repaint_start_frame + 1, min(repaint_end_frame, frame_length))

        is_repaint = (repaint_end_frame - repaint_start_frame) != frame_length
        if not is_repaint:
            target_latents = mx.cos(mx.array(var, dtype=mx.float32)) * target_latents + mx.sin(
                mx.array(var, dtype=mx.float32)
            ) * retake_latents
        else:
            # repaint mask: 1 inside region to repaint
            # Shape: [B, 8, 16, W]
            mask_np = np.zeros((bsz, 8, 16, frame_length), dtype=np.float16)
            mask_np[:, :, :, repaint_start_frame:repaint_end_frame] = 1.0
            repaint_mask = mx.array(mask_np)

            repaint_noise = mx.cos(mx.array(var, dtype=mx.float32)) * target_latents + mx.sin(
                mx.array(var, dtype=mx.float32)
            ) * retake_latents
            zt_edit = x0  # clone not needed; mx arrays are immutable unless re-bound
            z0 = mx.where(repaint_mask == mx.array(1.0, dtype=mx.float16), repaint_noise, target_latents)
            x0 = zt_edit

    momentum = MomentumBufferMLX()

    for i, t in enumerate(timesteps):
        # Repaint: skip early steps, initialize at n_min.
        if is_repaint:
            if i < n_min:
                continue
            if i == n_min:
                t_i = float(t) / 1000.0
                zt_src = (1.0 - t_i) * x0 + (t_i) * z0
                target_latents = zt_src

        latents = target_latents

        # Guidance interval
        in_interval = (start_idx <= i < end_idx)
        if do_cfg and in_interval:
            if float(guidance_interval_decay) > 0.0 and end_idx - start_idx - 1 > 0:
                progress = float(i - start_idx) / float(end_idx - start_idx - 1)
                current_gs = float(guidance_scale) - (float(guidance_scale) - float(min_guidance_scale)) * progress * float(
                    guidance_interval_decay
                )
            else:
                current_gs = float(guidance_scale)

            ts = mx.array(np.array([t], dtype=np.float32))
            noise_cond = decode_forward(
                latents,
                timestep=ts,
                encoder_hidden_states=encoder_full_mx,
                encoder_attention_mask=encoder_full_mask_mx,
                output_length=int(latents.shape[-1]),
                weights=decode_weights,
                attn_fp32=bool(attn_fp32),
                parity_fp32=bool(parity_fp32),
                accum_fp32=bool(accum_fp32),
                cross_attn_accum_fp32=bool(cross_attn_accum_fp32),
                use_fast_sdp=bool(use_fast_sdp),
            )
            noise_uncond = decode_forward(
                latents,
                timestep=ts,
                encoder_hidden_states=encoder_null_mx,
                encoder_attention_mask=encoder_null_mask_mx,
                output_length=int(latents.shape[-1]),
                weights=decode_weights,
                attn_fp32=bool(attn_fp32),
                parity_fp32=bool(parity_fp32),
                accum_fp32=bool(accum_fp32),
                cross_attn_accum_fp32=bool(cross_attn_accum_fp32),
                use_fast_sdp=bool(use_fast_sdp),
            )
            if do_double:
                noise_only_text = decode_forward(
                    latents,
                    timestep=ts,
                    encoder_hidden_states=encoder_only_text_mx,
                    encoder_attention_mask=encoder_only_text_mask_mx,
                    output_length=int(latents.shape[-1]),
                    weights=decode_weights,
                    attn_fp32=bool(attn_fp32),
                    parity_fp32=bool(parity_fp32),
                    accum_fp32=bool(accum_fp32),
                    cross_attn_accum_fp32=bool(cross_attn_accum_fp32),
                    use_fast_sdp=bool(use_fast_sdp),
                )
                noise_pred = cfg_double_forward_mlx(
                    cond_output=noise_cond,
                    uncond_output=noise_uncond,
                    only_text_cond_output=noise_only_text,
                    guidance_scale_text=float(guidance_scale_text),
                    guidance_scale_lyric=float(guidance_scale_lyric),
                )
            elif str(cfg_type).lower() == "cfg":
                noise_pred = cfg_forward_mlx(
                    cond_output=noise_cond, uncond_output=noise_uncond, cfg_strength=current_gs
                )
            else:
                # Default to APG (matches tool defaults)
                noise_pred = apg_forward_mlx(
                    pred_cond=noise_cond,
                    pred_uncond=noise_uncond,
                    guidance_scale=current_gs,
                    momentum_buffer=momentum,
                )
        else:
            ts = mx.array(np.array([t], dtype=np.float32))
            noise_pred = decode_forward(
                latents,
                timestep=ts,
                encoder_hidden_states=encoder_full_mx,
                encoder_attention_mask=encoder_full_mask_mx,
                output_length=int(latents.shape[-1]),
                weights=decode_weights,
                attn_fp32=bool(attn_fp32),
                parity_fp32=bool(parity_fp32),
                accum_fp32=bool(accum_fp32),
                cross_attn_accum_fp32=bool(cross_attn_accum_fp32),
                use_fast_sdp=bool(use_fast_sdp),
            )

        # Fail fast on NaNs; writing NaN WAVs is misleading and hard to debug.
        if bool(mx.any(mx.isnan(noise_pred))):
            raise FloatingPointError(f"non-finite noise_pred at step {i}/{len(timesteps)} (t={t})")

        # Step update
        if is_repaint and i >= n_min:
            t_i = float(t) / 1000.0
            if i + 1 < len(timesteps):
                t_im1 = float(timesteps[i + 1]) / 1000.0
            else:
                t_im1 = 0.0
            prev_sample = target_latents.astype(mx.float32) + (t_im1 - t_i) * noise_pred.astype(mx.float32)
            prev_sample = prev_sample.astype(mx.float16)
            zt_src = (1.0 - t_im1) * x0 + (t_im1) * z0
            target_latents = mx.where(repaint_mask == mx.array(1.0, dtype=mx.float16), prev_sample, zt_src)
        else:
            target_latents = scheduler.step(
                model_output=noise_pred, timestep=np.float32(t), sample=target_latents, omega=np.float32(omega_scale), return_dict=True
            ).prev_sample

        if bool(mx.any(mx.isnan(target_latents))):
            raise FloatingPointError(f"non-finite latents at step {i}/{len(timesteps)} (t={t})")

        mx.eval(target_latents)

    return target_latents


def _run_mlx_flowedit_masked_edit(
    *,
    src_latents_torch,  # torch tensor [1,8,16,W]
    seed: int,
    steps: int,
    guidance_scale: float,
    cfg_type: str,
    edit_n_min: float,
    edit_n_max: float,
    edit_n_avg: int,
    encoder_src_mx,
    encoder_src_null_mx,
    encoder_src_mask_mx,
    encoder_src_null_mask_mx,
    encoder_tar_mx,
    encoder_tar_null_mx,
    encoder_tar_mask_mx,
    encoder_tar_null_mask_mx,
    decode_weights,
    attn_fp32: bool,
    parity_fp32: bool,
    accum_fp32: bool,
    cross_attn_accum_fp32: bool,
    use_fast_sdp: bool,
    auto_parity_fallback: bool,
    guidance_collapse_eps: float,
    debug_guidance_stats: bool = False,
):
    """
    MLX port of `AceStepPipeline.flowedit_diffusion_process()` for masked edit.
    This is the "preserve the song, change the lyrics" path used by ACE-Step's edit mode.
    """
    import numpy as np  # pylint: disable=import-error,import-outside-toplevel
    import mlx.core as mx  # pylint: disable=import-error,import-outside-toplevel

    from p1_music_mlx.mlx_ace_step_decode import decode_forward  # pylint: disable=import-error,import-outside-toplevel
    from p1_music_mlx.mlx_apg_guidance import (  # pylint: disable=import-error,import-outside-toplevel
        MomentumBufferMLX,
        apg_forward as apg_forward_mlx,
        cfg_forward as cfg_forward_mlx,
    )
    from p1_music_mlx.mlx_scheduler_flow_match_euler_discrete import (  # pylint: disable=import-error,import-outside-toplevel
        FlowMatchEulerDiscreteSchedulerMLX,
    )

    if src_latents_torch is None:
        raise ValueError("edit requires src_latents")
    x_src = mx.array(src_latents_torch.detach().cpu().numpy().astype(np.float16, copy=False))

    bsz = int(x_src.shape[0])
    if bsz != 1:
        raise ValueError("flowedit currently assumes batch_size=1")

    # Scheduler (match ACE-Step defaults: shift=3.0, 1000 steps)
    scheduler = FlowMatchEulerDiscreteSchedulerMLX(num_train_timesteps=1000, shift=3.0)
    scheduler.set_timesteps(num_inference_steps=int(steps))
    timesteps = list(scheduler.timesteps_np.tolist())

    do_cfg = not (float(guidance_scale) == 0.0 or float(guidance_scale) == 1.0)
    n_min = int(int(steps) * float(edit_n_min))
    # Match ACE-Step's reference implementation:
    # n_max is computed as `int(infer_steps * edit_n_max)` and may equal `infer_steps`,
    # which means the "final sampling" phase never runs and we return zt_edit directly.
    n_max = int(int(steps) * float(edit_n_max))
    n_max = max(0, min(int(steps), n_max))
    if n_max < n_min:
        n_max = n_min

    # State
    mx.random.seed(int(seed))
    zt_edit = x_src  # clone not needed; we'll rebind
    xt_tar = None
    # Match ACE-Step flowedit behavior:
    # - During the "edit ODE" phase (i < n_max), APG momentum is applied to the *source* branch only.
    # - During the final sampling phase (i >= n_max), APG momentum is applied to the *target* branch.
    momentum_src = MomentumBufferMLX()
    momentum_tar_last = MomentumBufferMLX()
    runtime_precision = {
        "parity_fp32": bool(parity_fp32),
        "accum_fp32": bool(accum_fp32),
        "cross_attn_accum_fp32": bool(cross_attn_accum_fp32),
        "use_fast_sdp": bool(use_fast_sdp),
    }
    debug_stats = {
        "enabled": bool(debug_guidance_stats),
        "source_first": None,
        "target_first": None,
        "auto_fallback": None,
    }

    def _mean_abs(a: mx.array) -> float:
        return float(np.array(mx.mean(mx.abs(a.astype(mx.float32)))))

    def _predict_cfg(
        latents: mx.array,
        *,
        encoder_cond: mx.array,
        encoder_uncond: mx.array,
        encoder_cond_mask: mx.array,
        encoder_uncond_mask: mx.array,
        momentum: MomentumBufferMLX | None,
        label: str,
    ):
        t_val = np.float32(t)
        if not do_cfg:
            # decode_forward expects timestep batch to match latents batch, otherwise
            # the timestep embedding will be computed for B=1 and then mis-reshaped.
            b = int(latents.shape[0])
            ts = mx.array(np.full((b,), t_val, dtype=np.float32))
            return decode_forward(
                latents,
                timestep=ts,
                encoder_hidden_states=encoder_cond,
                encoder_attention_mask=encoder_cond_mask,
                output_length=int(latents.shape[-1]),
                weights=decode_weights,
                attn_fp32=bool(attn_fp32),
                parity_fp32=bool(runtime_precision["parity_fp32"]),
                accum_fp32=bool(runtime_precision["accum_fp32"]),
                cross_attn_accum_fp32=bool(runtime_precision["cross_attn_accum_fp32"]),
                use_fast_sdp=bool(runtime_precision["use_fast_sdp"]),
            )

        # Batch cond+uncond in one decode_forward call (closer to torch impl).
        enc2 = mx.concatenate([encoder_cond, encoder_uncond], axis=0)
        mask2 = mx.concatenate([encoder_cond_mask, encoder_uncond_mask], axis=0)
        lat2 = mx.concatenate([latents, latents], axis=0)
        ts2 = mx.array(np.full((int(lat2.shape[0]),), t_val, dtype=np.float32))
        pred2 = decode_forward(
            lat2,
            timestep=ts2,
            encoder_hidden_states=enc2,
            encoder_attention_mask=mask2,
            output_length=int(lat2.shape[-1]),
            weights=decode_weights,
            attn_fp32=bool(attn_fp32),
            parity_fp32=bool(runtime_precision["parity_fp32"]),
            accum_fp32=bool(runtime_precision["accum_fp32"]),
            cross_attn_accum_fp32=bool(runtime_precision["cross_attn_accum_fp32"]),
            use_fast_sdp=bool(runtime_precision["use_fast_sdp"]),
        )
        pred_cond, pred_uncond = mx.split(pred2, 2, axis=0)
        delta_mean_abs = _mean_abs(pred_cond - pred_uncond)
        if (
            bool(auto_parity_fallback)
            and (not bool(runtime_precision["parity_fp32"]))
            and delta_mean_abs <= float(guidance_collapse_eps)
        ):
            # Fast path collapsed cond/uncond (guidance has no effect). Switch this run
            # to parity decode so we return an actual edit instead of unchanged audio.
            runtime_precision["parity_fp32"] = True
            runtime_precision["accum_fp32"] = False
            runtime_precision["cross_attn_accum_fp32"] = False
            runtime_precision["use_fast_sdp"] = False
            pred2 = decode_forward(
                lat2,
                timestep=ts2,
                encoder_hidden_states=enc2,
                encoder_attention_mask=mask2,
                output_length=int(lat2.shape[-1]),
                weights=decode_weights,
                attn_fp32=True,
                parity_fp32=True,
                accum_fp32=False,
                cross_attn_accum_fp32=False,
                use_fast_sdp=False,
            )
            pred_cond, pred_uncond = mx.split(pred2, 2, axis=0)
            delta_mean_abs = _mean_abs(pred_cond - pred_uncond)
            debug_stats["auto_fallback"] = {
                "triggered": True,
                "label": label,
                "delta_after_fallback": float(delta_mean_abs),
                "guidance_collapse_eps": float(guidance_collapse_eps),
                "runtime_precision": {
                    "parity_fp32": bool(runtime_precision["parity_fp32"]),
                    "accum_fp32": bool(runtime_precision["accum_fp32"]),
                    "cross_attn_accum_fp32": bool(runtime_precision["cross_attn_accum_fp32"]),
                    "use_fast_sdp": bool(runtime_precision["use_fast_sdp"]),
                },
            }
        key = "source_first" if label == "source" else "target_first"
        if bool(debug_guidance_stats) and debug_stats[key] is None:
            debug_stats[key] = {
                "pred_cond_minus_uncond_mean_abs": float(delta_mean_abs),
                "pred_cond_mean_abs": _mean_abs(pred_cond),
                "pred_uncond_mean_abs": _mean_abs(pred_uncond),
            }
        if str(cfg_type).lower() == "cfg":
            return cfg_forward_mlx(cond_output=pred_cond, uncond_output=pred_uncond, cfg_strength=float(guidance_scale))
        # Default to APG (matches ACE-Step flowedit default)
        return apg_forward_mlx(
            pred_cond=pred_cond,
            pred_uncond=pred_uncond,
            guidance_scale=float(guidance_scale),
            momentum_buffer=momentum,
        )

    for i, t in enumerate(timesteps):
        if i < n_min:
            continue

        t_i = float(t) / 1000.0
        if i + 1 < len(timesteps):
            t_im1 = float(timesteps[i + 1]) / 1000.0
        else:
            t_im1 = 0.0

        if i < n_max:
            # Average V deltas across n_avg fwd-noise samples (n_avg default 1).
            V_delta_avg = mx.zeros_like(x_src).astype(mx.float32)
            for _k in range(max(1, int(edit_n_avg))):
                fwd_noise = mx.random.normal(x_src.shape, dtype=mx.float16)
                zt_src = (1.0 - mx.array(t_i, dtype=mx.float32)) * x_src.astype(mx.float32) + mx.array(
                    t_i, dtype=mx.float32
                ) * fwd_noise.astype(mx.float32)
                zt_src = zt_src.astype(mx.float16)

                zt_tar = zt_edit + zt_src - x_src

                Vt_src = _predict_cfg(
                    zt_src,
                    encoder_cond=encoder_src_mx,
                    encoder_uncond=encoder_src_null_mx,
                    encoder_cond_mask=encoder_src_mask_mx,
                    encoder_uncond_mask=encoder_src_null_mask_mx,
                    momentum=momentum_src,
                    label="source",
                )
                # Important: no target momentum in phase 1 (closer to torch flowedit.calc_v()).
                Vt_tar = _predict_cfg(
                    zt_tar,
                    encoder_cond=encoder_tar_mx,
                    encoder_uncond=encoder_tar_null_mx,
                    encoder_cond_mask=encoder_tar_mask_mx,
                    encoder_uncond_mask=encoder_tar_null_mask_mx,
                    momentum=None,
                    label="target",
                )
                V_delta_avg = V_delta_avg + (Vt_tar.astype(mx.float32) - Vt_src.astype(mx.float32)) / float(
                    max(1, int(edit_n_avg))
                )

            # Propagate ODE: zt_edit += (t_im1 - t_i) * V_delta_avg
            zt_edit = zt_edit.astype(mx.float32) + mx.array((t_im1 - t_i), dtype=mx.float32) * V_delta_avg
            zt_edit = zt_edit.astype(mx.float16)
        else:
            if i == n_max:
                fwd_noise = mx.random.normal(x_src.shape, dtype=mx.float16)
                scheduler._init_step_index(np.float32(t))
                sigma = float(scheduler.sigmas_np[int(scheduler.step_index or 0)])
                xt_src = mx.array(sigma, dtype=mx.float32) * fwd_noise.astype(mx.float32) + mx.array(
                    (1.0 - sigma), dtype=mx.float32
                ) * x_src.astype(mx.float32)
                xt_src = xt_src.astype(mx.float16)
                xt_tar = zt_edit + xt_src - x_src

            assert xt_tar is not None
            Vt_tar = _predict_cfg(
                xt_tar,
                encoder_cond=encoder_tar_mx,
                encoder_uncond=encoder_tar_null_mx,
                encoder_cond_mask=encoder_tar_mask_mx,
                encoder_uncond_mask=encoder_tar_null_mask_mx,
                momentum=momentum_tar_last,
                label="target",
            )
            xt_tar = xt_tar.astype(mx.float32) + mx.array((t_im1 - t_i), dtype=mx.float32) * Vt_tar.astype(mx.float32)
            xt_tar = xt_tar.astype(mx.float16)

        mx.eval(zt_edit)
        if xt_tar is not None:
            mx.eval(xt_tar)

    out = zt_edit if xt_tar is None else xt_tar
    if bool(debug_guidance_stats):
        return out, debug_stats
    return out


def run_payload(payload: dict) -> dict:
    config = payload.get("config") or {}
    action = str(payload.get("action", "create")).strip().lower()
    prompt = str(payload.get("prompt", "") or "").strip()
    lyrics = str(payload.get("lyrics", "") or "")
    duration_seconds = _number(payload.get("duration_seconds"), 30.0)
    seed = _integer(payload.get("seed"), 1337)
    assets = payload.get("assets") or {}

    runtime_path = payload.get("runtime_path")
    checkpoint_path = payload.get("checkpoint_path")
    if not runtime_path:
        raise ValueError("runtime_path is required")
    if not checkpoint_path:
        raise ValueError("checkpoint_path is required")

    runtime_path = str(Path(runtime_path).expanduser().resolve())
    checkpoint_path = str(Path(checkpoint_path).expanduser().resolve())
    if not os.path.exists(runtime_path):
        raise FileNotFoundError(f"runtime_path not found: {runtime_path}")
    if not os.path.exists(checkpoint_path):
        raise FileNotFoundError(f"checkpoint_path not found: {checkpoint_path}")

    # Ensure we can import the ACE-Step runtime package.
    sys.path.insert(0, runtime_path)

    # Ensure we can import the MLX port modules (this script sits next to p1_music_mlx/).
    script_dir = str(Path(__file__).resolve().parent)
    if script_dir not in sys.path:
        sys.path.insert(0, script_dir)
    mlx_pkg_dir = str(Path(script_dir) / "p1_music_mlx")
    if mlx_pkg_dir not in sys.path:
        # The MLX port modules use flat imports like `from mlx_block import ...`.
        # Add the package directory itself to sys.path so those resolve.
        sys.path.insert(0, mlx_pkg_dir)

    # MLX strict GPU device
    mlx_dev = _mlx_get_warm_device()
    import mlx.core as mx  # pylint: disable=import-error,import-outside-toplevel

    # Imports (torch side)
    import numpy as np  # pylint: disable=import-error,import-outside-toplevel
    import torch  # pylint: disable=import-error,import-outside-toplevel
    from safetensors import safe_open  # pylint: disable=import-error,import-outside-toplevel

    # Torch runs alongside MLX (Metal). In practice, keeping large torch models on MPS can starve
    # MLX and make diffusion dramatically slower due to memory pressure. Default to CPU for all
    # torch-side modules unless explicitly overridden.
    torch_device = str(config.get("torch_device") or os.environ.get("AGLIT_MLX_TORCH_DEVICE") or "cpu").lower()
    if torch_device == "mps" and not (hasattr(torch.backends, "mps") and torch.backends.mps.is_available()):
        torch_device = "cpu"
    device = torch_device
    dtype = torch.float16 if device == "mps" else torch.float32

    # Encoder device is independent from torch_device:
    # - Keeping these modules on CPU avoids starving MLX for memory bandwidth.
    # - float16 on CPU can materially degrade conditioning; the loader forces float32 on CPU.
    encoder_device = str(
        config.get("encoder_device") or os.environ.get("AGLIT_MLX_ENCODER_DEVICE") or "cpu"
    ).lower()
    if encoder_device == "mps" and not (hasattr(torch.backends, "mps") and torch.backends.mps.is_available()):
        encoder_device = "cpu"

    # Locate transformer safetensors (for MLX weights + torch-side encoder modules).
    #
    # Supported layouts:
    # - Flat: <checkpoint_path>/ace_step_transformer/diffusion_pytorch_model.safetensors
    # - Flat: <checkpoint_path>/diffusion_pytorch_model.safetensors
    # - HF cache:
    #   <checkpoint_path>/models--ACE-Step--ACE-Step-v1-3.5B/snapshots/<sha>/ace_step_transformer/diffusion_pytorch_model.safetensors
    st_path = Path(checkpoint_path) / "ace_step_transformer" / "diffusion_pytorch_model.safetensors"
    if not st_path.exists():
        st_path2 = Path(checkpoint_path) / "diffusion_pytorch_model.safetensors"
        if st_path2.exists():
            st_path = st_path2
        else:
            hf_candidates = sorted(
                Path(checkpoint_path).glob(
                    "models--ACE-Step--ACE-Step-v1-3.5B/snapshots/*/ace_step_transformer/diffusion_pytorch_model.safetensors"
                )
            )
            if hf_candidates:
                st_path = hf_candidates[-1]
            else:
                any_candidates = sorted(
                    Path(checkpoint_path).glob("**/ace_step_transformer/diffusion_pytorch_model.safetensors")
                )
                if any_candidates:
                    st_path = any_candidates[-1]
                else:
                    raise FileNotFoundError(
                        f"diffusion_pytorch_model.safetensors not found under {checkpoint_path}"
                    )

    # Parse config.json for transformer dims/layers (MLX loader uses it).
    cfg_path = st_path.parent / "config.json"
    if not cfg_path.exists():
        raise FileNotFoundError(f"config.json not found next to {st_path}")

    # Parse transformer config (dim, heads, head_dim, rope_theta, num_layers)
    from p1_music_mlx.mlx_weights_loader import parse_cfg  # pylint: disable=import-error,import-outside-toplevel

    tcfg = parse_cfg(json.loads(cfg_path.read_text(encoding="utf-8")))

    loaded = _load_mlx_models_and_weights_cached(
        checkpoint_path=checkpoint_path,
        st_path=str(st_path),
        tcfg=tcfg,
        device=device,
        dtype=dtype,
        encoder_device=encoder_device,
    )
    decode_weights = loaded["decode_weights"]
    tokenizer = loaded["tokenizer"]
    text_model = loaded["text_model"]
    music_dcae = loaded["music_dcae"]
    enc_modules = loaded["enc_modules"]
    ms_load_weights = int(loaded.get("ms_load_weights") or 0)
    ms_load_text = int(loaded.get("ms_load_text") or 0)
    ms_load_audio = int(loaded.get("ms_load_audio") or 0)
    ms_load_enc = int(loaded.get("ms_load_enc") or 0)

    # Build task + output pathing
    explicit_output_path = _resolve_output_path(payload.get("output_path") or "audio_output.wav")
    pipeline_save_path = explicit_output_path
    task = "text2music"
    repaint_clip_meta = None
    repaint_splice_meta = None

    # Default knobs (mirror p1_music_ace_runner.py)
    infer_steps = _integer(config.get("steps"), 40)
    guidance_scale = _number(config.get("guidance_scale"), 12.0)
    scheduler_type = str(config.get("scheduler_type", "euler")).lower()
    cfg_type = str(config.get("cfg_type", "apg")).lower()
    omega_scale = _number(config.get("omega_scale"), 10.0)

    # Double-condition guidance parity:
    # Torch runner defaults guidance_scale_text/lyric to guidance_scale when lyrics are present
    # so lyric conditioning isn't silently ignored.
    guidance_scale_text = config.get("guidance_scale_text", None)
    guidance_scale_lyric = config.get("guidance_scale_lyric", None)
    try:
        guidance_scale_text = (
            _number(guidance_scale_text, None) if guidance_scale_text is not None else None
        )
    except Exception:
        guidance_scale_text = None
    try:
        guidance_scale_lyric = (
            _number(guidance_scale_lyric, None) if guidance_scale_lyric is not None else None
        )
    except Exception:
        guidance_scale_lyric = None
    if (guidance_scale_text is None and guidance_scale_lyric is None) and lyrics:
        guidance_scale_text = float(guidance_scale)
        guidance_scale_lyric = float(guidance_scale)
    elif guidance_scale_text is None and guidance_scale_lyric is not None:
        guidance_scale_text = float(guidance_scale_lyric)
    elif guidance_scale_lyric is None and guidance_scale_text is not None:
        guidance_scale_lyric = float(guidance_scale_text)

    guidance_interval = _number(config.get("guidance_interval"), 0.5)
    guidance_interval_decay = _number(config.get("guidance_interval_decay"), 0.0)
    min_guidance_scale = _number(config.get("min_guidance_scale"), 3.0)
    retake_variance = _number(config.get("retake_variance"), 0.9)
    attn_fp32 = _bool(config.get("attn_fp32"), False)
    # Stability switch: when true, run most decode math in fp32 (closer to torch behavior).
    # This is slower but prevents NaNs/static outputs.
    parity_fp32 = _bool(config.get("parity_fp32"), False)
    # Quality/stability: keep large projection/FFN accumulations in fp32 even when using
    # fast attention kernels. This preserves much more of torch behavior without the
    # massive slowdown of full parity mode (explicit attention softmax).
    accum_fp32 = _bool(config.get("accum_fp32"), True)
    # Keep cross-attn projections in fp32 to prevent cond/uncond collapse in fast mode.
    # This is much cheaper than full accum_fp32/parity_fp32.
    cross_attn_accum_fp32 = _bool(config.get("cross_attn_accum_fp32"), action == "edit")
    # Fused MLX SDPA is fastest and currently the most stable path in non-parity mode.
    use_fast_sdp = _bool(config.get("use_fast_sdp"), True)
    auto_parity_fallback = _bool(config.get("auto_parity_fallback"), action == "edit")
    guidance_collapse_eps = _number(config.get("guidance_collapse_eps"), 1.0e-6)
    normalize_output = _bool(config.get("normalize_output"), True)
    debug_guidance_stats = _bool(config.get("debug_guidance_stats"), False)

    # Determine whether we are doing repaint.
    src_audio_path = None
    repaint_start = 0.0
    repaint_end = 0.0
    mask_mode = "repaint"
    has_mask = False
    if action == "edit":
        src_audio_path = assets.get("source_audio_path")
        if not src_audio_path:
            raise ValueError("edit requires assets.source_audio_path")
        src_audio_path = str(Path(src_audio_path).expanduser().resolve())
        if not os.path.exists(src_audio_path):
            raise FileNotFoundError(f"source audio not found: {src_audio_path}")
        mask = assets.get("mask") or {}
        repaint_start_raw = mask.get("start_sec")
        repaint_end_raw = mask.get("end_sec")
        has_mask = repaint_start_raw is not None and repaint_end_raw is not None
        if not has_mask:
            raise ValueError("MLX edit currently requires assets.mask.start_sec and assets.mask.end_sec")

        repaint_start = _number(repaint_start_raw, 0.0)
        repaint_end = _number(repaint_end_raw, max(0.1, duration_seconds))
        # Match torch runner: default to FlowEdit (mask_mode=edit) for lyric replacement.
        mask_mode = str(config.get("mask_mode", "edit") or "edit").strip().lower()
        if mask_mode not in ("edit", "repaint"):
            mask_mode = "edit"
        task = "repaint" if mask_mode == "repaint" else "edit"

    # Build source clip for repaint (same logic as torch runner): clip around mask for speed and splice later.
    clip_src_path = None
    clip_duration = float(duration_seconds)
    if action == "edit" and has_mask:
        context = _number(config.get("repaint_clip_context_sec"), None)
        if context is None:
            context = _number(config.get("repaint_clip_margin_sec"), 1.0)
        context = max(0.0, float(context))

        # Bound repaint_end to the requested duration
        repaint_start_f = max(0.0, min(float(repaint_start), float(duration_seconds)))
        repaint_end_f = max(repaint_start_f + 0.01, min(float(repaint_end), float(duration_seconds)))

        clip_start = max(0.0, repaint_start_f - context)
        clip_end = min(float(duration_seconds), repaint_end_f + context)
        clip_duration = max(0.1, clip_end - clip_start)

        new_repaint_start = max(0.0, repaint_start_f - clip_start)
        new_repaint_end = max(new_repaint_start + 0.01, repaint_end_f - clip_start)
        if new_repaint_end > clip_duration:
            new_repaint_end = clip_duration

        clip_out = str(Path(explicit_output_path).with_suffix("")) + "_src_clip.wav"
        clip_src_path = _clip_audio_for_repaint(
            src_audio_path=src_audio_path,
            clip_start_sec=clip_start,
            clip_duration_sec=clip_duration,
            out_path=clip_out,
        )

        # For the MLX diffusion backend we run on the clip, then splice back.
        pipeline_save_path = str(Path(explicit_output_path).with_suffix("")) + (
            "_repaint_clip.wav" if task == "repaint" else "_edit_clip.wav"
        )
        repaint_clip_meta = {
            "clip_start_sec": float(clip_start),
            "clip_duration_sec": float(clip_duration),
            "repaint_start_sec_in_clip": float(new_repaint_start),
            "repaint_end_sec_in_clip": float(new_repaint_end),
            "pipeline_save_path": str(pipeline_save_path),
            "context_sec": float(context),
            "mask_mode": str(mask_mode),
        }
        repaint_start = float(new_repaint_start)
        repaint_end = float(new_repaint_end)

    # 1) Text embeddings (UMT5) for target prompt
    t0 = time.time()
    inputs = tokenizer([prompt], return_tensors="pt", padding=True, truncation=True, max_length=256)
    inputs = {k: v.to(device) for k, v in inputs.items()}
    with torch.no_grad():
        out = text_model(**inputs)
        text_hidden = out.last_hidden_state
    text_mask = inputs["attention_mask"]
    text_hidden, text_mask = _trim_text_hidden_states(text_hidden, text_mask)
    # Move to CPU once; encoder modules run on CPU.
    text_hidden_cpu = text_hidden.detach().to("cpu")
    text_mask_cpu = text_mask.detach().to("cpu").long()
    ms_text = int((time.time() - t0) * 1000)

    # For FlowEdit we also need source text embeddings (often empty strings).
    source_prompt = str(config.get("source_prompt", "") or "")
    source_lyrics = str(config.get("source_lyrics", "") or "")
    if task == "edit":
        t0b = time.time()
        src_inputs = tokenizer([source_prompt], return_tensors="pt", padding=True, truncation=True, max_length=256)
        src_inputs = {k: v.to(device) for k, v in src_inputs.items()}
        with torch.no_grad():
            src_out = text_model(**src_inputs)
            src_text_hidden = src_out.last_hidden_state
        src_text_mask = src_inputs["attention_mask"]
        src_text_hidden, src_text_mask = _trim_text_hidden_states(src_text_hidden, src_text_mask)
        src_text_hidden_cpu = src_text_hidden.detach().to("cpu")
        src_text_mask_cpu = src_text_mask.detach().to("cpu").long()
        ms_text_src = int((time.time() - t0b) * 1000)
    else:
        src_text_hidden_cpu = None
        src_text_mask_cpu = None
        ms_text_src = 0

    # 2) Lyrics tokens (target)
    lyric_token_idx = torch.tensor([0], dtype=torch.long).view(1, 1)
    lyric_mask = torch.tensor([0], dtype=torch.long).view(1, 1)
    if lyrics:
        ids = _tokenize_lyrics_runtime_compatible(lyrics)
        lyric_token_idx = torch.tensor(ids, dtype=torch.long).view(1, -1)
        lyric_mask = torch.ones((1, int(lyric_token_idx.shape[1])), dtype=torch.long)

    # Speaker embeds (released checkpoint: zeros)
    speaker_embeds = torch.zeros((1, 512), dtype=dtype)

    # 3) Conditioning encodings (torch lightweight encoder modules)
    t1 = time.time()
    enc_full_t, enc_full_mask_t = _encode_conditioning_torch(
        text_hidden_states=text_hidden_cpu,
        text_attention_mask=text_mask_cpu,
        speaker_embeds=speaker_embeds,
        lyric_token_ids=lyric_token_idx,
        lyric_mask=lyric_mask,
        enc_modules=enc_modules,
    )
    # Null: zero speaker + zero text + zero lyric tokens.
    # IMPORTANT: match ACE-Step flowedit CFG behavior: lyric_mask is zeroed for uncond.
    lyric_mask_zero = torch.zeros_like(lyric_mask)
    enc_null_t, enc_null_mask_t = _encode_conditioning_torch(
        text_hidden_states=torch.zeros_like(text_hidden_cpu),
        text_attention_mask=text_mask_cpu,
        speaker_embeds=torch.zeros_like(speaker_embeds),
        lyric_token_ids=torch.zeros_like(lyric_token_idx),
        lyric_mask=lyric_mask_zero,
        enc_modules=enc_modules,
    )
    # Only-text: zero lyric tokens, keep text
    enc_only_text_t, enc_only_text_mask_t = _encode_conditioning_torch(
        text_hidden_states=text_hidden_cpu,
        text_attention_mask=text_mask_cpu,
        speaker_embeds=torch.zeros_like(speaker_embeds),
        lyric_token_ids=torch.zeros_like(lyric_token_idx),
        lyric_mask=lyric_mask_zero,
        enc_modules=enc_modules,
    )
    ms_encode = int((time.time() - t1) * 1000)

    # Source encodings for FlowEdit
    if task == "edit":
        src_lyric_token_idx = torch.tensor([0], dtype=torch.long).view(1, 1)
        src_lyric_mask = torch.tensor([0], dtype=torch.long).view(1, 1)
        if source_lyrics:
            ids = _tokenize_lyrics_runtime_compatible(source_lyrics)
            src_lyric_token_idx = torch.tensor(ids, dtype=torch.long).view(1, -1)
            src_lyric_mask = torch.ones((1, int(src_lyric_token_idx.shape[1])), dtype=torch.long)
        t1b = time.time()
        enc_src_t, enc_src_mask_t = _encode_conditioning_torch(
            text_hidden_states=src_text_hidden_cpu,
            text_attention_mask=src_text_mask_cpu,
            speaker_embeds=speaker_embeds,
            lyric_token_ids=src_lyric_token_idx,
            lyric_mask=src_lyric_mask,
            enc_modules=enc_modules,
        )
        enc_src_null_t, enc_src_null_mask_t = _encode_conditioning_torch(
            text_hidden_states=torch.zeros_like(src_text_hidden_cpu),
            text_attention_mask=src_text_mask_cpu,
            speaker_embeds=torch.zeros_like(speaker_embeds),
            lyric_token_ids=torch.zeros_like(src_lyric_token_idx),
            lyric_mask=torch.zeros_like(src_lyric_mask),
            enc_modules=enc_modules,
        )
        ms_encode_src = int((time.time() - t1b) * 1000)
        enc_src_mx = mx.array(enc_src_t.detach().cpu().numpy().astype(np.float16, copy=False))
        enc_src_mask_mx = mx.array(enc_src_mask_t.detach().cpu().numpy().astype(np.float32, copy=False))
        enc_src_null_mx = mx.array(enc_src_null_t.detach().cpu().numpy().astype(np.float16, copy=False))
        enc_src_null_mask_mx = mx.array(enc_src_null_mask_t.detach().cpu().numpy().astype(np.float32, copy=False))
    else:
        ms_encode_src = 0
        enc_src_mx = None
        enc_src_null_mx = None
        enc_src_mask_mx = None
        enc_src_null_mask_mx = None

    # Convert to MLX arrays once.
    enc_full_mx = mx.array(enc_full_t.detach().cpu().numpy().astype(np.float16, copy=False))
    enc_full_mask_mx = mx.array(enc_full_mask_t.detach().cpu().numpy().astype(np.float32, copy=False))
    enc_null_mx = mx.array(enc_null_t.detach().cpu().numpy().astype(np.float16, copy=False))
    enc_null_mask_mx = mx.array(enc_null_mask_t.detach().cpu().numpy().astype(np.float32, copy=False))
    enc_only_text_mx = mx.array(enc_only_text_t.detach().cpu().numpy().astype(np.float16, copy=False))
    enc_only_text_mask_mx = mx.array(enc_only_text_mask_t.detach().cpu().numpy().astype(np.float32, copy=False))

    conditioning_debug = None
    if bool(debug_guidance_stats):
        def _mx_mean_abs(a):
            return float(np.array(mx.mean(mx.abs(a.astype(mx.float32)))))

        def _masked_mean_abs(a, b, mask):
            m = (mask.astype(mx.float32) > mx.array(0.5, dtype=mx.float32)).astype(mx.float32)[:, :, None]
            d = mx.abs((a.astype(mx.float32) - b.astype(mx.float32)) * m)
            denom = mx.maximum(mx.sum(m), mx.array(1.0, dtype=mx.float32))
            return float(np.array(mx.sum(d) / denom / mx.array(float(a.shape[-1]), dtype=mx.float32)))

        conditioning_debug = {
            "target_cond_minus_uncond_mean_abs": _mx_mean_abs(enc_full_mx - enc_null_mx),
            "target_cond_minus_only_text_mean_abs": _mx_mean_abs(enc_full_mx - enc_only_text_mx),
            "target_masks_sum": {
                "cond": float(np.array(mx.sum(enc_full_mask_mx))),
                "uncond": float(np.array(mx.sum(enc_null_mask_mx))),
                "only_text": float(np.array(mx.sum(enc_only_text_mask_mx))),
            },
            "target_common_masked_cond_minus_uncond_mean_abs": _masked_mean_abs(
                enc_full_mx, enc_null_mx, mx.minimum(enc_full_mask_mx, enc_null_mask_mx)
            ),
        }
        if task == "edit" and enc_src_mx is not None and enc_src_null_mx is not None:
            conditioning_debug["source_cond_minus_uncond_mean_abs"] = _mx_mean_abs(enc_src_mx - enc_src_null_mx)
            conditioning_debug["source_masks_sum"] = {
                "cond": float(np.array(mx.sum(enc_src_mask_mx))),
                "uncond": float(np.array(mx.sum(enc_src_null_mask_mx))),
            }
            conditioning_debug["source_common_masked_cond_minus_uncond_mean_abs"] = _masked_mean_abs(
                enc_src_mx, enc_src_null_mx, mx.minimum(enc_src_mask_mx, enc_src_null_mask_mx)
            )

    # 4) Source latents (repaint/edit only)
    src_latents = None
    if task in ("repaint", "edit"):
        t2 = time.time()
        if not clip_src_path:
            raise ValueError("internal: clip_src_path missing for repaint")
        wav, sr = _load_audio_soundfile(clip_src_path)
        wav = wav.unsqueeze(0).to(device=device, dtype=dtype)  # [1, 2, T]
        with torch.no_grad():
            src_latents, _lat_lens = music_dcae.encode(wav, sr=int(sr))
        ms_src_lat = int((time.time() - t2) * 1000)
    else:
        ms_src_lat = 0

    # 5) Diffusion (MLX)
    t3 = time.time()
    flowedit_guidance_debug = None
    if task == "edit":
        flowedit_result = _run_mlx_flowedit_masked_edit(
            src_latents_torch=src_latents,
            seed=int(seed),
            steps=int(infer_steps),
            guidance_scale=float(guidance_scale),
            cfg_type=str(cfg_type),
            edit_n_min=float(_number(config.get("edit_n_min"), 0.7)),
            edit_n_max=float(_number(config.get("edit_n_max"), 1.0)),
            edit_n_avg=int(_integer(config.get("edit_n_avg"), 1)),
            encoder_src_mx=enc_src_mx,
            encoder_src_null_mx=enc_src_null_mx,
            encoder_src_mask_mx=enc_src_mask_mx,
            encoder_src_null_mask_mx=enc_src_null_mask_mx,
            encoder_tar_mx=enc_full_mx,
            encoder_tar_null_mx=enc_null_mx,
            encoder_tar_mask_mx=enc_full_mask_mx,
            encoder_tar_null_mask_mx=enc_null_mask_mx,
            decode_weights=decode_weights,
            attn_fp32=bool(attn_fp32),
            parity_fp32=bool(parity_fp32),
            accum_fp32=bool(accum_fp32),
            cross_attn_accum_fp32=bool(cross_attn_accum_fp32),
            use_fast_sdp=bool(use_fast_sdp),
            auto_parity_fallback=bool(auto_parity_fallback),
            guidance_collapse_eps=float(guidance_collapse_eps),
            debug_guidance_stats=bool(debug_guidance_stats),
        )
        if bool(debug_guidance_stats):
            lat_mx, flowedit_guidance_debug = flowedit_result
        else:
            lat_mx = flowedit_result
    else:
        lat_mx = _run_mlx_diffusion_repaint_or_create(
            task=task,
            src_latents_torch=src_latents,
            seed=int(seed),
            duration_seconds=float(clip_duration if task == "repaint" else duration_seconds),
            repaint_start=float(repaint_start),
            repaint_end=float(repaint_end),
            steps=int(infer_steps),
            guidance_scale=float(guidance_scale),
            guidance_scale_text=_number(guidance_scale_text, None) if guidance_scale_text is not None else None,
            guidance_scale_lyric=_number(guidance_scale_lyric, None) if guidance_scale_lyric is not None else None,
            omega_scale=float(omega_scale),
            cfg_type=str(cfg_type),
            guidance_interval=float(guidance_interval),
            guidance_interval_decay=float(guidance_interval_decay),
            min_guidance_scale=float(min_guidance_scale),
            retake_variance=float(retake_variance),
            encoder_full_mx=enc_full_mx,
            encoder_null_mx=enc_null_mx,
            encoder_only_text_mx=enc_only_text_mx,
            encoder_full_mask_mx=enc_full_mask_mx,
            encoder_null_mask_mx=enc_null_mask_mx,
            encoder_only_text_mask_mx=enc_only_text_mask_mx,
            decode_weights=decode_weights,
            rope_theta=float(tcfg.rope_theta),
            attention_head_dim=int(tcfg.attention_head_dim),
            attn_fp32=bool(attn_fp32),
            parity_fp32=bool(parity_fp32),
            accum_fp32=bool(accum_fp32),
            cross_attn_accum_fp32=bool(cross_attn_accum_fp32),
            use_fast_sdp=bool(use_fast_sdp),
        )
    ms_diff = int((time.time() - t3) * 1000)

    # 6) Decode latents -> audio (torch MusicDCAE)
    t4 = time.time()
    lat_np = np.array(lat_mx)  # to numpy
    lat_t = torch.from_numpy(lat_np).to(device=device, dtype=dtype)
    with torch.no_grad():
        out_sr, out_wavs = music_dcae.decode(lat_t, sr=44100)
    out_wav = out_wavs[0]  # [2, T]
    ms_audio = int((time.time() - t4) * 1000)

    gain_meta = None
    if normalize_output:
        out_wav, gain_meta = _maybe_autogain_audio(out_wav, max_gain_db=24.0, target_peak=0.95)

    # Save to pipeline_save_path
    out_path_clip = _resolve_output_path(pipeline_save_path)
    Path(out_path_clip).parent.mkdir(parents=True, exist_ok=True)

    # Prefer float WAV output to avoid silent segments from PCM16 quantization.
    try:
        _soundfile_write_wav(out_path_clip, out_wav, int(out_sr))
    except Exception:
        import torchaudio  # pylint: disable=import-error,import-outside-toplevel

        torchaudio.save(out_path_clip, out_wav.detach().cpu().float(), int(out_sr))

    output_path = out_path_clip

    # Splice repainted segment back into original full track
    if repaint_clip_meta is not None:
        try:
            splice_fade = _number(config.get("repaint_splice_crossfade_sec"), 0.02)
            repaint_splice_meta = _splice_repaint_segment(
                source_audio_path=str(Path(src_audio_path).expanduser().resolve()),
                repaint_clip_output_path=output_path,
                target_duration_sec=float(duration_seconds),
                clip_start_sec=float(repaint_clip_meta.get("clip_start_sec") or 0.0),
                repaint_start_sec_in_clip=float(repaint_clip_meta.get("repaint_start_sec_in_clip") or 0.0),
                repaint_end_sec_in_clip=float(repaint_clip_meta.get("repaint_end_sec_in_clip") or 0.0),
                out_path=explicit_output_path,
                crossfade_sec=float(splice_fade),
            )
            output_path = str(Path(explicit_output_path).expanduser().resolve())
        except Exception:
            # Best-effort splice; keep clip output if splice fails.
            pass

    details = {
        "backend": "mlx",
        "mlx_device": mlx_dev,
        "task": task,
        "ms": {
            "load_weights": ms_load_weights,
            "load_text": ms_load_text,
            "load_text_src": ms_text_src,
            "load_audio": ms_load_audio,
            "load_enc": ms_load_enc,
            "text_embed": ms_text,
            "text_embed_src": ms_text_src,
            "encode": ms_encode,
            "encode_src": ms_encode_src,
            "src_latents": ms_src_lat,
            "diffusion": ms_diff,
            "latents2audio": ms_audio,
        },
        "output_gain": gain_meta,
        "config": {
            "steps": int(infer_steps),
            "guidance_scale": float(guidance_scale),
            "guidance_scale_text": guidance_scale_text,
            "guidance_scale_lyric": guidance_scale_lyric,
            "omega_scale": float(omega_scale),
            "cfg_type": str(cfg_type),
            "scheduler_type": str(scheduler_type),
            "retake_variance": float(retake_variance),
            "attn_fp32": bool(attn_fp32),
            "cross_attn_accum_fp32": bool(cross_attn_accum_fp32),
            "use_fast_sdp": bool(use_fast_sdp),
            "auto_parity_fallback": bool(auto_parity_fallback),
            "guidance_collapse_eps": float(guidance_collapse_eps),
        },
        "audio": {
            "duration_seconds": float(duration_seconds),
            "clip_duration_seconds": float(clip_duration) if task == "repaint" else None,
            "repaint": repaint_clip_meta,
            "splice": repaint_splice_meta,
        },
    }
    if conditioning_debug is not None:
        details["conditioning_debug"] = conditioning_debug
    if flowedit_guidance_debug is not None:
        details["flowedit_guidance_debug"] = flowedit_guidance_debug

    # Best-effort: free transient Metal allocations between runs.
    try:
        if hasattr(mx, "clear_cache"):
            mx.clear_cache()
        elif hasattr(mx, "metal") and hasattr(mx.metal, "clear_cache"):
            mx.metal.clear_cache()
    except Exception:
        pass

    return {
        "success": True,
        "output_path": _resolve_result_path(output_path, explicit_output_path),
        "details": details,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Run ACE-Step with MLX diffusion backend (p1_music).")
    parser.add_argument("--request", required=True, help="Path to request JSON file.")
    args = parser.parse_args()

    request_path = Path(args.request).expanduser().resolve()
    if not request_path.exists():
        raise FileNotFoundError(f"request file not found: {request_path}")

    payload = json.loads(request_path.read_text(encoding="utf-8"))
    print(json.dumps(run_payload(payload)), flush=True)


if __name__ == "__main__":
    main()
