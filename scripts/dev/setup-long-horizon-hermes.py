"""Install the opt-in supervisor runtime without modifying the native Hermes env."""
import argparse
from pathlib import Path
import subprocess
import sys

PIN = 'lh-harness @ git+https://github.com/AMAP-ML/LongHorizon-Harness.git@a1dd930614972b92361c1b9cd6aac441a6db5a65'
parser = argparse.ArgumentParser()
parser.add_argument('--runtime-dir', type=Path,
                    default=Path.home() / '.aglit-ai/runtimes/long-horizon-hermes')
args = parser.parse_args()
subprocess.run([sys.executable, '-m', 'venv', str(args.runtime_dir)], check=True)
python = args.runtime_dir / ('Scripts/python.exe' if sys.platform == 'win32' else 'bin/python')
subprocess.run([str(python), '-m', 'pip', 'install', PIN], check=True)
print(f'LongHorizon supervisor installed: {python}')
