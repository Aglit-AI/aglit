#!/usr/bin/env python3
"""One-time, offline field rename for an existing source-development profile."""
import argparse
import json
import os
from pathlib import Path
import sqlite3
import subprocess

ROOT = Path(__file__).resolve().parents[2]
OLD_KEYS = ("agentId", "AgentId", "agent_id", "AGENT_ID")


def field_name(key):
    return key.replace("agentId", "employeeId").replace("AgentId", "EmployeeId").replace(
        "agent_id", "employee_id"
    ).replace("AGENT_ID", "EMPLOYEE_ID").replace(
        "employeeEmployeeId", "employeeId"
    ).replace("employee_employee_id", "employee_id")


def identity_map(value, result):
    if isinstance(value, list):
        for item in value:
            identity_map(item, result)
    elif isinstance(value, dict):
        if isinstance(value.get("employeeId"), str) and isinstance(value.get("agentId"), str):
            old, current = value["employeeId"], value["agentId"]
            if old in result and result[old] != current:
                raise ValueError("Conflicting stored employee identity mapping")
            result[old] = current
        for item in value.values():
            identity_map(item, result)


def rename(value, identities):
    if isinstance(value, list):
        return [rename(item, identities) for item in value]
    if not isinstance(value, dict):
        return value
    result = {}
    # A former agent field is authoritative when an old employee field collides.
    entries = sorted(value.items(), key=lambda pair: any(key in pair[0] for key in OLD_KEYS))
    for key, item in entries:
        name = field_name(key)
        updated = rename(item, identities)
        if name in ("employeeId", "managerEmployeeId", "targetEmployeeId") and isinstance(updated, str):
            updated = identities.get(updated, updated)
        result[name] = updated
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--profile", required=True, type=Path)
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()
    profile = args.profile.resolve(strict=True)
    receipt = json.loads((profile.parent / "installation.json").read_text())
    if receipt.get("sourceRoot") != str(ROOT) or profile.name != "profile":
        raise ValueError("Original source-development profile required")
    database = profile / "storage-v2.sqlite"
    if args.apply:
        opened = subprocess.run(
            ["/usr/sbin/lsof", "-t", str(database)], capture_output=True, text=True
        )
        if opened.stdout.strip():
            raise ValueError("Stop the original runtime before migrating its database")
    connection = sqlite3.connect(str(database), timeout=5)
    rows = connection.execute(
        """SELECT namespace,key,value FROM storage_entries WHERE deleted=0
        AND (value LIKE '%"agentId"%' OR value LIKE '%"agent_id"%'
        OR value LIKE '%"AgentId"%' OR value LIKE '%"managerAgentId"%'
        OR value LIKE '%"employeeAgentId"%') LIMIT 10001"""
    ).fetchall()
    if len(rows) > 10000:
        raise ValueError("Development profile exceeds bounded migration scope")
    documents = [(namespace, key, json.loads(value)) for namespace, key, value in rows]
    files = []
    for folder in ("agents", "sessions"):
        base = profile / folder
        if not base.exists():
            continue
        for directory, children, names in os.walk(base, followlinks=False):
            location = Path(directory)
            children[:] = [name for name in children if not (location / name).is_symlink()]
            if len(location.relative_to(base).parts) >= 5:
                children[:] = []
            for name in names:
                path = location / name
                if path.suffix != ".json" or path.is_symlink() or path.stat().st_size > 8 * 1024 * 1024:
                    continue
                text = path.read_text()
                if not any('"' + key in text for key in OLD_KEYS):
                    continue
                files.append((path, json.loads(text), path.stat().st_mode & 0o777))
                if len(files) > 5000:
                    raise ValueError("Session migration exceeds bounded scope")
    identities = {}
    for _, _, value in documents:
        identity_map(value, identities)
    for _, value, _ in files:
        identity_map(value, identities)
    updates = [(namespace, key, rename(value, identities)) for namespace, key, value in documents]
    file_updates = [(path, rename(value, identities), mode) for path, value, mode in files]
    columns = []
    for (table,) in connection.execute("SELECT name FROM sqlite_master WHERE type='table'"):
        if not table.replace("_", "").isalnum():
            raise ValueError("Unexpected development database table")
        for column in connection.execute('PRAGMA table_info("' + table + '")'):
            name = column[1]
            if field_name(name) != name:
                columns.append((table, name, field_name(name)))
    if args.apply:
        with connection:
            for table, old, new in columns:
                connection.execute(
                    'ALTER TABLE "' + table + '" RENAME COLUMN "' + old + '" TO "' + new + '"'
                )
            for namespace, key, value in updates:
                connection.execute(
                    "UPDATE storage_entries SET value=? WHERE namespace=? AND key=?",
                    (json.dumps(value, separators=(",", ":")), namespace, key),
                )
        for path, value, mode in file_updates:
            temporary = path.with_name(path.name + ".employee-contract-next")
            descriptor = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL, mode)
            try:
                with os.fdopen(descriptor, "w") as output:
                    json.dump(value, output, separators=(",", ":"))
                    output.flush()
                    os.fsync(output.fileno())
                os.replace(temporary, path)
            finally:
                temporary.unlink(missing_ok=True)
    connection.close()
    print(json.dumps({"applied": args.apply, "databaseRows": len(updates),
                      "sessionFiles": len(file_updates), "columns": len(columns)}))


if __name__ == "__main__":
    main()
