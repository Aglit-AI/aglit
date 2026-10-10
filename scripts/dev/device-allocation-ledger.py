#!/usr/bin/env python3
"""Bounded, provenance-scoped measurements. Never deletes measured content."""
import argparse
import json
import os
from pathlib import Path
import subprocess
import tempfile
import time


def measure_scope(label, path, timeout=3):
    resolved = Path(path).resolve(strict=True)
    result = {"label": label, "path": str(resolved)}
    if resolved in (Path('/'), Path.home().resolve()):
        raise ValueError("Whole disk/home scans are not permitted")
    try:
        measured = subprocess.run(
            ["du", "-sk", str(resolved)], capture_output=True, text=True,
            timeout=timeout, check=True,
        )
        result.update(status="measured", allocatedBytes=int(measured.stdout.split()[0]) * 1024)
        if resolved.is_file():
            result["apparentBytes"] = resolved.stat().st_size
    except subprocess.TimeoutExpired:
        result.update(status="unknown", reason="measurement_timeout")
    except (subprocess.CalledProcessError, ValueError, OSError):
        result.update(status="unknown", reason="measurement_failed")
    return result


def compare(previous, current):
    if not previous.get("volumeIdentity") or previous.get("volumeIdentity") != current.get("volumeIdentity"):
        return {"status": "unknown", "reason": "volume_identity_missing_or_changed"}
    if previous.get("deviceScope") != current.get("deviceScope"):
        return {"status": "unknown", "reason": "device_scope_changed"}
    seconds = current["observedAt"] - previous["observedAt"]
    if seconds <= 0:
        return {"status": "unknown", "reason": "nonpositive_sample_interval"}
    old = {(row["label"], row["path"]): row for row in previous["scopes"]}
    changes = []
    for row in current["scopes"]:
        prior = old.get((row["label"], row["path"]))
        if row.get("status") != "measured" or not prior or prior.get("status") != "measured":
            continue
        delta = row["allocatedBytes"] - prior["allocatedBytes"]
        changes.append({"label": row["label"], "path": row["path"], "allocatedDeltaBytes": delta,
                        "observedBytesPerSecond": delta / seconds})
    return {"status": "compared", "intervalSeconds": seconds,
            "freeDeltaBytes": current["freeBytes"] - previous["freeBytes"],
            "scopeChanges": sorted(changes, key=lambda row: row["allocatedDeltaBytes"], reverse=True),
            "attribution": "partial_nonadditive; APFS clones, overlapping scopes and concurrent writes prevent exact reconciliation"}


def record(ledger, scopes, probe, device_scope=None):
    if len(scopes) > 8:
        raise ValueError("Measure at most eight known scopes per pass")
    for label, path in scopes:
        if not label or len(label) > 80 or not Path(path).is_absolute():
            raise ValueError("Each scope needs a short label and absolute path")
        resolved = Path(path).resolve()
        if resolved in (Path('/'), Path.home().resolve()):
            raise ValueError("Whole disk/home scans are not permitted")
    ledger = Path(ledger)
    if not ledger.is_absolute():
        raise ValueError("Ledger must be an absolute runtime/session path outside Git")
    ledger = ledger.resolve()
    if any((parent / '.git').exists() for parent in ledger.parents):
        raise ValueError("Keep allocation history outside source checkouts")
    # Bound retained data, and never silently replace a foreign/corrupt file.
    previous = []
    if ledger.exists():
        if ledger.stat().st_size > 1024 * 1024:
            raise ValueError("Existing ledger exceeds bounded size; preserve it for inspection")
        saved = json.loads(ledger.read_text())
        if saved.get("schemaVersion") != 1 or not isinstance(saved.get("samples"), list):
            raise ValueError("Existing file is not this allocation ledger")
        previous = saved["samples"]
    resolved_probe = Path(probe).resolve(strict=True)
    volume = os.statvfs(resolved_probe)
    # st_dev is stable for comparisons on this host. A device scope prevents
    # copied ledgers from comparing unrelated hosts that reuse that number.
    volume_identity = {"host": os.uname().nodename, "stDev": resolved_probe.stat().st_dev}
    current = {"observedAt": time.time(), "freeBytes": volume.f_bavail * volume.f_frsize,
               "probe": str(resolved_probe), "volumeIdentity": volume_identity,
               "deviceScope": device_scope, "scopes": []}
    for label, path in scopes:
        try:
            current["scopes"].append(measure_scope(label, path))
        except FileNotFoundError:
            current["scopes"].append({"label": label, "path": str(Path(path).absolute()),
                                      "status": "unknown", "reason": "path_absent"})
        except OSError:
            current["scopes"].append({"label": label, "path": str(Path(path).absolute()),
                                      "status": "unknown", "reason": "path_unavailable"})
    if previous:
        current["comparison"] = compare(previous[-1], current)
    payload = {"schemaVersion": 1, "samples": (previous + [current])[-32:]}
    encoded = json.dumps(payload, indent=2)
    if len(encoded.encode()) > 1024 * 1024:
        raise ValueError("Bounded ledger exceeds size limit")
    ledger.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(mode="w", dir=ledger.parent, prefix="allocation-", delete=False) as temp:
        temp.write(encoded + "\n")
        temporary = temp.name
    os.replace(temporary, ledger)
    return current


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--ledger", required=True)
    parser.add_argument("--probe", required=True, help="Existing path on the measured filesystem")
    parser.add_argument("--device-scope", help="Owning registered device identifier, when available")
    parser.add_argument("--scope", action="append", default=[], help="Known provenance label=absolute-path; maximum eight")
    args = parser.parse_args()
    if len(args.scope) > 8:
        parser.error("Measure at most eight known scopes per pass")
    scopes = []
    for scope in args.scope:
        label, separator, path = scope.partition("=")
        if not separator or not label or len(label) > 80 or not Path(path).is_absolute():
            parser.error("Each scope needs a short label=absolute-path")
        if Path(path) == Path('/') or Path(path) == Path.home():
            parser.error("Whole disk/home scans are not permitted")
        scopes.append((label, path))
    print(json.dumps(record(args.ledger, scopes, args.probe, args.device_scope), indent=2))


if __name__ == "__main__":
    main()