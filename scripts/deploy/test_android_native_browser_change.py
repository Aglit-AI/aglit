import importlib.util
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest import mock

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("transition", HERE / "adopt-android-native-browser-change.py")
transition = importlib.util.module_from_spec(spec)
spec.loader.exec_module(transition)
spec = importlib.util.spec_from_file_location("cache", HERE.parent / "mobile/android_native_cache.py")
cache = importlib.util.module_from_spec(spec)
spec.loader.exec_module(cache)


class TransitionTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        base = Path(temporary.name).resolve()
        self.root, self.build, self.ndk = base / "source", base / "build", base / "ndk"
        self.root.mkdir()
        self.build.mkdir()
        self.ndk.mkdir()
        self.files = {
            "scripts/mobile/compiler.py": b"reviewed native compiler",
            "scripts/mobile/android_native_cache.py": b"unchanged cache protocol",
            "scripts/mobile/folder-sync-browser/entry.mjs": b"old browser runtime",
            "packages/mobile-app/native/codex/src/lib.rs": b"unchanged native runtime",
            "packages/runtime-api/provider/codex-release.json": b'{"revision":"pinned"}',
        }
        for name, raw in self.files.items():
            p = self.root / name
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_bytes(raw)
        self.run_git("init", "-q")
        self.run_git("config", "user.email", "fixture@example.invalid")
        self.run_git("config", "user.name", "Fixture")
        self.run_git("add", ".")
        self.run_git("commit", "-qm", "baseline")
        self.baseline = self.run_git("rev-parse", "HEAD").decode().strip()
        self.inputs = transition.git_inputs(self.root, self.baseline)
        archive = base / "vendor.tar.gz"
        archive.write_bytes(b"fixed vendor source")
        self.commands = [["python", "compiler.py", "--release"],
                         ["python", "proxy.py", "--source-archive", str(archive)]]
        self.environment = {"RUSTUP_TOOLCHAIN": "1.95.0"}
        self.tools = {"rust": "1.95.0", "go": "1.26.10", "ndk": "27.1"}
        patched = mock.patch.object(cache, "toolchain_identity", side_effect=lambda *_: self.tools)
        patched.start()
        self.addCleanup(patched.stop)
        for name in cache.outputs("arm64-v8a"):
            p = self.build / name
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_bytes(("completed native output " + name).encode())
        self.old = self.signature(self.inputs)
        cache.store_cache(self.build, "arm64-v8a", self.old,
                          {"kind": "native-commands-completed", "sourceCommit": transition.BASELINE})

    def run_git(self, *args):
        return subprocess.check_output(["git", *args], cwd=self.root, stderr=subprocess.PIPE)

    def signature(self, inputs):
        return transition.signature(cache, inputs, self.build, self.ndk,
                                    self.environment, self.commands)

    def test_reconstruction_matches_the_real_v1_filesystem_signature(self):
        self.assertEqual(self.old, cache.input_signature(
            self.root, self.build, self.ndk, self.environment, self.commands, legacy=True))

    def test_browser_change_is_explicitly_proved_while_original_key_is_preserved(self):
        p = self.root / "scripts/mobile/folder-sync-browser/entry.mjs"
        p.write_bytes(b"new browser runtime")
        self.run_git("add", ".")
        self.run_git("commit", "-qm", "browser-only change")
        target = self.run_git("rev-parse", "HEAD").decode().strip()
        after = transition.git_inputs(self.root, target)
        self.assertEqual([v["path"] for v in transition.changed_browser_inputs(self.inputs, after)],
                         ["scripts/mobile/folder-sync-browser/entry.mjs"])
        self.assertNotEqual(self.old, self.signature(after))
        original = transition.original_record(cache, self.build, "arm64-v8a",
                                              target, self.old, self.signature(after))
        self.assertFalse(original["adopted"])
        self.assertTrue(cache.load_cache(self.build, "arm64-v8a", self.old))

    def test_native_source_or_unreviewed_input_changes_are_rejected(self):
        for name in ["packages/mobile-app/native/codex/src/lib.rs",
                     "scripts/mobile/compiler.py", "scripts/mobile/new-compiler-helper.py"]:
            with self.subTest(name=name):
                after = {**self.inputs, name: {"bytes": 1, "sha256": "a" * 64}}
                with self.assertRaisesRegex(ValueError, "native compiler inputs differ"):
                    transition.changed_browser_inputs(self.inputs, after)

    def test_unchanged_inputs_do_not_receive_a_transition(self):
        with self.assertRaises(ValueError):
            transition.changed_browser_inputs(self.inputs, self.inputs)

    def test_compiler_flags_tools_and_vendor_changes_cannot_reuse_original_proof(self):
        for change in ["flags", "tools", "vendor"]:
            with self.subTest(change=change):
                old_env, old_tools = dict(self.environment), dict(self.tools)
                archive = Path(self.commands[1][-1])
                raw = archive.read_bytes()
                if change == "flags":
                    self.environment["RUSTFLAGS"] = "-C target-feature=changed"
                elif change == "tools":
                    self.tools["rust"] = "another compiler"
                else:
                    archive.write_bytes(b"different vendor source")
                changed_key = self.signature(self.inputs)
                self.assertNotEqual(self.old, changed_key)
                with self.assertRaisesRegex(ValueError, "baseline compilation proof"):
                    transition.original_record(cache, self.build, "arm64-v8a",
                                               "a" * 40, changed_key, "b" * 64)
                self.environment, self.tools = old_env, old_tools
                archive.write_bytes(raw)

    def test_store_token_refresh_is_not_a_compiler_input(self):
        self.environment["GOOGLE_PLAY_ACCESS_TOKEN"] = "fixture-only"
        self.assertEqual(self.old, self.signature(self.inputs))

    def test_modified_output_or_unconfirmed_original_provenance_is_rejected(self):
        p = self.build / cache.outputs("arm64-v8a")[0]
        raw = p.read_bytes()
        p.write_bytes(b"modified output")
        with self.assertRaisesRegex(ValueError, "native output differs"):
            transition.original_record(cache, self.build, "arm64-v8a", "a" * 40,
                                       self.old, "b" * 64)
        p.write_bytes(raw)
        cache.store_cache(self.build, "arm64-v8a", self.old,
                          {"kind": "unconfirmed", "sourceCommit": transition.BASELINE})
        with self.assertRaisesRegex(ValueError, "baseline compilation proof"):
            transition.original_record(cache, self.build, "arm64-v8a", "a" * 40,
                                       self.old, "b" * 64)

    def test_resume_requires_unchanged_archived_original_and_same_target(self):
        original_path = cache.cache_file(self.build, "arm64-v8a")
        original_raw = original_path.read_bytes()
        original_sha = transition.sha(original_raw)
        directory = original_path.parent / "browser-transitions-v1"
        transition.directory(directory)
        archive = directory / (original_sha + ".json")
        transition.exclusive(archive, original_raw)
        next_key, target = "b" * 64, "a" * 40
        cache.store_cache(self.build, "arm64-v8a", next_key, {
            "kind": transition.KIND, "sourceCommit": transition.BASELINE,
            "admittedSource": target, "previousRecordSha256": original_sha,
            "planSha256": "c" * 64,
        })
        result = transition.original_record(cache, self.build, "arm64-v8a",
                                            target, self.old, next_key)
        self.assertTrue(result["adopted"])
        self.assertEqual(result["originalRaw"], original_raw)
        with self.assertRaisesRegex(ValueError, "another source or output"):
            transition.original_record(cache, self.build, "arm64-v8a", "d" * 40,
                                       self.old, next_key)
        archive.write_bytes(b"tampered archive")
        with self.assertRaisesRegex(ValueError, "archive differs"):
            transition.original_record(cache, self.build, "arm64-v8a", target,
                                       self.old, next_key)


if __name__ == "__main__":
    unittest.main()
