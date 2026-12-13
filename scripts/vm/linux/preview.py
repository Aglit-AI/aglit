#!/usr/bin/env python3
"""Run the CLI's Linux VM engine with the development desktop controls."""
from pathlib import Path
import runpy

runpy.run_path(str(Path(__file__).resolve().parents[3] / "packages/cli/src/linux-vm.py"), run_name="__main__")
