from __future__ import annotations

import json
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Dict, Tuple


@dataclass(frozen=True)
class CompareStats:
    max_abs: float
    mean_abs: float
    max_rel: float
    mean_rel: float


def load_meta(meta_path: Path) -> Dict[str, Any]:
    return json.loads(meta_path.read_text(encoding="utf-8"))


def compare_arrays(*, got, expected, atol: float, rtol: float) -> Tuple[bool, CompareStats]:
    import numpy as np

    got = np.asarray(got)
    expected = np.asarray(expected)
    abs_err = np.abs(got - expected)
    denom = np.maximum(np.abs(expected), 1e-8)
    rel_err = abs_err / denom
    ok = bool(np.all(abs_err <= (atol + rtol * np.abs(expected))))
    stats = CompareStats(
        max_abs=float(abs_err.max(initial=0.0)),
        mean_abs=float(abs_err.mean() if abs_err.size else 0.0),
        max_rel=float(rel_err.max(initial=0.0)),
        mean_rel=float(rel_err.mean() if rel_err.size else 0.0),
    )
    return ok, stats

