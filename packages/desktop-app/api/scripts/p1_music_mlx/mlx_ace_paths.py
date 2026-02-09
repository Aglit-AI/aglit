from __future__ import annotations

import json
from pathlib import Path
from typing import Tuple


def default_model_state_path() -> Path:
    return (
        Path.home()
        / "Library/Application Support/Aglit AI (Dev)/audio-models/ace_step_legacy_edit/model-state.json"
    )


def load_json(path: Path) -> dict:
    return json.loads(path.read_text(encoding="utf-8"))


def find_config_and_weights(checkpoint_path: Path) -> Tuple[Path, Path]:
    """
    Locate:
      - ace_step_transformer/config.json
      - diffusion_pytorch_model.safetensors next to it
    """
    cfgs = list(checkpoint_path.glob("**/ace_step_transformer/config.json"))
    if not cfgs:
        raise FileNotFoundError(f"Could not find ace_step_transformer/config.json under {checkpoint_path}")
    cfgs.sort(key=lambda p: len(str(p)))
    cfg_path = cfgs[0]
    st_path = cfg_path.parent / "diffusion_pytorch_model.safetensors"
    if not st_path.exists():
        raise FileNotFoundError(f"Could not find diffusion_pytorch_model.safetensors next to {cfg_path}")
    return cfg_path, st_path

