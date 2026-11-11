import importlib.util
import json
import pathlib
import shutil
import tempfile
import unittest
from unittest import mock

import android_native_cache as cache

archive_spec = importlib.util.spec_from_file_location(
    "android_native_archives", pathlib.Path(__file__).with_name("android-native-archives.py")
)
archives = importlib.util.module_from_spec(archive_spec)
archive_spec.loader.exec_module(archives)


class NativeCacheTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        base = pathlib.Path(self.temporary.name).resolve()
        self.root, self.build, self.ndk = base / "source", base / "build", base / "ndk"
        self.build.mkdir()
        self.ndk.mkdir()
        for name in cache.ANDROID_BUILD_INPUTS:
            source = self.root / name
            source.parent.mkdir(parents=True, exist_ok=True)
            source.write_text("original input " + name)
        self.source = self.root / "scripts/mobile/build-codex-embed.py"
        native = self.root / "packages/mobile-app/native/codex/src/lib.rs"
        native.parent.mkdir(parents=True)
        native.write_text("original native implementation")
        release = self.root / "packages/runtime-api/provider/codex-release.json"
        release.parent.mkdir(parents=True)
        release.write_text('{"revision":"pinned","version":"0.166.0"}')
        archive = base / "vendor.tar.gz"
        archive.write_bytes(b"original pinned vendor source")
        self.commands = [["python", "compiler.py", "--release"],
                         ["python", "proxy.py", "--source-archive", str(archive)]]
        self.environment = {"RUSTUP_TOOLCHAIN": "1.95.0"}
        self.toolchain = {"rust": "1.95.0", "ndk": "27.1", "go": "1.26.10"}
        patch = mock.patch.object(cache, "toolchain_identity", side_effect=lambda *_: self.toolchain)
        patch.start()
        self.addCleanup(patch.stop)
        for name in cache.outputs("arm64-v8a"):
            path = self.build / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(("completed native output " + name).encode())

    def key(self):
        return cache.input_signature(self.root, self.build, self.ndk, self.environment, self.commands)

    def seed(self):
        signature = self.key()
        cache.store_cache(self.build, "arm64-v8a", signature, {"kind": "test-native-command-completed"})
        return signature

    def test_completed_outputs_reuse_and_preserve_provenance(self):
        signature = self.seed()
        self.assertTrue(cache.load_cache(self.build, "arm64-v8a", signature))
        record = json.loads(cache.cache_file(self.build, "arm64-v8a").read_text())
        self.assertEqual(record["provenance"]["kind"], "test-native-command-completed")

    def test_kotlin_only_change_preserves_native_key(self):
        signature = self.seed()
        kotlin = self.root / "packages/mobile-app/android/Owner.kt"
        kotlin.parent.mkdir(parents=True)
        kotlin.write_text("corrected Kotlin")
        self.assertEqual(signature, self.key())
        self.assertTrue(cache.load_cache(self.build, "arm64-v8a", self.key()))

    def test_browser_and_ios_changes_reuse_native_outputs(self):
        signature = self.seed()
        for name in ("scripts/mobile/folder-sync-browser/entry.mjs",
                     "scripts/mobile/export-staging-ios-file-signed.py"):
            source = self.root / name
            source.parent.mkdir(parents=True, exist_ok=True)
            source.write_text("changed unrelated tool")
        self.assertEqual(signature, self.key())
        self.assertTrue(cache.load_cache(self.build, "arm64-v8a", self.key()))

    def test_identical_frozen_source_roots_reuse_native_outputs(self):
        self.commands[0][1] = str(self.root / "scripts/mobile/build-codex-embed.py")
        self.commands[1][1] = str(self.root / "scripts/mobile/cli-proxy-embed/build.py")
        signature = self.seed()
        previous_legacy = cache.input_signature(
            self.root, self.build, self.ndk, self.environment, self.commands, legacy=True
        )
        next_root = self.root.with_name("next-frozen-source")
        shutil.copytree(self.root, next_root)
        commands = [
            [argv[0], str(next_root / pathlib.Path(argv[1]).relative_to(self.root)), *argv[2:]]
            for argv in self.commands
        ]
        next_key = cache.input_signature(next_root, self.build, self.ndk, self.environment, commands)
        self.assertEqual(signature, next_key)
        self.assertTrue(cache.load_cache(self.build, "arm64-v8a", next_key))
        self.assertNotEqual(previous_legacy, cache.input_signature(
            next_root, self.build, self.ndk, self.environment, commands, legacy=True
        ))
        commands[0][1] = str(self.root / "scripts/mobile/build-codex-embed.py")
        self.assertNotEqual(signature, cache.input_signature(
            next_root, self.build, self.ndk, self.environment, commands
        ))

    def test_codex_memory_patch_input_invalidates_native_outputs(self):
        signature = self.seed()
        (self.root / "scripts/codex/native-memory-service.rs").write_text("changed native patch")
        self.assertNotEqual(signature, self.key())
        self.assertFalse(cache.load_cache(self.build, "arm64-v8a", self.key()))

    def test_native_source_change_invalidates_without_rewriting_record(self):
        signature = self.seed()
        record = cache.cache_file(self.build, "arm64-v8a").read_bytes()
        self.source.write_text("changed compiler")
        self.assertNotEqual(signature, self.key())
        self.assertFalse(cache.load_cache(self.build, "arm64-v8a", self.key()))
        self.assertEqual(record, cache.cache_file(self.build, "arm64-v8a").read_bytes())

    def test_toolchain_flags_and_command_changes_invalidate(self):
        signature = self.seed()
        self.toolchain = {**self.toolchain, "rust": "another compiler"}
        self.assertNotEqual(signature, self.key())
        self.toolchain = {**self.toolchain, "rust": "1.95.0"}
        self.environment["RUSTFLAGS"] = "-C target-feature=another-feature"
        self.assertNotEqual(signature, self.key())
        self.environment.pop("RUSTFLAGS")
        self.commands[0].append("--different-build-mode")
        self.assertNotEqual(signature, self.key())

    def test_store_token_refresh_does_not_recompile_native_code(self):
        signature = self.seed()
        self.environment["GOOGLE_PLAY_ACCESS_TOKEN"] = "test-scoped-token"
        self.assertEqual(signature, self.key())

    def test_modified_or_missing_output_does_not_reuse(self):
        signature = self.seed()
        path = self.build / cache.outputs("arm64-v8a")[0]
        path.write_bytes(b"changed archive")
        self.assertFalse(cache.load_cache(self.build, "arm64-v8a", signature))
        path.unlink()
        self.assertFalse(cache.load_cache(self.build, "arm64-v8a", signature))

    def test_retained_archive_restores_verified_output_after_target_cleanup(self):
        abi = "arm64-v8a"
        signature = self.seed()
        archive = self.build / cache.outputs(abi)[0]
        archives.sync_archive(self.build, abi, restore=False)
        shutil.rmtree(archive.parents[2])
        self.assertFalse(cache.load_cache(self.build, abi, signature))

        archives.sync_archive(self.build, abi, restore=True)
        self.assertTrue(cache.load_cache(self.build, abi, signature))
        self.assertFalse(cache.load_cache(self.build, abi, "other-signature"))

        retained = cache.cache_file(self.build, abi).parent / "archives" / (abi + ".a")
        retained.write_bytes(b"tampered")
        archive.unlink()
        archives.sync_archive(self.build, abi, restore=True)
        self.assertFalse(archive.exists())

    def test_symlink_cannot_supply_native_output(self):
        signature = self.seed()
        path = self.build / cache.outputs("arm64-v8a")[0]
        path.unlink()
        path.symlink_to(self.source)
        with self.assertRaises(ValueError):
            cache.load_cache(self.build, "arm64-v8a", signature)

    def test_private_record_required(self):
        signature = self.seed()
        cache.cache_file(self.build, "arm64-v8a").chmod(0o644)
        with self.assertRaises(ValueError):
            cache.load_cache(self.build, "arm64-v8a", signature)


if __name__ == "__main__":
    unittest.main()
