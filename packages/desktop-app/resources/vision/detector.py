#!/usr/bin/env python3
"""
Vision detector pipeline for desktop/app screenshots.

This script runs a YOLO detector (via ultralytics) plus an OCR backend (EasyOCR)
and emits an index.json file containing structured UI elements. It is invoked by
ScreenVisionService whenever desktop/app tools capture a screenshot.

Dependencies (install once):
    pip install -r requirements.txt
"""

import argparse
import importlib
import json
import math
import os
import subprocess
import sys
import tempfile
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

try:
    from PIL import Image
except Exception as exc:  # pragma: no cover
    print(f"❌ detector requires pillow: {exc}", file=sys.stderr)
    sys.exit(1)

try:
    from ultralytics import YOLO  # type: ignore
except Exception:  # pragma: no cover
    YOLO = None  # type: ignore

try:
    import easyocr  # type: ignore
except Exception:  # pragma: no cover
    easyocr = None  # type: ignore

try:
    import torch
except Exception:  # pragma: no cover
    torch = None  # type: ignore

try:
    import cv2  # type: ignore
except Exception:  # pragma: no cover
    cv2 = None  # type: ignore

try:
    import numpy as np
except Exception:  # pragma: no cover
    np = None  # type: ignore

try:
    import onnxruntime as ort
except Exception:  # pragma: no cover
    ort = None  # type: ignore


def get_best_device() -> str:
    """Detect the best available device for inference (MPS > CUDA > CPU)."""
    forced = os.environ.get('AGLIT_VISION_DEVICE')
    if forced:
        return forced.strip().lower()
    if torch is None:
        return 'cpu'
    if sys.platform == 'darwin':
        os.environ.setdefault('PYTORCH_ENABLE_MPS_FALLBACK', '1')
    # Apple Silicon MPS
    if hasattr(torch.backends, 'mps') and torch.backends.mps.is_available():
        return 'mps'
    # NVIDIA CUDA
    if torch.cuda.is_available():
        return 'cuda'
    return 'cpu'


DEFAULT_MODEL_PATH = Path(__file__).resolve().parent / 'models' / 'yolov8n.pt'
DEFAULT_IMAGE_MODEL_PATH = Path(__file__).resolve().parent / 'models' / 'mobilenetv2-7.onnx'
DEFAULT_IMAGE_LABELS_PATH = Path(__file__).resolve().parent / 'models' / 'imagenet-simple-labels.json'
MAC_VISION_SCRIPT = Path(__file__).resolve().parent / 'macos_ocr.swift'
MAC_VISION_BINARY = Path(os.path.join(os.path.expanduser('~'), '.aglit-ai', 'vision', 'bin', 'macos-ocr'))


def build_swift_env() -> Dict[str, str]:
    return os.environ.copy()


@dataclass
class Detection:
    id: str
    label: str
    bbox: Tuple[float, float, float, float]
    confidence: float
    analysis_label: Optional[str] = None
    analysis_confidence: Optional[float] = None
    analysis_backend: Optional[str] = None


@dataclass
class ImageAnalysisResult:
    label: str
    confidence: Optional[float]
    backend: str


def clamp(value: float, min_value: float, max_value: float) -> float:
    return max(min_value, min(max_value, value))


def normalize_bbox(bbox: Tuple[float, float, float, float], width: float, height: float) -> Dict[str, float]:
    x1, y1, x2, y2 = bbox
    w = max(1.0, width)
    h = max(1.0, height)
    return {
        "x": clamp(x1, 0.0, w) / w,
        "y": clamp(y1, 0.0, h) / h,
        "width": clamp(x2 - x1, 0.0, w) / w,
        "height": clamp(y2 - y1, 0.0, h) / h,
    }


def classify_label(label: str) -> str:
    lowered = label.lower()
    if any(keyword in lowered for keyword in ("button", "btn")):
        return "button"
    if any(keyword in lowered for keyword in ("icon", "logo", "glyph")):
        return "icon"
    if any(keyword in lowered for keyword in ("text", "label", "title", "heading")):
        return "text"
    if any(keyword in lowered for keyword in ("field", "input", "textbox")):
        return "input"
    return "object"


def parse_bool(value: Optional[str], default: bool = True) -> bool:
    if value is None:
        return default
    lowered = value.strip().lower()
    if lowered in ("0", "false", "no", "off"):
        return False
    if lowered in ("1", "true", "yes", "on"):
        return True
    return default


def parse_int(value: Optional[str], default: int) -> int:
    try:
        return int(value) if value is not None else default
    except (TypeError, ValueError):
        return default


def parse_float(value: Optional[str], default: float) -> float:
    try:
        return float(value) if value is not None else default
    except (TypeError, ValueError):
        return default


IMAGE_ANALYSIS_ENABLED = parse_bool(os.environ.get("AGLIT_VISION_IMAGE_ANALYSIS"), True)
IMAGE_ANALYSIS_BACKEND = (os.environ.get("AGLIT_VISION_IMAGE_BACKEND") or "auto").lower()
IMAGE_ANALYSIS_MIN_AREA = max(
    1.0, parse_float(os.environ.get("AGLIT_VISION_IMAGE_MIN_AREA"), 32.0 * 32.0)
)
IMAGE_ANALYSIS_MAX_ITEMS = max(1, parse_int(os.environ.get("AGLIT_VISION_IMAGE_MAX_ITEMS"), 6))
IMAGE_ANALYSIS_MIN_CONFIDENCE = parse_float(
    os.environ.get("AGLIT_VISION_IMAGE_MIN_CONFIDENCE"), 0.2
)


def load_labels(labels_path: Optional[str]) -> List[str]:
    if not labels_path:
        return []
    path = Path(labels_path)
    if not path.exists():
        return []
    try:
        if path.suffix.lower() == ".json":
            payload = json.loads(path.read_text(encoding="utf-8"))
            if isinstance(payload, list):
                return [str(item) for item in payload]
            if isinstance(payload, dict):
                labels = payload.get("labels")
                if isinstance(labels, list):
                    return [str(item) for item in labels]
                return [str(item) for _, item in sorted(payload.items())]
        return [line.strip() for line in path.read_text(encoding="utf-8").splitlines() if line.strip()]
    except Exception:  # pragma: no cover
        return []


def softmax(values: "np.ndarray") -> "np.ndarray":
    max_val = np.max(values)
    exp_vals = np.exp(values - max_val)
    return exp_vals / np.sum(exp_vals)


def preprocess_image(image: Image.Image, size: int = 224) -> Optional["np.ndarray"]:
    if np is None:
        return None
    resized = image.convert("RGB").resize((size, size), Image.BICUBIC)
    array = np.asarray(resized).astype("float32") / 255.0
    mean = np.array([0.485, 0.456, 0.406], dtype="float32")
    std = np.array([0.229, 0.224, 0.225], dtype="float32")
    array = (array - mean) / std
    array = np.transpose(array, (2, 0, 1))
    return array[None, :, :, :]


class ImageAnalyzer:
    def __init__(self, backend_pref: str = "auto") -> None:
        self.backend_pref = backend_pref
        self.backend: Optional[str] = None
        self.labels: List[str] = []
        self.onnx_session = None
        self.onnx_input = None
        self.onnx_output = None
        self.mlx_model = None
        self.mlx_processor = None
        self.mlx_generate = None
        self._mlx_model_id = None

    def _init_onnx(self) -> bool:
        if ort is None or np is None:
            return False
        model_path = os.environ.get("AGLIT_VISION_IMAGE_MODEL") or str(DEFAULT_IMAGE_MODEL_PATH)
        if not Path(model_path).exists():
            return False
        labels_path = os.environ.get("AGLIT_VISION_IMAGE_LABELS") or str(DEFAULT_IMAGE_LABELS_PATH)
        self.labels = load_labels(labels_path)
        providers = None
        try:
            available = ort.get_available_providers()
            if "CUDAExecutionProvider" in available:
                providers = ["CUDAExecutionProvider", "CPUExecutionProvider"]
            elif "DmlExecutionProvider" in available:
                providers = ["DmlExecutionProvider", "CPUExecutionProvider"]
            elif "CoreMLExecutionProvider" in available:
                providers = ["CoreMLExecutionProvider", "CPUExecutionProvider"]
        except Exception:
            providers = None
        try:
            if providers:
                self.onnx_session = ort.InferenceSession(model_path, providers=providers)
            else:
                self.onnx_session = ort.InferenceSession(model_path)
        except Exception:  # pragma: no cover
            return False
        try:
            self.onnx_input = self.onnx_session.get_inputs()[0].name
            self.onnx_output = self.onnx_session.get_outputs()[0].name
        except Exception:  # pragma: no cover
            return False
        return True

    def _init_mlx(self) -> bool:
        if sys.platform != "darwin":
            return False
        model_id = os.environ.get("AGLIT_VISION_IMAGE_MLX_MODEL")
        if not model_id:
            return False
        try:
            mlx_vlm = importlib.import_module("mlx_vlm")
        except Exception:
            return False
        load_fn = getattr(mlx_vlm, "load", None)
        generate_fn = getattr(mlx_vlm, "generate", None)
        if load_fn and generate_fn:
            try:
                model, processor = load_fn(model_id)
            except Exception:
                return False
            self.mlx_model = model
            self.mlx_processor = processor
            self.mlx_generate = generate_fn
            self._mlx_model_id = model_id
            return True
        utils = getattr(mlx_vlm, "utils", None)
        if utils:
            load_fn = getattr(utils, "load", None)
            generate_fn = getattr(utils, "generate", None)
            if load_fn and generate_fn:
                try:
                    model, processor = load_fn(model_id)
                except Exception:
                    return False
                self.mlx_model = model
                self.mlx_processor = processor
                self.mlx_generate = generate_fn
                self._mlx_model_id = model_id
                return True
        return False

    def _ensure_backend(self) -> Optional[str]:
        if self.backend is not None:
            return self.backend
        if not IMAGE_ANALYSIS_ENABLED:
            return None
        if self.backend_pref in ("auto", "mlx") and sys.platform == "darwin":
            if self._init_mlx():
                self.backend = "mlx"
                return self.backend
            if self.backend_pref == "mlx":
                return None
        if self.backend_pref in ("auto", "onnx"):
            if self._init_onnx():
                self.backend = "onnx"
                return self.backend
        return None

    def _analyze_onnx(self, image: Image.Image) -> Optional[ImageAnalysisResult]:
        if not self.onnx_session or not self.onnx_input or not self.onnx_output:
            return None
        tensor = preprocess_image(image)
        if tensor is None:
            return None
        outputs = self.onnx_session.run([self.onnx_output], {self.onnx_input: tensor})
        if not outputs:
            return None
        scores = softmax(outputs[0][0])
        idx = int(np.argmax(scores))
        label = self.labels[idx] if idx < len(self.labels) else f"class-{idx}"
        confidence = float(scores[idx])
        return ImageAnalysisResult(label=label, confidence=confidence, backend="onnx")

    def _analyze_mlx(self, image: Image.Image) -> Optional[ImageAnalysisResult]:
        if not self.mlx_generate or not self.mlx_model:
            return None
        prompt = "Describe the image in 1-3 words."
        result = None
        errors: List[BaseException] = []
        for call in (
            lambda: self.mlx_generate(self.mlx_model, self.mlx_processor, image, prompt),
            lambda: self.mlx_generate(self.mlx_model, image, prompt=prompt),
            lambda: self.mlx_generate(self.mlx_model, image, prompt),
        ):
            try:
                result = call()
                break
            except Exception as exc:  # pragma: no cover
                errors.append(exc)
                result = None
        if result is None:
            return None
        if isinstance(result, dict):
            text = result.get("text") or result.get("caption") or ""
        else:
            text = str(result)
        label = text.strip().splitlines()[0].strip()
        if not label:
            return None
        return ImageAnalysisResult(label=label, confidence=None, backend="mlx")

    def analyze(self, image: Image.Image) -> Optional[ImageAnalysisResult]:
        backend = self._ensure_backend()
        if backend == "onnx":
            return self._analyze_onnx(image)
        if backend == "mlx":
            return self._analyze_mlx(image)
        return None


def apply_image_analysis(
    image: Image.Image, detections: List[Detection], analyzer: Optional[ImageAnalyzer]
) -> None:
    if analyzer is None or not detections:
        return
    candidates: List[Tuple[float, Detection]] = []
    width, height = image.size
    for det in detections:
        x1, y1, x2, y2 = det.bbox
        x1 = clamp(x1, 0.0, float(width))
        y1 = clamp(y1, 0.0, float(height))
        x2 = clamp(x2, 0.0, float(width))
        y2 = clamp(y2, 0.0, float(height))
        area = max(0.0, (x2 - x1)) * max(0.0, (y2 - y1))
        if area < IMAGE_ANALYSIS_MIN_AREA:
            continue
        candidates.append((area, det))
    candidates.sort(key=lambda item: item[0], reverse=True)
    for _, det in candidates[:IMAGE_ANALYSIS_MAX_ITEMS]:
        x1, y1, x2, y2 = det.bbox
        crop = image.crop((int(x1), int(y1), int(x2), int(y2)))
        result = analyzer.analyze(crop)
        if result is None:
            continue
        if result.confidence is not None and result.confidence < IMAGE_ANALYSIS_MIN_CONFIDENCE:
            continue
        det.analysis_label = result.label
        det.analysis_confidence = result.confidence
        det.analysis_backend = result.backend


def load_detector(model_path: str) -> Optional[Any]:
    if YOLO is None:
        return None
    try:
        device = get_best_device()
        model = YOLO(model_path)
        if device != 'cpu':
            model.to(device)
            print(f"Using {device.upper()}. Inference will be accelerated.", file=sys.stderr)
        else:
            print("Using CPU. Note: This module is much faster with a GPU.", file=sys.stderr)
        return model
    except Exception as exc:  # pragma: no cover
        print(f"⚠️ Failed to load YOLO model '{model_path}': {exc}", file=sys.stderr)
        return None


def normalize_easyocr_langs(lang: str) -> List[str]:
    if not lang:
        return []
    raw = [part.strip() for part in lang.split(',') if part.strip()]
    langs: List[str] = []
    for entry in raw:
        base = entry.split('-')[0].split('_')[0].strip()
        if base:
            langs.append(base)
    return langs


def load_ocr(lang: str) -> Optional[Any]:
    if easyocr is None:
        return None
    try:
        device = get_best_device()
        languages = normalize_easyocr_langs(lang)
        if not languages:
            return None
        if device == 'mps':
            try:
                return easyocr.Reader(languages, gpu=True)
            except Exception:
                return easyocr.Reader(languages, gpu=False)
        # EasyOCR uses gpu=True for CUDA
        use_gpu = device == 'cuda'
        try:
            return easyocr.Reader(languages, gpu=use_gpu)
        except Exception:
            return easyocr.Reader(languages, gpu=False)
    except Exception as exc:  # pragma: no cover
        print(f"⚠️ Failed to initialize EasyOCR ({lang}): {exc}", file=sys.stderr)
        return None



def run_detector(detector: Any, image_path: str, conf: float) -> List[Detection]:
    if detector is None:
        return []
    try:
        results = detector(image_path, conf=conf)
    except Exception as exc:  # pragma: no cover
        print(f"⚠️ YOLO inference failed: {exc}", file=sys.stderr)
        return []

    if not results:
        return []

    detections: List[Detection] = []
    names = results[0].names if hasattr(results[0], "names") else {}
    boxes = getattr(results[0], "boxes", None)
    if boxes is None:
        return []

    for idx, (xyxy, cls, conf_val) in enumerate(zip(boxes.xyxy, boxes.cls, boxes.conf)):
        x1, y1, x2, y2 = map(float, xyxy.tolist())
        label_idx = int(cls.item()) if hasattr(cls, "item") else int(cls)
        label = str(names.get(label_idx, f"class-{label_idx}"))
        confidence = float(conf_val.item() if hasattr(conf_val, "item") else conf_val)
        detections.append(
            Detection(id=f"det-{idx}", label=label, bbox=(x1, y1, x2, y2), confidence=confidence)
        )

    return detections


def normalize_language(lang: str) -> str:
    lang = (lang or '').strip()
    if not lang:
        return 'en-US'
    if ',' in lang:
        return lang
    if '-' in lang:
        return lang
    if len(lang) == 2:
        lower = lang.lower()
        region = 'US' if lower == 'en' else lower.upper()
        return f'{lower}-{region}'
    return lang


def ensure_macos_ocr_binary() -> Optional[Path]:
    if sys.platform != 'darwin':
        return None
    if not MAC_VISION_SCRIPT.exists():
        return None
    bin_path = MAC_VISION_BINARY
    try:
        bin_path.parent.mkdir(parents=True, exist_ok=True)
    except Exception as exc:
        print(f"⚠️ Failed to create macOS OCR bin directory: {exc}", file=sys.stderr)
        return None

    def is_binary_fresh() -> bool:
        if not bin_path.exists():
            return False
        try:
            return bin_path.stat().st_mtime >= MAC_VISION_SCRIPT.stat().st_mtime
        except Exception:
            return False

    if is_binary_fresh():
        return bin_path

    try:
        result = subprocess.run(
            ['xcrun', 'swiftc', str(MAC_VISION_SCRIPT), '-O', '-o', str(bin_path)],
            capture_output=True,
            text=True,
            check=True,
        )
        if result.stderr:
            print(f"⚠️ macOS OCR compiler warnings: {result.stderr.strip()}", file=sys.stderr)
    except FileNotFoundError:
        return None
    except subprocess.CalledProcessError as exc:
        detail = exc.stderr.strip() if exc.stderr else str(exc)
        print(f"⚠️ macOS OCR compile failed: {detail}", file=sys.stderr)
        return None

    return bin_path if bin_path.exists() else None


def run_macos_vision_ocr(image_path: str, lang: str) -> Optional[List[Dict[str, Any]]]:
    if sys.platform != 'darwin':
        return None
    if not MAC_VISION_SCRIPT.exists():
        return None

    normalized_lang = normalize_language(lang)
    binary_path = ensure_macos_ocr_binary()
    if binary_path is not None and not binary_path.exists():
        binary_path = None

    module_cache_dir = Path(tempfile.gettempdir()) / 'aglit-swift-module-cache'
    module_cache_dir.mkdir(parents=True, exist_ok=True)

    env = build_swift_env()
    env.setdefault('CLANG_MODULE_CACHE_PATH', str(module_cache_dir))
    env.setdefault('SWIFT_MODULECACHE_PATH', str(module_cache_dir))

    command_variants: List[List[str]] = []
    if binary_path is not None:
        command_variants.append([str(binary_path)])
    command_variants.append(['xcrun', 'swift', str(MAC_VISION_SCRIPT), '-module-cache-path', str(module_cache_dir)])

    last_error: Optional[BaseException] = None
    result = None
    for base_cmd in command_variants:
        cmd = [*base_cmd, '--image', image_path, '--lang', normalized_lang]
        try:
            result = subprocess.run(
                cmd,
                capture_output=True,
                text=True,
                check=True,
                timeout=90,
                env=env,
            )
            last_error = None
            break
        except FileNotFoundError as exc:
            last_error = exc
        except subprocess.SubprocessError as exc:
            detail = ''
            if hasattr(exc, 'stderr') and isinstance(exc.stderr, str):
                detail = exc.stderr.strip()
            if detail:
                print(f"⚠️ macOS Vision OCR command failed: {detail}", file=sys.stderr)
            last_error = exc
            # If compiled binary fails, continue to interpreter fallback
            continue

    if result is None:
        if last_error:
            print(f"⚠️ macOS Vision OCR failed: {last_error}", file=sys.stderr)
        return None

    try:
        payload = json.loads(result.stdout or '{}')
    except json.JSONDecodeError as exc:
        snippet = result.stdout.strip().splitlines()[0] if result.stdout else ''
        print(f"⚠️ macOS Vision OCR output parse error: {exc} {snippet}", file=sys.stderr)
        return None

    entries = []
    for idx, entry in enumerate(payload.get('entries', [])):
        bbox = entry.get('bbox') or [0.0, 0.0, 0.0, 0.0]
        if len(bbox) != 4:
            continue
        entries.append(
            {
                "id": f"ocr-{idx}",
                "text": str(entry.get('text', '')).strip(),
                "confidence": float(entry.get('confidence', 0.0)),
                "bbox": (float(bbox[0]), float(bbox[1]), float(bbox[2]), float(bbox[3])),
            }
        )
    return entries


def run_ocr(reader: Any, image_path: str, lang: str) -> List[Dict[str, Any]]:
    mac_entries = run_macos_vision_ocr(image_path, lang)
    if mac_entries is not None:
        return mac_entries

    if reader is None:
        return []

    try:
        img_input = image_path
        if cv2 is not None:
            img = cv2.imread(image_path, cv2.IMREAD_GRAYSCALE)
            if img is not None:
                img_input = img
        raw = reader.readtext(img_input, detail=1)
    except Exception as exc:  # pragma: no cover
        print(f"⚠️ OCR inference failed: {exc}", file=sys.stderr)
        return []

    entries: List[Dict[str, Any]] = []
    for idx, entry in enumerate(raw):
        if len(entry) < 2:
            continue
        coords, text_meta = entry[0], entry[1]
        if len(coords) != 4 or not text_meta:
            continue
        text = text_meta[0] if isinstance(text_meta, (list, tuple)) else text_meta
        confidence = text_meta[1] if isinstance(text_meta, (list, tuple)) and len(text_meta) > 1 else 0.0
        xs = [coords[i][0] for i in range(4)]
        ys = [coords[i][1] for i in range(4)]
        bbox = (min(xs), min(ys), max(xs), max(ys))
        entries.append(
            {
                "id": f"ocr-{idx}",
                "text": str(text).strip(),
                "confidence": float(confidence),
                "bbox": bbox,
            }
        )
    return entries


def convert_to_python_types(obj: Any) -> Any:
    """Convert numpy types to Python native types for JSON serialization."""
    if hasattr(obj, 'item'):
        return obj.item()
    if hasattr(obj, 'tolist'):
        return obj.tolist()
    if isinstance(obj, dict):
        return {k: convert_to_python_types(v) for k, v in obj.items()}
    if isinstance(obj, list):
        return [convert_to_python_types(item) for item in obj]
    return obj


def fallback_elements(width: float, height: float) -> List[Dict[str, Any]]:
    if width <= 0 or height <= 0:
        return []

    # Compact keys: k=kind, b=bbox[x,y,w,h], l=label
    elements: List[Dict[str, Any]] = [
        {
            "k": "screen",  # kind
            "b": [0, 0, int(width), int(height)],  # bbox
        }
    ]

    if height >= 48:
        menu_bar_height = min(80, int(height * 0.07))
        elements.append(
            {
                "k": "menu_bar",  # kind
                "b": [0, 0, int(width), menu_bar_height],  # bbox
                "l": "menu",  # label
            }
        )

    return elements


def build_payload(
    image_path: Path,
    metadata: Dict[str, Any],
    detector_entries: List[Detection],
    ocr_entries: List[Dict[str, Any]],
    fallback: bool = False,
    image_size: Optional[Tuple[int, int]] = None,
) -> Dict[str, Any]:
    if image_size:
        width, height = image_size
    else:
        with Image.open(image_path) as img:
            width, height = img.size

    elements: List[Dict[str, Any]] = []

    # Compact key names: b=bbox[x,y,w,h], t=text, k=kind, l=label
    for det in detector_entries:
        label = det.analysis_label or det.label
        kind = classify_label(det.label)
        if det.analysis_label and kind == "object":
            kind = "image"
        element: Dict[str, Any] = {
            "k": kind,  # kind
            "b": [  # bbox [x, y, width, height]
                int(round(det.bbox[0])),
                int(round(det.bbox[1])),
                int(round(det.bbox[2] - det.bbox[0])),
                int(round(det.bbox[3] - det.bbox[1])),
            ],
        }
        if label:
            element["l"] = label  # label
        if det.analysis_label and det.analysis_label != det.label:
            element["o"] = det.label  # original label
        if det.analysis_confidence is not None:
            element["c"] = round(det.analysis_confidence, 3)
        if det.analysis_backend:
            element["v"] = det.analysis_backend
        elements.append(element)

    for ocr_entry in ocr_entries:
        bbox = ocr_entry["bbox"]
        # Text elements: b + t only (kind is implicit when t exists)
        elements.append(
            {
                "b": [  # bbox [x, y, width, height]
                    int(round(bbox[0])),
                    int(round(bbox[1])),
                    int(round(bbox[2] - bbox[0])),
                    int(round(bbox[3] - bbox[1])),
                ],
                "t": ocr_entry["text"],  # text
            }
        )

    if fallback or not elements:
        elements = fallback_elements(width, height)

    # Minimal payload: s=size, e=elements
    payload = {
        "s": [int(width), int(height)],  # image size [width, height]
        "e": elements,  # elements
    }

    return payload


def main() -> None:
    parser = argparse.ArgumentParser(description="YOLO + OCR detector for screenshots.")
    parser.add_argument("--image", help="Path to screenshot image.")
    parser.add_argument("--output", help="Directory to write index.json.")
    parser.add_argument("--metadata", help="Path to JSON metadata file.")
    parser.add_argument("--model", help="YOLO model path (default: yolov8n.pt).")
    parser.add_argument(
        "--confidence",
        type=float,
        default=float(os.environ.get("AGLIT_VISION_CONFIDENCE", 0.3)),
        help="Detection confidence threshold.",
    )
    parser.add_argument(
        "--ocr-lang",
        default=os.environ.get("AGLIT_VISION_OCR_LANG", "en"),
        help="OCR language code.",
    )
    parser.add_argument(
        "--server",
        action="store_true",
        help="Run as a persistent server (one JSON request per line on stdin, responses on stdout).",
    )
    args = parser.parse_args()

    def process_request(
        req: Dict[str, Any],
        detector: Any,
        ocr_reader: Any,
        image_analyzer: Optional[ImageAnalyzer],
    ) -> Dict[str, Any]:
        image = req.get("image")
        output = req.get("output")
        metadata = req.get("metadata") or {}
        confidence = float(req.get("confidence", args.confidence))
        ocr_lang = req.get("ocr_lang") or args.ocr_lang

        if not image or not output:
          raise ValueError("Both 'image' and 'output' are required")

        image_path = Path(str(image)).expanduser().resolve()
        output_dir = Path(str(output)).expanduser().resolve()
        output_dir.mkdir(parents=True, exist_ok=True)

        # Use already-loaded models to avoid cold starts; only reload if explicitly requested
        detector_ref = detector if req.get("model") is None else load_detector(str(req.get("model")))
        ocr_reader_ref = ocr_reader if req.get("ocr_lang") is None else load_ocr(str(req.get("ocr_lang")))

        detections = run_detector(detector_ref, str(image_path), confidence) if detector_ref else []
        ocr_entries = run_ocr(ocr_reader_ref, str(image_path), ocr_lang)
        image_size = None
        if image_analyzer and detections:
            with Image.open(image_path) as img:
                rgb = img.convert("RGB")
                image_size = rgb.size
                apply_image_analysis(rgb, detections, image_analyzer)
        payload = build_payload(
            image_path,
            metadata,
            detections,
            ocr_entries,
            fallback=detector is None and ocr_reader is None,
            image_size=image_size,
        )

        index_path = output_dir / "index.json"
        index_path.write_text(json.dumps(payload), encoding="utf-8")
        return {
            "indexPath": str(index_path),
            "status": "ok",
            "elementCount": len(payload.get("elements", [])),
        }

    # Load models once up front
    model_path = args.model or os.environ.get("AGLIT_VISION_MODEL", str(DEFAULT_MODEL_PATH))
    detector = load_detector(model_path)
    ocr_reader = load_ocr(args.ocr_lang)
    image_analyzer = ImageAnalyzer(IMAGE_ANALYSIS_BACKEND) if IMAGE_ANALYSIS_ENABLED else None

    if args.server:
        # Signal that the server is ready and models are loaded
        print(json.dumps({"status": "ready", "detector_loaded": detector is not None, "ocr_loaded": ocr_reader is not None}), flush=True)
        for line in sys.stdin:
            line = line.strip()
            if not line:
                continue
            req: Dict[str, Any] = {}
            try:
                req = json.loads(line)
                result = process_request(req, detector, ocr_reader, image_analyzer)
                print(json.dumps({"id": req.get("id"), **result}), flush=True)
            except Exception as exc:  # pragma: no cover
                print(json.dumps({"id": req.get("id") if isinstance(req, dict) else None, "status": "error", "error": str(exc)}), flush=True)
    else:
        if not args.image or not args.output:
            print("❌ --image and --output are required unless --server is used", file=sys.stderr)
            sys.exit(1)

        result = process_request(
            {
                "image": args.image,
                "output": args.output,
                "metadata": json.loads(Path(args.metadata).read_text(encoding="utf-8") or "{}") if args.metadata else {},
                "model": args.model,
                "confidence": args.confidence,
                "ocr_lang": args.ocr_lang,
            },
            detector,
            ocr_reader,
            image_analyzer,
        )
        print(f"✅ Vision index written to {result['indexPath']}")


if __name__ == "__main__":
    main()
