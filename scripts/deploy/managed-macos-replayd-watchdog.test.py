import importlib.util
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace

MODULE_PATH = Path(__file__).with_name("managed-macos-replayd-watchdog.py")
spec = importlib.util.spec_from_file_location("replayd_watchdog", MODULE_PATH)
watchdog = importlib.util.module_from_spec(spec)
spec.loader.exec_module(watchdog)


class ReplaydWatchdogTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        root = Path(self.temp.name)
        self.capture = root / "screen-capture-helper.log"
        self.publisher = root / "managed-startup.out.log"
        self.state = root / "state.json"
        self.calls = []
        self.capture.write_text("SingleFrameCapture total took 6500ms\n" * 10)
        self.publisher.write_text(
            '[PersistentDesktopPublisher] publisher-state {"state":"closed"}\n'
        )

    def run_check(self, now=10000):
        def runner(args, **kwargs):
            self.calls.append(args)
            return SimpleNamespace(returncode=0, stderr="")

        return watchdog.check_once(
            self.capture, self.publisher, self.state, now=now, runner=runner
        )

    def test_ignores_historical_samples_and_restarts_after_three_new_slow_captures(self):
        self.assertEqual(self.run_check(), "no recovery needed")
        self.assertEqual(self.calls, [])
        self.capture.write_text(self.capture.read_text() + "SingleFrameCapture total took 5100ms\n" * 3)
        self.assertIn("restarted replayd", self.run_check())
        self.assertEqual(
            self.calls,
            [["/bin/launchctl", "kickstart", "-k", f"gui/{watchdog.os.getuid()}/com.apple.replayd"]],
        )
        self.capture.write_text(self.capture.read_text() + "SingleFrameCapture total took 5200ms\n" * 3)
        self.assertEqual(self.run_check(now=10060), "recovery cooling down")
        self.assertEqual(len(self.calls), 1)

    def test_waits_for_publisher_to_close_then_recovers(self):
        self.run_check()
        self.publisher.write_text('[PersistentDesktopPublisher] publisher-state {"state":"ready"}\n')
        self.capture.write_text(self.capture.read_text() + "SingleFrameCapture total took 6000ms\n" * 3)
        self.assertIn("waiting for publisher", self.run_check())
        self.assertEqual(self.calls, [])
        self.publisher.write_text(
            self.publisher.read_text()
            + '[PersistentDesktopPublisher] publisher-state {"state":"closed"}\n'
        )
        self.assertIn("restarted replayd", self.run_check())
        self.assertEqual(len(self.calls), 1)

    def test_missing_or_active_publisher_never_triggers_restart(self):
        self.run_check()
        self.publisher.unlink()
        self.capture.write_text(self.capture.read_text() + "SingleFrameCapture total took 6000ms\n" * 3)
        self.assertIn("waiting for publisher", self.run_check())
        self.assertEqual(self.calls, [])
        self.publisher.write_text(
            '[PersistentDesktopPublisher] publisher-state {"state":"closed"}\n'
            '[PersistentDesktopPublisher] publisher-bootstrap-started {}\n'
        )
        self.assertIn("waiting for publisher", self.run_check())
        self.assertEqual(self.calls, [])

    def test_fast_capture_breaks_slow_streak(self):
        self.run_check()
        self.capture.write_text(
            self.capture.read_text()
            + "SingleFrameCapture total took 6000ms\n" * 2
            + "SingleFrameCapture total took 1100ms\n"
            + "SingleFrameCapture total took 6000ms\n"
        )
        self.assertEqual(self.run_check(), "no recovery needed")
        self.assertEqual(self.calls, [])


if __name__ == "__main__":
    unittest.main()
