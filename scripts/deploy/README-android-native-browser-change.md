# Original Android browser-only cache transition

This explicit operator command preserves the completed four-ABI compilation from source 7a832d0d24888a3348903e51ae25066e0848aac8 when the only changed native-cache inputs are the six listed folder-sync browser files. The reviewed baseline's Python/Rust/Go consumers do not read those browser inputs. Every other input, compiler command, toolchain binary/version, Cargo lock, vendor archive and compiler environment must reconstruct the exact original v1 key.

Run on the original Mike production Mac, from the normal receipt-bound Android source after it advances to the selected integrated commit:

    python3 scripts/deploy/adopt-android-native-browser-change.py --build-dir <original-native-cache> --ndk <original-ndk> --target-source <commit>

Inspect the dry-run's plan hash, then apply that exact plan with the same interpreter, environment and arguments:

    python3 scripts/deploy/adopt-android-native-browser-change.py --build-dir <original-native-cache> --ndk <original-ndk> --target-source <commit> --apply --expected-plan <hash>

The native build lock excludes native writers. All original output hashes must match. Original private cache records are archived before any key changes; new records identify verified compiler-input equivalence and retain the original compilation source. A partial application can resume only with the same target, unchanged archived originals and the exact same plan. Another target or any compiler-input change is refused. No files are pruned and no compiler completion is invented.

Then run the ordinary cache-only Android native validation and the normal admitted package build. The Java/JavaScript candidate must still be compiled, signed, scanned and uploaded normally. This command grants no Store submission, release acceptance or source-retirement authority. Preserve superseded signed bundles, provider checkpoints and original receipts through a separate explicit operator archive.
