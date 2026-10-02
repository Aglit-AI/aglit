#!/bin/zsh
python3 - <<'PY'
from pathlib import Path
p=Path('/Users/admin/Library/Application Support/Aglit AI/sessions/3626cfa2-4eed-4791-af14-eb29a308448f/terminal-assets/terminal-48a2b138-4509-41d1-9c0d-c07f884d33e8.ansi')
data=p.read_bytes()[-12000:]
print('BYTES', p.stat().st_size)
print(data.decode('utf-8','replace'))
PY
