#!/usr/bin/env python3
"""Check exact source provenance before allocating/signing native artifacts."""
import importlib.util
import json
from pathlib import Path
import re
import sys
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location('release_source_scanner', Path(__file__).with_name('scan-github-release.py'))
scanner = importlib.util.module_from_spec(spec)
spec.loader.exec_module(scanner)
try:
    scanner.need(len(sys.argv) == 3 and sys.argv[1] == 'mac' and sys.platform == 'darwin'
                 and re.fullmatch('[a-f0-9]{40}', sys.argv[2]), 'source-preflight-arguments')
    scanner.TARGET_PLATFORM = sys.argv[1]
    scanner.configure_source(sys.argv[2])
    print(json.dumps({'kind': 'aglit-native-source-preflight-v1', 'sourceCommit': sys.argv[2],
                      'platform': sys.argv[1], 'sourceProofs': 'valid', 'artifactInspected': False}))
except scanner.Rejected as error:
    print('Native source preflight rejected: ' + str(error), file=sys.stderr)
    sys.exit(1)
except Exception:
    print('Native source preflight rejected: inspection-incomplete', file=sys.stderr)
    sys.exit(1)
