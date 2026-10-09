import base64
import json
import shlex
import unittest
from unittest.mock import patch

import managed_recovery_operator as operator


class OperatorBootstrapTests(unittest.TestCase):
    device = {'rolloutHostDns': 'milly.example', 'vmName': 'milly-recovery',
              'deviceIdentity': {'publicKeyFingerprint': 'expected-identity'}}
    key = 'ssh-ed25519 AAAA owning-host'

    def test_explicit_host_key_does_not_read_controller_key(self):
        with patch.object(operator.Path, 'home', side_effect=AssertionError('controller key read')), \
                patch.object(operator, 'run', side_effect=[
                    '/opt/homebrew/bin/tart', '{"success":true}']) as transport:
            self.assertTrue(operator.bootstrap_operator_ssh(
                self.device, 'aglit@milly.example', 'admin', public_key=self.key)['success'])
        command = shlex.split(transport.call_args_list[1].args[0][-1])
        self.assertEqual(command[2], 'milly-recovery')
        config = json.loads(base64.b64decode(command[-1]))
        self.assertEqual(config, {'fingerprint': 'expected-identity',
                                 'runtimeUser': 'admin', 'publicKey': self.key})

    def test_wrong_physical_host_is_rejected_before_transport(self):
        with patch.object(operator, 'run') as transport:
            with self.assertRaises(ValueError):
                operator.bootstrap_operator_ssh(
                    self.device, 'aglit@miki.example', 'admin', public_key=self.key)
            transport.assert_not_called()

    def test_multiline_key_is_rejected_before_transport(self):
        with patch.object(operator, 'run') as transport:
            with self.assertRaises(ValueError):
                operator.bootstrap_operator_ssh(
                    self.device, 'aglit@milly.example', 'admin', public_key=self.key + '\nother-key')
            transport.assert_not_called()


if __name__ == '__main__':
    unittest.main()
