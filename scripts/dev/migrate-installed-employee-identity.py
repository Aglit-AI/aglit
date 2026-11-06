#!/usr/bin/env python3
"""Guarded offline UUID adoption for an original source-development employee.

Dry-run never allocates an identity. Apply requires an explicitly issued UUID,
the original enrolled device ID/fingerprint, and a stopped native profile. Only
the ownership references enumerated below change; provider-native IDs, history
content, signatures, account material and folder-sync state remain untouched.
An interrupted apply resumes with the same immutable identity record.
"""
import argparse
import collections
import contextlib
import datetime
import hashlib
import json
import os
from pathlib import Path
import re
import sqlite3
import stat
import subprocess
import sys
import tempfile

WINDOWS_GUARDS = None
if sys.platform == "win32":
    import importlib.util
    _spec = importlib.util.spec_from_file_location("installed_employee_windows_guards",
        Path(__file__).with_name("installed-employee-windows-guards.py"))
    WINDOWS_GUARDS = importlib.util.module_from_spec(_spec)
    _spec.loader.exec_module(WINDOWS_GUARDS)
else:
    import fcntl

SOURCE_ROOT = Path(__file__).resolve().parents[2]
OLD = "root-agent"
IDENTITY_FILE = "installed-employee-identity.json"
JOURNAL_FILE = "installed-employee-identity-migration.json"
UUID = re.compile(r"^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$")
OWNER_FIELDS = {"employeeId", "employee_id", "chatEmployeeId", "managerEmployeeId", "targetEmployeeId", "primaryAssistantEmployeeId"}
SQL_OWNER_NAMESPACES = {
    "tasks", "task-aide-controller", "canonical-work-progress", "workspaces",
    "customer-local-guest-configuration-v1", "customer-guest-configuration-v1",
}
MAX_ROWS = 10000
MAX_FILES = 5000
MAX_JSON_BYTES = 8 * 1024 * 1024


def encoded(value):
    return (json.dumps(value, separators=(",", ":"), ensure_ascii=False) + "\n").encode()


def digest(value):
    return hashlib.sha256(value).hexdigest()


def original_file(file, private=False):
    if WINDOWS_GUARDS:
        return WINDOWS_GUARDS.original_file(file, private, MAX_JSON_BYTES)
    info = file.lstat()
    if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_uid != os.getuid():
        raise ValueError("Original owned regular file required: " + file.name)
    if private and stat.S_IMODE(info.st_mode) & 0o077:
        raise ValueError("Private original file permissions required: " + file.name)
    if info.st_size > MAX_JSON_BYTES:
        raise ValueError("Bounded original file required: " + file.name)
    return info


def read_json(file, private=False):
    original_file(file, private)
    return json.loads(file.read_bytes())


def durable_json(file, value, exclusive=False, mode=0o600):
    data = encoded(value)
    if WINDOWS_GUARDS:
        return WINDOWS_GUARDS.durable_bytes(file, data, exclusive, mode)
    fd, temporary_name = tempfile.mkstemp(prefix=file.name + ".employee-identity-next-", dir=file.parent)
    temporary = Path(temporary_name)
    os.fchmod(fd, mode)
    try:
        with os.fdopen(fd, "wb") as output:
            output.write(data)
            output.flush()
            os.fsync(output.fileno())
        if exclusive:
            # Hard-link installation is atomic and refuses an existing identity.
            os.link(temporary, file, follow_symlinks=False)
            temporary.unlink()
        else:
            os.replace(temporary, file)
        parent = os.open(file.parent, os.O_RDONLY)
        try:
            os.fsync(parent)
        finally:
            os.close(parent)
    finally:
        temporary.unlink(missing_ok=True)


def ownership(value, employee_id, legacy_field=False, depth=0):
    if depth > 32:
        raise ValueError("Ownership document exceeds bounded nesting")
    if isinstance(value, list):
        return [ownership(item, employee_id, legacy_field, depth + 1) for item in value]
    if not isinstance(value, dict):
        return value
    result = {}
    for key, item in value.items():
        # Do not traverse opaque proof, native provider state or audit subtrees.
        if key in {"signature", "proof", "receipt", "stopAudit", "audit", "credentials",
                   "providerSettings", "providerState", "context", "content", "payload"}:
            result[key] = item
            continue
        target_key = "employeeId" if legacy_field and key == "agentId" else key
        if target_key == "primaryAssistantAgentId":
            target_key = "primaryAssistantEmployeeId"
        if target_key in result:
            raise ValueError("Conflicting employee ownership fields")
        result[target_key] = employee_id if target_key in OWNER_FIELDS and item == OLD else ownership(
            item, employee_id, legacy_field, depth + 1)
    return result



def transferred_mac_provenance(args, profile, receipt):
    """Pin an original Mac receipt when this reviewed helper is transferred alone."""
    if WINDOWS_GUARDS:
        return WINDOWS_GUARDS.transferred_provenance(args, profile, receipt)
    supplied = (args.expected_source_root, args.expected_receipt_sha256, args.expected_executable_sha256)
    if not any(supplied):
        return None
    if not all(supplied) or sys.platform != "darwin":
        raise ValueError("Transferred adoption requires all original Mac provenance pins")
    if not all(re.fullmatch(r"[a-f0-9]{64}", value) for value in supplied[1:]):
        raise ValueError("Exact original receipt and executable SHA256 required")
    source = Path(args.expected_source_root)
    if not source.is_absolute() or source.resolve(strict=True) != source or \
            not source.is_dir() or source.stat().st_uid != os.getuid():
        raise ValueError("Canonical original owned source projection required")
    receipt_file = profile.parent / "installation.json"
    original_file(receipt_file, private=True)
    receipt_bytes = receipt_file.read_bytes()
    if digest(receipt_bytes) != args.expected_receipt_sha256 or json.loads(receipt_bytes) != receipt:
        raise ValueError("Original installation receipt changed")
    if receipt.get("kind") != "aglit-computer-use-development-v1" or \
            receipt.get("root") != str(profile.parent) or receipt.get("profile") != str(profile) or \
            receipt.get("sourceRoot") != str(source) or \
            receipt.get("sha256") != args.expected_executable_sha256:
        raise ValueError("Original installation provenance differs")
    executable = Path(receipt["executable"])
    if not executable.is_absolute():
        raise ValueError("Absolute original installed executable required")
    # Dependency links may be part of the original native installation. The
    # exact receipt and executable digest pin their original resolved target.
    canonical = executable.resolve(strict=True)
    fd = os.open(canonical, os.O_RDONLY | os.O_NOFOLLOW)
    try:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_nlink != 1 or \
                not info.st_mode & stat.S_IXUSR or info.st_size > 512 * 1024 * 1024:
            raise ValueError("Original owned native executable required")
        hasher = hashlib.sha256()
        with os.fdopen(fd, "rb", closefd=False) as binary:
            for chunk in iter(lambda: binary.read(1024 * 1024), b""):
                hasher.update(chunk)
        if hasher.hexdigest() != args.expected_executable_sha256 or \
                canonical.stat().st_ino != info.st_ino or canonical.stat().st_dev != info.st_dev:
            raise ValueError("Original installed executable changed")
    finally:
        os.close(fd)
    return {"sourceRoot": str(source), "receiptSha256": args.expected_receipt_sha256,
            "executable": str(executable), "canonicalExecutable": str(canonical),
            "executableSha256": args.expected_executable_sha256}

def stopped(profile, receipt, databases):
    if WINDOWS_GUARDS:
        return WINDOWS_GUARDS.stopped(profile, receipt, databases)
    # Keep command lines in memory; never print other process arguments.
    commands = subprocess.check_output(["/bin/ps", "-axo", "args="], text=True).splitlines()
    app = str(profile.parent / "source-app")
    if any(app in command or "--user-data-dir=" + str(profile) in command for command in commands):
        raise ValueError("Stop the original native profile before applying the UUID migration")
    for database in databases:
        if not database.exists():
            continue
        result = subprocess.run(["/usr/sbin/lsof", "-t", str(database)], capture_output=True, text=True)
        if any(int(pid) != os.getpid() for pid in result.stdout.split()):
            raise ValueError("Original profile database is still open: " + database.name)


def select_rows(connection, sql, arguments=()):
    rows = connection.execute(sql + " LIMIT " + str(MAX_ROWS + 1), arguments).fetchall()
    if len(rows) > MAX_ROWS:
        raise ValueError("Original profile exceeds bounded migration row scope")
    return rows


def plan_storage(connection, employee_id):
    edits, ignored = [], collections.Counter()
    rows = select_rows(connection, """SELECT namespace,key,value FROM storage_entries
        WHERE deleted=0 AND (value LIKE '%root-agent%' OR key LIKE '%root-agent%')""")
    # The actual persisted employee profile, rather than a response-only alias.
    profiles_row = connection.execute(
        "SELECT value FROM storage_entries WHERE namespace='agents' AND key='list' AND deleted=0"
    ).fetchone()
    if not profiles_row:
        raise ValueError("Original persisted employee profile unavailable")
    profiles = json.loads(profiles_row[0])
    owners = [profile for profile in profiles if profile.get("id") in {OLD, employee_id}]
    if len(owners) != 1 or owners[0].get("deletedAt"):
        raise ValueError("Exactly one original installed employee profile required")
    for namespace, key, text in rows:
        value = json.loads(text)
        updated, new_key = value, key
        if namespace == "agents" and key == "list":
            updated = [dict(profile, id=employee_id) if profile.get("id") == OLD else profile
                       for profile in value]
        elif namespace == "remote-access/mappings" and key == OLD:
            if not isinstance(value, dict):
                raise ValueError("Conflicting original remote access mapping")
            legacy = "employeeId" not in value and value.get("agentId") == OLD
            canonical = "agentId" not in value and value.get("employeeId") == OLD
            if not (legacy or canonical):
                raise ValueError("Conflicting original remote access mapping")
            updated = dict(value, employeeId=employee_id)
            if legacy:
                del updated["agentId"]
            new_key = employee_id
        elif namespace == "employee-phone-attachments":
            if not isinstance(value, dict) or not isinstance(value.get("phones"), list):
                raise ValueError("Unexpected original phone attachment record")
            updated = dict(value, phones=[
                dict(phone, employeeId=employee_id) if phone.get("employeeId") == OLD else phone
                for phone in value["phones"]
            ])
        elif namespace == "chat-history-cache":
            edits.append((namespace, key, key, text, None))
            continue
        elif namespace in SQL_OWNER_NAMESPACES or namespace.startswith("task-runs/"):
            updated = ownership(value, employee_id)
            if namespace == "canonical-work-progress" and key.startswith("["):
                parts = json.loads(key)
                if isinstance(parts, list) and len(parts) == 3 and parts[:2] == ["session-owner", OLD]:
                    parts[1] = employee_id
                    new_key = json.dumps(parts, separators=(",", ":"))
        elif re.fullmatch(r"sessions/[^/]+/terminals/[^/]+/terminal", namespace) and key == "metadata":
            if isinstance(value, dict) and value.get("employeeId") == OLD:
                updated = dict(value, employeeId=employee_id)
        else:
            # Historical approvals, signed notifications, logs, workspaces and
            # folder-sync records are not writable ownership metadata here.
            ignored[namespace.split("/")[0]] += 1
            continue
        if updated != value or new_key != key:
            if new_key != key and connection.execute(
                "SELECT 1 FROM storage_entries WHERE namespace=? AND key=?", (namespace, new_key)
            ).fetchone():
                raise ValueError("Canonical owner record already exists; refusing to merge")
            edits.append((namespace, key, new_key, text, encoded(updated).decode().strip()))
    dispatch = []
    for row_id, text in select_rows(connection, """SELECT id,payload FROM chat_follow_up_dispatch
        WHERE payload LIKE '%root-agent%'"""):
        value = json.loads(text)
        updated = ownership(value, employee_id, legacy_field=True)
        if updated != value:
            dispatch.append((row_id, text, encoded(updated).decode().strip()))
    columns = []
    for table in ("email_relay_routes", "task_discovery_index_v2"):
        names = {row[1] for row in connection.execute('PRAGMA table_info("' + table + '")')}
        column = "employee_id" if "employee_id" in names else "agent_id" if "agent_id" in names else None
        if column:
            count = connection.execute(
                'SELECT count(*) FROM "' + table + '" WHERE "' + column + '"=?', (OLD,)
            ).fetchone()[0]
            if count > MAX_ROWS:
                raise ValueError("Indexed owner references exceed bounded scope")
            if count or column == "agent_id":
                columns.append((table, column, count))
    return edits, dispatch, columns, dict(ignored)


def plan_files(profile, employee_id):
    edits, count = [], 0
    for base in (profile / "agents" / OLD / "sessions", profile / "sessions"):
        if not base.exists():
            continue
        if base.is_symlink() or base.resolve() != base:
            raise ValueError("Original session directory required")
        for directory in sorted(base.iterdir()):
            if directory.is_symlink():
                raise ValueError("Original session directory contains a symbolic link")
            if not directory.is_dir():
                continue
            for name in ("session-config.json", "agent.json"):
                file = directory / name
                if not file.exists():
                    continue
                count += 1
                if count > MAX_FILES:
                    raise ValueError("Session ownership migration exceeds bounded scope")
                info = original_file(file)
                before = file.read_bytes()
                value = json.loads(before)
                if not isinstance(value, dict):
                    raise ValueError("Original session metadata object required")
                updated = dict(value)
                if name == "agent.json":
                    if value.get("id") == OLD:
                        updated["id"] = employee_id
                else:
                    if value.get("employeeId") == OLD:
                        updated["employeeId"] = employee_id
                    native = value.get("nativeCodexHistory")
                    if isinstance(native, dict) and native.get("employeeId") == OLD:
                        updated["nativeCodexHistory"] = dict(native, employeeId=employee_id)
                if updated != value:
                    edits.append((file, before, updated, stat.S_IMODE(info.st_mode)))
    return edits


def search_plan(file, stopped_profile=False):
    if not file.exists():
        return None
    original_file(file)
    uri = "file:" + str(file) + "?mode=ro"
    # A cleanly stopped WAL database may have no sidecars. Older system SQLite
    # cannot open that database read-only without immutable mode. Use it only
    # after stopped() verified the original runtime and all database handles.
    if stopped_profile and not Path(str(file) + "-wal").exists() and not Path(str(file) + "-journal").exists():
        uri += "&immutable=1"
    with contextlib.closing(sqlite3.connect(uri, uri=True)) as connection:
        tables = {row[0] for row in connection.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        if not {"indexed_sessions", "conversations_fts"}.issubset(tables):
            raise ValueError("Unexpected original derived search schema")
        columns = {}
        count = {}
        for table in ("indexed_sessions", "conversations_fts"):
            names = {row[1] for row in connection.execute('PRAGMA table_info("' + table + '")')}
            column = "employee_id" if "employee_id" in names else "agent_id" if "agent_id" in names else None
            if not column:
                raise ValueError("Original derived search owner column unavailable")
            columns[table] = column
            count[table] = connection.execute(
                'SELECT count(*) FROM "' + table + '" WHERE "' + column + '"=?', (OLD,)
            ).fetchone()[0]
            if connection.execute('SELECT count(*) FROM "' + table + '"').fetchone()[0] > MAX_ROWS:
                raise ValueError("Derived search migration exceeds bounded scope")
        return {"columns": columns, "ownerRows": count}


def apply_search(file, plan, employee_id):
    if not plan:
        return
    with contextlib.closing(sqlite3.connect("file:" + str(file) + "?mode=rw", uri=True)) as connection:
        with connection:
            connection.execute("BEGIN EXCLUSIVE")
            if plan["columns"]["indexed_sessions"] == "agent_id":
                connection.execute("ALTER TABLE indexed_sessions RENAME COLUMN agent_id TO employee_id")
            if plan["columns"]["conversations_fts"] == "agent_id":
                connection.execute("""CREATE TEMP TABLE employee_identity_fts AS
                    SELECT rowid,session_id,agent_id AS employee_id,content FROM conversations_fts""")
                connection.execute("DROP TABLE conversations_fts")
                connection.execute("""CREATE VIRTUAL TABLE conversations_fts USING fts5(
                    session_id UNINDEXED,employee_id UNINDEXED,content,tokenize='porter unicode61')""")
                connection.execute("""INSERT INTO conversations_fts(rowid,session_id,employee_id,content)
                    SELECT rowid,session_id,employee_id,content FROM employee_identity_fts""")
                connection.execute("DROP TABLE employee_identity_fts")
            for table in ("indexed_sessions", "conversations_fts"):
                connection.execute(
                    'UPDATE "' + table + '" SET employee_id=? WHERE employee_id=?', (employee_id, OLD))
            if connection.execute("PRAGMA integrity_check").fetchone()[0] != "ok":
                raise ValueError("Derived search integrity verification failed")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--profile", type=Path, required=True)
    parser.add_argument("--expected-device-id", required=True)
    parser.add_argument("--expected-fingerprint", required=True)
    parser.add_argument("--employee-id", help="Issued UUIDv4; required for apply. Never generated by this helper.")
    parser.add_argument("--expected-source-root", help="Original Mac receipt sourceRoot; requires both SHA256 pins.")
    parser.add_argument("--expected-receipt-sha256")
    parser.add_argument("--expected-executable-sha256")
    parser.add_argument("--plan-out", type=Path)
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()
    profile = args.profile.absolute()
    if WINDOWS_GUARDS:
        WINDOWS_GUARDS.original_profile(profile)
    elif profile.name != "profile" or profile.resolve(strict=True) != profile or profile.stat().st_uid != os.getuid():
        raise ValueError("Canonical original native profile required")
    receipt = read_json(profile.parent / "installation.json")
    provenance = transferred_mac_provenance(args, profile, receipt)
    if not provenance and (receipt.get("sourceRoot") != str(SOURCE_ROOT) or not receipt.get("executable")):
        raise ValueError("Original source-development installation receipt required")
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,199}", args.expected_device_id):
        raise ValueError("Canonical original registry device ID required")
    if not re.fullmatch(r"[a-f0-9]{64}", args.expected_fingerprint):
        raise ValueError("Original enrolled device fingerprint required")
    if args.employee_id and not UUID.fullmatch(args.employee_id):
        raise ValueError("Explicit issued UUIDv4 required")
    record_file = profile / IDENTITY_FILE
    existing = read_json(record_file, private=True) if record_file.exists() else None
    if existing:
        if set(existing) != {"kind", "version", "employeeId", "deviceId", "deviceIdentityFingerprint", "storageEmployeeId"} or \
                existing["kind"] != "aglit-installed-employee-identity-v1" or existing["version"] != 1 or \
                existing["storageEmployeeId"] != OLD or not UUID.fullmatch(existing["employeeId"]):
            raise ValueError("Unexpected existing installed employee identity")
        if args.employee_id and args.employee_id != existing["employeeId"]:
            raise ValueError("Installed employee UUID is immutable")
    employee_id = existing["employeeId"] if existing else args.employee_id or "<pending-issued-uuid>"
    if args.apply and not UUID.fullmatch(employee_id):
        raise ValueError("Apply requires an explicit issued employee UUID")
    original_file(profile / "app-rsa-key.pem", private=True)
    if WINDOWS_GUARDS:
        public_der, public_description = WINDOWS_GUARDS.rsa_public_identity(profile, receipt)
    else:
        public_der = subprocess.run(
            ["/usr/bin/openssl", "rsa", "-in", str(profile / "app-rsa-key.pem"), "-pubout", "-outform", "DER"],
            check=True, capture_output=True).stdout
        public_description = subprocess.run(
            ["/usr/bin/openssl", "pkey", "-pubin", "-inform", "DER", "-text_pub", "-noout"],
            input=public_der, check=True, capture_output=True).stdout
    bits = re.search(rb"Public-Key: \((\d+) bit\)", public_description)
    if not bits or int(bits.group(1)) < 2048:
        raise ValueError("Original RSA device identity must be at least 2048 bits")
    if digest(public_der) != args.expected_fingerprint:
        raise ValueError("Original enrolled device fingerprint changed")
    if existing and (existing["deviceId"] != args.expected_device_id or
                     existing["deviceIdentityFingerprint"] != args.expected_fingerprint):
        raise ValueError("Installed employee belongs to a different original device")
    database = profile / "storage-v2.sqlite"
    original_file(database)
    search_file = profile / "search-index.db"
    if args.apply:
        stopped(profile, receipt, (database, search_file))
    connection = sqlite3.connect("file:" + str(database) + "?mode=" + ("rw" if args.apply else "ro"), uri=True)
    try:
        settings_row = connection.execute("""SELECT value FROM storage_entries
            WHERE namespace='system-settings' AND key='settings' AND deleted=0""").fetchone()
        settings = json.loads(settings_row[0]) if settings_row else {}
        if settings.get("remoteAccessDeviceId") != args.expected_device_id:
            raise ValueError("Original persisted registry device ID changed")
        edits, dispatch, columns, ignored = plan_storage(connection, employee_id)
        files = plan_files(profile, employee_id)
        search = search_plan(search_file, stopped_profile=args.apply)
        rebuild_projection = bool(connection.execute("""SELECT 1 FROM sqlite_master
            WHERE type=\'trigger\' AND name LIKE \'task_discovery_%\'
            AND sql LIKE \'%$.sequence.tool.config.agentId%\' LIMIT 1""").fetchone())
        plan = {
            "kind": "aglit-installed-employee-migration-plan-v1", "version": 1,
            "profile": str(profile), "employeeId": employee_id, "deviceId": args.expected_device_id,
            "deviceIdentityFingerprint": args.expected_fingerprint,
            "storageRows": [{"namespace": ns, "key": key, "newKey": newkey,
                             "beforeSha256": digest(text.encode()), "invalidateCache": after is None}
                            for ns, key, newkey, text, after in edits],
            "sessionFiles": [{"path": str(file.relative_to(profile)), "beforeSha256": digest(before)}
                             for file, before, after, mode in files],
            "followUpRows": [{"id": row_id, "beforeSha256": digest(text.encode())}
                             for row_id, text, after in dispatch],
            "indexedColumns": columns, "search": search, "rebuildTaskProjection": rebuild_projection,
            "excludedNamespaces": ignored,
        }
        if provenance:
            plan["sourceProvenance"] = provenance
        if args.plan_out:
            if args.plan_out.exists():
                if args.plan_out.read_bytes() != encoded(plan):
                    raise ValueError("Refusing to overwrite a different immutable ownership plan")
            else:
                durable_json(args.plan_out, plan, exclusive=True)
        if args.apply:
            lock_file = profile / ".installed-employee-identity-migration.lock"
            lock_fd = WINDOWS_GUARDS.open_lock(lock_file) if WINDOWS_GUARDS else os.open(
                lock_file, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
            try:
                if not WINDOWS_GUARDS:
                    fcntl.flock(lock_fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                stopped(profile, receipt, (database, search_file))
                identity = {"kind": "aglit-installed-employee-identity-v1", "version": 1,
                            "employeeId": employee_id, "deviceId": args.expected_device_id,
                            "deviceIdentityFingerprint": args.expected_fingerprint, "storageEmployeeId": OLD}
                if not existing:
                    durable_json(record_file, identity, exclusive=True)
                journal_file = profile / JOURNAL_FILE
                journal = {"version": 1, "employeeId": employee_id, "deviceId": args.expected_device_id,
                           "deviceIdentityFingerprint": args.expected_fingerprint, "state": "pending"}
                if journal_file.exists():
                    prior = read_json(journal_file, private=True)
                    if any(prior.get(key) != journal[key] for key in ("version", "employeeId", "deviceId", "deviceIdentityFingerprint")):
                        raise ValueError("Original employee migration journal changed")
                durable_json(journal_file, journal)
                with connection:
                    connection.execute("BEGIN EXCLUSIVE")
                    for ns, key, newkey, text, after in edits:
                        if after is None:
                            changed = connection.execute("""UPDATE storage_entries SET deleted=1
                                WHERE namespace=? AND key=? AND value=? AND deleted=0""", (ns, key, text)).rowcount
                        else:
                            changed = connection.execute("""UPDATE storage_entries SET key=?,value=?
                                WHERE namespace=? AND key=? AND value=? AND deleted=0""",
                                (newkey, after, ns, key, text)).rowcount
                        if changed != 1:
                            raise ValueError("Original employee ownership record changed during migration")
                    for row_id, before, after in dispatch:
                        if connection.execute("UPDATE chat_follow_up_dispatch SET payload=? WHERE id=? AND payload=?",
                                              (after, row_id, before)).rowcount != 1:
                            raise ValueError("Original queued follow-up changed during migration")
                    if rebuild_projection:
                        connection.execute("UPDATE task_discovery_schema_v2 SET version=1 WHERE id=1")
                    for table, column, count in columns:
                        if column == "agent_id":
                            connection.execute('ALTER TABLE "' + table + '" RENAME COLUMN agent_id TO employee_id')
                        connection.execute('UPDATE "' + table + '" SET employee_id=? WHERE employee_id=?', (employee_id, OLD))
                for file, before, after, mode in files:
                    original_file(file)
                    if file.read_bytes() != before:
                        raise ValueError("Original session ownership metadata changed during migration")
                    durable_json(file, after, mode=mode)
                apply_search(search_file, search, employee_id)
                journal["state"] = "complete"
                journal["completedAt"] = datetime.datetime.now(datetime.timezone.utc).isoformat()
                durable_json(journal_file, journal)
            finally:
                if WINDOWS_GUARDS:
                    WINDOWS_GUARDS.close_lock(lock_fd)
                else:
                    os.close(lock_fd)
        print(json.dumps({"applied": args.apply, "identityPreviouslyIssued": bool(existing),
                          "employeeId": employee_id, "deviceId": args.expected_device_id,
                          "storageRows": len(edits), "sessionFiles": len(files),
                          "queuedFollowUps": len(dispatch), "indexedColumns": columns,
                          "search": search, "rebuildTaskProjection": rebuild_projection,
                          "excludedNamespaces": ignored,
                          "planSha256": digest(encoded(plan))}, separators=(",", ":")))
    finally:
        connection.close()


if __name__ == "__main__":
    main()
