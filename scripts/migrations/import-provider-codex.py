#!/usr/bin/env python3
"""Original-device CLI for the canonical packaged history converter."""
from pathlib import Path
import runpy

if __name__ == '__main__':
    runpy.run_path(str(Path(__file__).resolve().parents[2] / 'packages/runtime-api/provider/history-import/import-provider-codex.py'), run_name='__main__')
