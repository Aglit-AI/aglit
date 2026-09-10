import importlib.util
from pathlib import Path
import subprocess
import unittest
from unittest.mock import Mock

spec = importlib.util.spec_from_file_location("recovery", Path(__file__).with_name("managed-recovery-ssh-command.py"))
recovery = importlib.util.module_from_spec(spec)
spec.loader.exec_module(recovery)


class RecoveryBoundaryTests(unittest.TestCase):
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


if __name__ == "__main__":
    unittest.main()
