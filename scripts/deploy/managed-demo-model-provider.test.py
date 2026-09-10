import base64
import importlib.util
from pathlib import Path
import plistlib
import re
import tempfile
import unittest
from unittest.mock import Mock

SPEC = importlib.util.spec_from_file_location('demo_model', Path(__file__).with_name('managed-demo-model-provider.py'))
MODULE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(MODULE)


class DemoModelProviderTest(unittest.TestCase):
    def test_removes_only_stale_proxy_configuration_without_restarting_processes(self):
        with tempfile.TemporaryDirectory() as directory:
            home = Path(directory)
            plist = home / 'Library/LaunchAgents/ai.aglit.desktop.managed.plist'
            plist.parent.mkdir(parents=True)
            plist.write_bytes(plistlib.dumps({'Label': 'ai.aglit.desktop.managed', 'EnvironmentVariables': {
                'AGLIT_PROXY_DUMMY_TOKEN': 'old', 'AGLIT_LOCAL_MODEL_PROXY_BASE_URL': 'http://127.0.0.1:49281',
                'AGLIT_MANAGED_DEVICE_ID': 'preserve', 'OTHER_AUTH': 'preserve'}}))
            run = Mock()
            result = MODULE.clear_demo_proxy_overrides(home, run)
            self.assertFalse(result['runningProcessesRestarted'])
            self.assertEqual(plistlib.loads(plist.read_bytes())['EnvironmentVariables'], {
                'AGLIT_MANAGED_DEVICE_ID': 'preserve', 'OTHER_AUTH': 'preserve'})
            self.assertEqual([call.args[0][1] for call in run.call_args_list], ['unsetenv', 'unsetenv'])

    def test_both_deploy_adapters_deny_demo_and_unknown_proxy_but_preserve_explicit_engineering(self):
        source = Path(__file__).with_name('deploy-remote-mac-app.sh').read_text()
        functions = re.findall(r'^def guest_model_proxy_env\(.*?(?=^def )', source, re.MULTILINE | re.DOTALL)
        self.assertEqual(len(functions), 2)
        for function in functions:
            namespace = {'guest_targets': [{'vmName': 'demo', 'sourceAccess': 'demo-only'}, {'vmName': 'engineer'}],
                         'os': Mock(environ={key: 'explicit' for key in MODULE.PROXY_KEYS})}
            exec(function, namespace)
            self.assertEqual(namespace['guest_model_proxy_env']('demo'), dict.fromkeys(MODULE.PROXY_KEYS, ''))
            self.assertEqual(namespace['guest_model_proxy_env']('unknown'), dict.fromkeys(MODULE.PROXY_KEYS, ''))
            self.assertEqual(namespace['guest_model_proxy_env']('engineer'), dict.fromkeys(MODULE.PROXY_KEYS, 'explicit'))
        self.assertNotIn("os.environ.get('AGLIT_PROXY_DUMMY_TOKEN', 'local-signed-proxy')", source)
        self.assertNotIn("'http://127.0.0.1:49281/backend-api/codex'", source)

    def test_demo_bootstrap_skips_proxy_payload_and_agent_overrides_select_public_provider(self):
        source = Path(__file__).with_name('bootstrap-remote-mac-vm.sh').read_text()
        function = re.search(r'^def install_guest_codex_proxy\(.*?(?=^def )', source, re.MULTILINE | re.DOTALL).group()
        namespace = {}
        exec(function, namespace)
        namespace['install_guest_codex_proxy']({'sourceAccess': 'demo-only'})
        content = (Path(__file__).parents[2] / 'packages/aglit-workspace/src/agents/demo-team-content.ts').read_text()
        self.assertEqual(content.count("providerSettings: { chatProvider: 'aglit', chatModel: 'smart-auto' }"), 2)


if __name__ == '__main__':
    unittest.main()
