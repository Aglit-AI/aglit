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
import sys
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


DEFAULT_MODEL_PATH = Path(__file__).resolve().parent / 'models' / 'yolov8n.pt'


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
        return YOLO(model_path)
    except Exception as exc:  # pragma: no cover
        print(f"⚠️ Failed to load YOLO model '{model_path}': {exc}", file=sys.stderr)
        return None


def load_ocr(lang: str) -> Optional[Any]:
    if easyocr is None:
        return None
    try:
        return easyocr.Reader([lang], gpu=False)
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


def run_ocr(reader: Any, image_path: str) -> List[Dict[str, Any]]:
    if reader is None:
        return []

    try:
        raw = reader.readtext(image_path, detail=1)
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

    elements: List[Dict[str, Any]] = [
        {
            "id": "screen",
            "type": "screen",
            "bbox": {"x": 0.0, "y": 0.0, "width": float(width), "height": float(height)},
            "normalizedBBox": {"x": 0.0, "y": 0.0, "width": 1.0, "height": 1.0},
            "confidence": 0.6,
            "text": None,
            "iconLabel": None,
            "source": "placeholder",
        }
    ]

    if height >= 48:
        menu_bar_height = float(min(80, math.floor(height * 0.07)))
        elements.append(
            {
                "id": "menu-bar",
                "type": "menu_bar",
                "bbox": {"x": 0.0, "y": 0.0, "width": float(width), "height": menu_bar_height},
                "normalizedBBox": {
                    "x": 0.0,
                    "y": 0.0,
                    "width": 1.0,
                    "height": menu_bar_height / max(height, 1.0),
                },
                "confidence": 0.35,
                "text": None,
                "iconLabel": "menu",
                "source": "placeholder",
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

    for det in detector_entries:
        elements.append(
            {
                "id": det.id,
                "type": classify_label(det.label),
                "bbox": {
                    "x": float(det.bbox[0]),
                    "y": float(det.bbox[1]),
                    "width": float(det.bbox[2] - det.bbox[0]),
                    "height": float(det.bbox[3] - det.bbox[1]),
                },
                "normalizedBBox": normalize_bbox(det.bbox, width, height),
                "confidence": float(det.confidence),
                "text": None,
                "iconLabel": det.label,
                "source": "detector",
            }
        )

    for ocr_entry in ocr_entries:
        bbox = ocr_entry["bbox"]
        elements.append(
            {
                "id": ocr_entry["id"],
                "type": "text",
                "bbox": {
                    "x": float(bbox[0]),
                    "y": float(bbox[1]),
                    "width": float(bbox[2] - bbox[0]),
                    "height": float(bbox[3] - bbox[1]),
                },
                "normalizedBBox": normalize_bbox(bbox, width, height),
                "confidence": float(ocr_entry["confidence"]),
                "text": ocr_entry["text"],
                "iconLabel": None,
                "source": "ocr",
            }
        )

    if fallback or not elements:
        elements = fallback_elements(width, height)

    ocr_text = " ".join(entry.get("text", "") for entry in ocr_entries).strip()
    ocr_summary = {
        "text": ocr_text or None,
        "engine": "EasyOCR" if ocr_entries else None,
        "notes": [] if ocr_entries else ["OCR unavailable or produced no text."],
    }

    analysis_notes: List[str] = []
    if not detector_entries:
        analysis_notes.append('YOLO detections unavailable; provide a trained model via AGLIT_VISION_MODEL or --model.')
    if not ocr_entries:
        analysis_notes.append('OCR backend returned no text.')

    payload = {
        "version": 1,
        "generatedAt": datetime.now(timezone.utc).isoformat(),
        "imagePath": str(image_path),
        "imageSize": {"width": int(width), "height": int(height)},
        "elements": elements,
        "ocrSummary": ocr_summary,
        "analysisSummary": {
            "status": "complete" if not fallback else "pending",
            "notes": analysis_notes,
        },
        "metadata": convert_to_python_types(metadata) if metadata else {},
    }

    return payload


def main() -> None:
    parser = argparse.ArgumentParser(description="YOLO + OCR detector for screenshots.")
    parser.add_argument("--image", required=True, help="Path to screenshot image.")
    parser.add_argument("--output", required=True, help="Directory to write index.json.")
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
    args = parser.parse_args()

    image_path = Path(args.image).expanduser().resolve()
    output_dir = Path(args.output).expanduser().resolve()
    output_dir.mkdir(parents=True, exist_ok=True)

    metadata: Dict[str, Any] = {}
    if args.metadata:
        metadata_path = Path(args.metadata)
        if metadata_path.exists():
            metadata = json.loads(metadata_path.read_text(encoding="utf-8") or "{}")

    model_path = args.model or os.environ.get("AGLIT_VISION_MODEL", str(DEFAULT_MODEL_PATH))
    detector = load_detector(model_path)
    ocr_reader = load_ocr(args.ocr_lang)

    detections = run_detector(detector, str(image_path), args.confidence) if detector else []
    ocr_entries = run_ocr(ocr_reader, str(image_path)) if ocr_reader else []
    payload = build_payload(
        image_path,
        metadata,
        detections,
        ocr_entries,
        fallback=detector is None and ocr_reader is None,
    )

    index_path = output_dir / "index.json"
    index_path.write_text(json.dumps(payload, indent=2), encoding="utf-8")
    print(f"✅ Vision index written to {index_path}")


if __name__ == "__main__":
    main()
