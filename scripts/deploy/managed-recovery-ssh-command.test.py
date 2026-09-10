import importlib.util
from pathlib import Path
import subprocess
import unittest
from unittest.mock import Mock, patch
import hashlib

spec = importlib.util.spec_from_file_location("recovery", Path(__file__).with_name("managed-recovery-ssh-command.py"))
recovery = importlib.util.module_from_spec(spec)
spec.loader.exec_module(recovery)


class RecoveryBoundaryTests(unittest.TestCase):
    def test_forward_grant_verifies_actual_runtime_before_actions(self):
        grant = {"targetDeviceId": "9ebc83c5d85d7b0e", "managerDeviceId": "17c125cde5b5f413",
                 "transport": "host-forward", "runtimeKeyPath": str(Path.home() / "Library/Application Support/Aglit AI/app-rsa-key.pem"),
                 "publicKeyFingerprint": hashlib.sha256(b"verified-public-key").hexdigest()}
        with patch.object(recovery.subprocess, "run", return_value=subprocess.CompletedProcess([], 0, b"verified-public-key", b"")):
            recovery.verify_grant(grant)
            for changed in [{}, {**grant, "revoked": True}, {**grant, "targetDeviceId": grant["managerDeviceId"]},
                            {**grant, "runtimeKeyPath": "/tmp/key.pem"}, {**grant, "publicKeyFingerprint": "wrong"}]:
                with self.assertRaises(ValueError):
                    recovery.verify_grant(changed)

    def test_unknown_shell_and_arguments_never_execute(self):
        runner = Mock()
        for action in ["", "sh", "disk; touch /tmp/pwned", "disk ", "health\nwhoami", "scp -t file", "processes --all"]:
            result, code = recovery.execute(action, runner)
            self.assertEqual(code, 126)
            self.assertFalse(result["success"])
        runner.assert_not_called()

    def test_fixed_diagnostic_argv_has_no_shell_or_inherited_env(self):
        runner = Mock(return_value=subprocess.CompletedProcess([], 0, "disk snapshot", ""))
        result, code = recovery.execute("disk", runner)
        self.assertEqual(code, 0)
        self.assertTrue(result["success"])
        argv, kwargs = runner.call_args
        self.assertEqual(argv[0], ["/bin/df", "-h", "/"])
        self.assertNotIn("shell", kwargs)
        self.assertEqual(set(kwargs["env"]), {"PATH", "LC_ALL"})
        self.assertEqual(kwargs["timeout"], 15)

    def test_timeout_cannot_claim_success(self):
        runner = Mock(side_effect=subprocess.TimeoutExpired("df", 15))
        result, code = recovery.execute("disk", runner)
        self.assertEqual(code, 1)
        self.assertFalse(result["success"])

    def test_processes_are_bounded_and_largest_first(self):
        output = "PID PPID USER STARTED RSS CPU COMM\n" + "\n".join(
            f"{i} 1 admin Wed Sep 9 12:00:00 2026 {i * 10} 0.0 /usr/bin/node" for i in range(50))
        runner = Mock(return_value=subprocess.CompletedProcess([], 0, output, ""))
        result, code = recovery.execute("processes", runner)
        self.assertEqual(code, 0)
        lines = result["diagnostics"]["processes"][0]["output"].splitlines()
        self.assertEqual(len(lines), 41)
        self.assertTrue(lines[1].startswith("49 "))
        self.assertEqual(runner.call_args.args[0][-1], "pid,ppid,user,lstart,rss,pcpu,comm")

    def test_repair_requires_explicit_grant_and_exact_argv(self):
        for grant in [{}, {"allowRepair": False}, {"allowRepair": True, "revoked": True}]:
            with self.assertRaises(ValueError):
                recovery.repair_argv('exec ["/usr/bin/true"]', grant)
        for action in ['exec "sh"', 'exec []', 'exec ["sh"]', 'exec [1]', 'exec {"argv":[]}']:
            with self.assertRaises((ValueError, TypeError)):
                recovery.repair_argv(action, {"allowRepair": True})
        self.assertEqual(recovery.repair_argv('exec ["/bin/kill","-TERM","123"]', {"allowRepair": True}),
                         ["/bin/kill", "-TERM", "123"])

    def test_real_granted_command_runs_and_nonzero_is_failure(self):
        result, code = recovery.repair('exec ["/usr/bin/true"]', {"allowRepair": True})
        self.assertTrue(result["success"])
        self.assertEqual(code, 0)
        result, code = recovery.repair('exec ["/usr/bin/false"]', {"allowRepair": True})
        self.assertFalse(result["success"])
        self.assertNotEqual(code, 0)


if __name__ == "__main__":
    unittest.main()
