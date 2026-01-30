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
) -> Dict[str, Any]:
    with Image.open(image_path) as img:
        width, height = img.size

    elements: List[Dict[str, Any]] = []

    # Compact key names: b=bbox[x,y,w,h], t=text, k=kind, l=label
    for det in detector_entries:
        element: Dict[str, Any] = {
            "k": classify_label(det.label),  # kind
            "b": [  # bbox [x, y, width, height]
                int(round(det.bbox[0])),
                int(round(det.bbox[1])),
                int(round(det.bbox[2] - det.bbox[0])),
                int(round(det.bbox[3] - det.bbox[1])),
            ],
        }
        if det.label:
            element["l"] = det.label  # label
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

    def process_request(req: Dict[str, Any], detector: Any, ocr_reader: Any) -> Dict[str, Any]:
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
        payload = build_payload(
            image_path,
            metadata,
            detections,
            ocr_entries,
            fallback=detector is None and ocr_reader is None,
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
                result = process_request(req, detector, ocr_reader)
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
        )
        print(f"✅ Vision index written to {result['indexPath']}")


if __name__ == "__main__":
    main()
