import pathlib
import re
import shlex
import unittest
from unittest.mock import Mock

SOURCE = pathlib.Path(__file__).with_name('deploy-remote-mac-app.sh').read_text()
HELPERS = re.findall(r'(def verify_staged_app_bundle\(.*?)(?=def prune_guest_deploy_cache)', SOURCE, re.S)


class StageVerificationTests(unittest.TestCase):
    def test_sealed_bundle_gets_signature_budget(self):
        self.check_budget(False, 600)

    def test_already_verified_guest_signed_bundle_keeps_metadata_budget(self):
        self.check_budget(True, 30)

    def check_budget(self, sign, timeout):
        self.assertEqual(len(HELPERS), 2)
        for helper in HELPERS:
            transport = Mock()
            namespace = dict(tart_shell=transport, q=shlex.quote,
                             sign_staged_app=sign, GUEST_SIGN_TIMEOUT_SECONDS=600)
            exec(helper, namespace)
            verify = namespace['verify_staged_app_bundle']
            verify('exact-guest', '/candidate/Aglit AI.app')
            self.assertEqual(transport.call_args.kwargs['timeout'], timeout)
            self.assertIn('codesign --verify --deep --strict', transport.call_args.args[1])
            transport.side_effect = RuntimeError('invalid seal')
            with self.assertRaisesRegex(RuntimeError, 'invalid seal'):
                verify('exact-guest', '/candidate/Aglit AI.app')


if __name__ == '__main__':
    unittest.main()
