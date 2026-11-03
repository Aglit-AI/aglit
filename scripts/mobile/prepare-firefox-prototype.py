#!/usr/bin/env python3
"""Prepare a pinned Firefox WebEngine source package; never builds or installs it."""
import argparse
import concurrent.futures
import hashlib
import json
import re
from pathlib import Path
import urllib.request

REVISION = "716a15aaa4435b722e4a7b08aaf49ebf49372cd1"
ROOT = Path(__file__).resolve().parents[2]
API = "https://api.github.com/repos/mozilla-mobile/firefox-ios/"
RAW = f"https://raw.githubusercontent.com/mozilla-mobile/firefox-ios/{REVISION}/"


def fetch(url):
    with urllib.request.urlopen(url, timeout=30) as response:
        return response.read()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    output = args.output.resolve()
    if output == ROOT or ROOT in output.parents:
        parser.error("Generated sources must be outside the checkout")
    output.mkdir(parents=True, exist_ok=True)
    if any(output.iterdir()):
        parser.error("Preserve existing staging; output must be empty")
    tree = json.loads(fetch(API + f"git/trees/{REVISION}?recursive=1"))
    if tree.get("truncated"):
        raise RuntimeError("Upstream source inventory is incomplete")
    selected = [entry for entry in tree["tree"] if entry["type"] == "blob" and (
        entry["path"].startswith(("BrowserKit/Sources/Common/", "BrowserKit/Sources/WebEngine/"))
        or entry["path"] == "LICENSE")]

    def download(entry):
        path = entry["path"]
        content = fetch(RAW + path)
        git_hash = hashlib.sha1(b"blob " + str(len(content)).encode() + b"\0" + content).hexdigest()
        if git_hash != entry["sha"]:
            raise RuntimeError(f"Source hash mismatch: {path}")
        relative = path.removeprefix("BrowserKit/")
        destination = output / relative
        destination.parent.mkdir(parents=True, exist_ok=True)
        destination.write_bytes(content)
        return {"path": relative, "gitBlob": git_hash, "sha256": hashlib.sha256(content).hexdigest()}

    with concurrent.futures.ThreadPoolExecutor(max_workers=3) as pool:
        sources = list(pool.map(download, selected))
    adapter = ROOT / "packages/mobile-app/native/firefox-prototype/AglitFirefoxTab.swift"
    (output / "Sources/WebEngine/AglitFirefoxTab.swift").write_bytes(adapter.read_bytes())
    # Retain only the upstream Common/WebEngine dependency closure. No telemetry
    # client or Firefox service is initialized by the prototype adapter.
    (output / "Package.swift").write_text('''// swift-tools-version: 6.2
import PackageDescription
let package = Package(
    name: "AglitFirefoxPrototype",
    platforms: [.iOS(.v15)],
    products: [.library(name: "WebEngine", targets: ["WebEngine"])],
    dependencies: [
        .package(url: "https://github.com/AliSoftware/Dip.git", exact: "7.1.1"),
        .package(url: "https://github.com/SwiftyBeaver/SwiftyBeaver.git", exact: "2.1.1"),
        .package(name: "sentry-cocoa", path: "Dependencies/Sentry"),
        .package(url: "https://github.com/nbhasin2/GCDWebServer.git", revision: "GCD_REVISION")
    ],
    targets: [
        .target(name: "Common", dependencies: ["Dip", "SwiftyBeaver",
            .product(name: "Sentry-Dynamic", package: "sentry-cocoa")]),
        .target(name: "WebEngine", dependencies: ["Common",
            .product(name: "GCDWebServers", package: "GCDWebServer")])
    ]
)
'''.replace("GCD_REVISION", resolve_gcd_revision()))
    prepare_sentry(output)
    (output / "source-receipt.json").write_text(json.dumps({
        "upstream": "https://github.com/mozilla-mobile/firefox-ios", "revision": REVISION,
        "sources": sources, "adapterSHA256": hashlib.sha256(adapter.read_bytes()).hexdigest(),
        "status": "prepared-not-built", "license": "MPL-2.0"
    }, indent=2) + "\n")
    print(json.dumps({"package": str(output), "revision": REVISION, "sourceFiles": len(sources), "built": False}))


def resolve_gcd_revision():
    resolved = json.loads(fetch(RAW + "BrowserKit/Package.resolved"))
    return next(pin["state"]["revision"] for pin in resolved["pins"] if pin["identity"].lower() == "gcdwebserver")


def prepare_sentry(output):
    # SwiftPM downloads every binary declared by a dependency, including unused
    # variants. Retain only Mozilla's actual Sentry-Dynamic product and checksum.
    resolved = json.loads(fetch(RAW + "BrowserKit/Package.resolved"))
    pin = next(p for p in resolved["pins"] if p["identity"] == "sentry-cocoa")
    base = f'https://raw.githubusercontent.com/getsentry/sentry-cocoa/{pin["state"]["revision"]}/'
    manifest = fetch(base + "Package.swift")
    match = re.search(r'\.binaryTarget\(\s*name: "Sentry-Dynamic",\s*url: "([^"]+)",\s*checksum: "([0-9a-f]{64})"', manifest.decode())
    if not match:
        raise RuntimeError("Review upstream Sentry-Dynamic declaration before preparing")
    url, checksum = match.groups()
    if url != "https://github.com/getsentry/sentry-cocoa/releases/download/9.32.0/Sentry-Dynamic.xcframework.zip":
        raise RuntimeError("Unexpected upstream Sentry artifact")
    dependency = output / "Dependencies/Sentry"
    dependency.mkdir(parents=True, exist_ok=True)
    (dependency / "LICENSE.md").write_bytes(fetch(base + "LICENSE.md"))
    (dependency / "upstream-package.txt").write_bytes(manifest)
    (dependency / "Package.swift").write_text('''// swift-tools-version: 6.2
import PackageDescription
let package = Package(name: "Sentry", platforms: [.iOS(.v15)],
    products: [.library(name: "Sentry-Dynamic", targets: ["Sentry-Dynamic"])],
    targets: [.binaryTarget(name: "Sentry-Dynamic", url: "URL", checksum: "CHECKSUM")])
'''.replace("URL", url).replace("CHECKSUM", checksum))
    (dependency / "source-receipt.json").write_text(json.dumps({
        "revision": pin["state"]["revision"], "upstreamManifestSHA256": hashlib.sha256(manifest).hexdigest(),
        "artifactURL": url, "artifactSHA256": checksum,
        "modification": "Manifest restricted to the required, unchanged Sentry-Dynamic binary product"
    }, indent=2) + "\n")


if __name__ == "__main__":
    main()
