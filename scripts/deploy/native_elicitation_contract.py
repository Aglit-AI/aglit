"""Behavioral native-consent check on source-bound desktop ASAR member bytes only."""
import hashlib
import json
import os
import pathlib
import shutil
import subprocess

HANDLER = 'dist-electron/desktop-app/api/src/services/core/codex-computer-service.js'
MAX_HANDLER = 256 * 1024


class ArtifactContract:
    def __init__(self, package, platform, source, need):
        self.enabled = package == 'desktop-app'
        self.asar = ('Aglit AI.app/Contents/Resources/' if platform == 'mac' else 'resources/') + 'app.asar'
        self.source, self.need = source, need
        # Desktop Mac ships only the update ZIP; Windows ships its installer and ZIP.
        self.expected_copies = 1 if platform == 'mac' else 2
        self.handler, self.copies, self.archives, self.observation = None, 0, 0, None

    def observe_archive(self, archive, nodes, depth):
        if not self.enabled or archive != self.asar or depth != 1:
            return
        self.need(nodes.get(HANDLER, {}).get('kind') in ('packed', 'unpacked'), 'native-elicitation-module')
        self.archives += 1

    def observe(self, archive, member, part, size, depth):
        if not self.enabled or archive != self.asar or member != HANDLER or depth != 1:
            return
        self.need(0 < size <= MAX_HANDLER, 'native-elicitation-module')
        part.seek(0)
        data = part.read(MAX_HANDLER + 1)
        self.need(len(data) == size, 'native-elicitation-module')
        self.record(data)

    def record(self, data):
        self.need(self.handler is None or self.handler == data, 'native-elicitation-payload-mismatch')
        self.handler = data
        self.copies += 1

    def physical_reader(self, name, reader, size, depth):
        if not self.enabled or name != self.asar + '.unpacked/' + HANDLER or depth != 0:
            return reader
        self.need(0 < size <= MAX_HANDLER, 'native-elicitation-module')
        owner = self
        class Captured:
            def __init__(self):
                self.parts, self.length = [], 0
            def read(self, length=-1):
                data = reader.read(length)
                self.length += len(data)
                owner.need(self.length <= size, 'native-elicitation-module')
                self.parts.append(data)
                return data
            def observation(self):
                observation = reader.observation()
                owner.need(self.length == size, 'native-elicitation-module')
                owner.record(b''.join(self.parts))
                return observation
        return Captured()

    def verify(self):
        if not self.enabled:
            return
        # Every shipped app archive is scanned independently (Windows: installer
        # and ZIP; Mac: the ZIP). Do not accept a missing or extra module.
        self.need(self.handler is not None and self.copies == self.archives == self.expected_copies, 'native-elicitation-module')
        env = {key: os.environ[key] for key in ('PATH', 'SystemRoot', 'TEMP', 'TMP', 'TMPDIR', 'LANG', 'LC_ALL',
               'AGLIT_NATIVE_ELICITATION_TYPESCRIPT') if key in os.environ}
        node = shutil.which('node')
        self.need(node is not None, 'native-elicitation-verifier')
        verifier = pathlib.Path(__file__).with_name('verify-native-elicitation.cjs')
        try:
            result = subprocess.run([node, '--max-old-space-size=128', str(verifier)], input=self.handler, env=env,
                                    stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=15)
            self.need(result.returncode == 0 and 0 < len(result.stdout) <= 32768, 'native-elicitation-contract')
            report = json.loads(result.stdout)
            digest = hashlib.sha256(self.handler).hexdigest()
            self.need(isinstance(report, dict) and set(report) == {'kind', 'handlerSha256', 'checks', 'failures'} and
                      report['kind'] == 'native-elicitation-contract-v1' and report['handlerSha256'] == digest and
                      isinstance(report['checks'], list) and len(report['checks']) == 27 and
                      all(isinstance(case, str) and 0 < len(case) <= 128 for case in report['checks']) and
                      report['failures'] == [], 'native-elicitation-contract')
            self.observation = {'sourceCommit': self.source, 'handlerSha256': digest, 'cases': len(report['checks'])}
        except (OSError, subprocess.TimeoutExpired, ValueError, TypeError):
            self.need(False, 'native-elicitation-contract')
