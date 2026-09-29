#!/usr/bin/env python3

import importlib.util
import base64
import json
import plistlib
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock


SCRIPT_PATH = Path(__file__).with_name("managed-macos-tcc.py")
SPEC = importlib.util.spec_from_file_location("managed_macos_tcc", SCRIPT_PATH)
MODULE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(MODULE)


class ManagedMacosTccTest(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        self.db_path = Path(self.temp_dir.name) / "TCC.db"
        connection = sqlite3.connect(str(self.db_path))
        connection.execute(
            """
            create table access (
                service text not null,
                client text not null,
                client_type integer not null,
                auth_value integer not null,
                auth_reason integer not null,
                auth_version integer not null,
                csreq blob,
                policy_id integer,
                indirect_object_identifier_type integer,
                indirect_object_identifier text not null default 'UNUSED',
                indirect_object_code_identity blob,
                flags integer,
                last_modified integer not null,
                pid integer,
                pid_version integer,
                boot_uuid text not null default 'UNUSED',
                last_reminded integer not null,
                primary key (service, client, client_type, indirect_object_identifier)
            )
            """
        )
        connection.commit()
        connection.close()

    def tearDown(self):
        self.temp_dir.cleanup()

    def test_grants_capture_and_input_to_every_responsible_process(self):
        requirements_by_client = {
            client: f"requirement:{client}".encode("utf-8")
            for client in MODULE.CAPTURE_CLIENT_IDS
        }
        grants = MODULE.build_grants(requirements_by_client)

        MODULE.grant_permissions(self.db_path, grants)
        MODULE.verify_permissions(self.db_path, grants)

        connection = sqlite3.connect(str(self.db_path))
        rows = connection.execute(
            "select service, client, auth_value, auth_reason from access order by service, client"
        ).fetchall()
        connection.close()
        self.assertEqual(len(rows), 12)
        self.assertEqual(
            {(row[0], row[1]) for row in rows},
            {
                *((service, client) for service in MODULE.CAPTURE_SERVICES for client in MODULE.CAPTURE_CLIENT_IDS),
                *((service, client) for service in MODULE.INPUT_CONTROL_SERVICES for client in MODULE.INPUT_CONTROL_CLIENT_IDS),
            },
        )
        self.assertNotIn("kTCCServiceListenEvent", {row[0] for row in rows})
        self.assertTrue(all(row[2:] == (2, 3) for row in rows))

    def test_system_writer_replaces_denial_and_verifies_idempotently(self):
        connection = sqlite3.connect(str(self.db_path))
        connection.execute(
            "insert into access (service,client,client_type,auth_value,auth_reason,auth_version,indirect_object_identifier_type,indirect_object_identifier,last_modified,last_reminded) values (?,?,?,?,?,?,?,?,?,?)",
            ("kTCCServiceAccessibility", MODULE.APP_BUNDLE_ID, 0, 0, 4, 1, 0, "UNUSED", 0, 0),
        )
        connection.commit()
        connection.close()
        grants = [
            (service, MODULE.APP_BUNDLE_ID,
             base64.b64encode(b"signed-app-requirement").decode("ascii"))
            for service in ("kTCCServiceAccessibility", "kTCCServiceScreenCapture")
        ]
        for expected_changed in (True, False):
            result = subprocess.run(
                [sys.executable, "-c", MODULE.SYSTEM_GRANT_WRITER, str(self.db_path)],
                input=json.dumps(grants), text=True, capture_output=True, check=True,
            )
            self.assertEqual(json.loads(result.stdout)["changed"], expected_changed)
        MODULE.verify_permissions(
            self.db_path,
            [(service, MODULE.APP_BUNDLE_ID, b"signed-app-requirement")
             for service in ("kTCCServiceAccessibility", "kTCCServiceScreenCapture")],
        )

    def test_verification_rejects_a_stale_designated_requirement(self):
        grant = (MODULE.CAPTURE_SERVICES[0], MODULE.APP_BUNDLE_ID, b"current-requirement")
        MODULE.grant_permissions(self.db_path, [grant])

        with self.assertRaisesRegex(RuntimeError, "failed verification"):
            MODULE.verify_permissions(
                self.db_path,
                [(MODULE.CAPTURE_SERVICES[0], MODULE.APP_BUNDLE_ID, b"stale-requirement")],
            )

    def test_repairs_supervisor_to_canonical_identity_without_changing_arguments(self):
        plist_path = Path(self.temp_dir.name) / "ai.aglit.desktop.managed.plist"
        payload = {
            "Label": "ai.aglit.desktop.managed",
            "ProgramArguments": [
                "/Applications/.aglit-deploys/generations/deploy-1/Aglit AI.app/Contents/MacOS/Aglit AI",
                "--aglit-runtime-supervisor",
            ],
        }
        with plist_path.open("wb") as handle:
            plistlib.dump(payload, handle)

        repaired = MODULE.repair_supervisor_launch_identity(
            plist_path, Path("/Applications/Aglit AI.app")
        )

        self.assertTrue(repaired)
        with plist_path.open("rb") as handle:
            updated = plistlib.load(handle)
        self.assertEqual(
            updated["ProgramArguments"],
            [
                "/Applications/Aglit AI.app/Contents/MacOS/Aglit AI",
                "--aglit-runtime-supervisor",
            ],
        )

    def test_dismisses_only_exact_stale_dialog_pids_for_the_current_user(self):
        with mock.patch.object(MODULE.os, "getuid", return_value=501), mock.patch.object(
            MODULE,
            "permission_dialog_pids",
            side_effect=[{88108}, {88108}, {88108}, set(), set()],
        ), mock.patch.object(MODULE.os, "kill") as kill:
            result = MODULE.dismiss_stale_permission_dialogs(
                settle_seconds=0, term_timeout=0
            )

        self.assertEqual(
            result,
            {
                "dismissed": True,
                "terminatedPids": [88108],
                "forceKilledPids": [88108],
            },
        )
        self.assertEqual(kill.call_args_list, [mock.call(88108, 15), mock.call(88108, 9)])

    def test_does_not_signal_any_process_when_no_stale_dialog_exists(self):
        with mock.patch.object(MODULE.os, "getuid", return_value=501), mock.patch.object(
            MODULE, "permission_dialog_pids", side_effect=[set(), set(), set()]
        ), mock.patch.object(MODULE.os, "kill") as kill:
            result = MODULE.dismiss_stale_permission_dialogs(
                settle_seconds=0, term_timeout=0
            )

        self.assertEqual(result["dismissed"], False)
        kill.assert_not_called()


class SigningContinuityTest(unittest.TestCase):
    def test_same_identity_is_accepted_without_privacy_mutations(self):
        identity = ("TEAM", {client: client.encode() for client in MODULE.CAPTURE_CLIENT_IDS})
        with mock.patch.object(MODULE, "capture_signing_identity", return_value=identity), \
             mock.patch.object(MODULE, "grant_permissions") as grant, \
             mock.patch.object(MODULE, "reload_user_tccd") as reload:
            self.assertEqual(MODULE.verify_capture_signing_continuity(Path("old"), Path("new")), "TEAM")
            grant.assert_not_called()
            reload.assert_not_called()

    def test_each_changed_process_identity_blocks_promotion(self):
        old = {client: client.encode() for client in MODULE.CAPTURE_CLIENT_IDS}
        for client in MODULE.CAPTURE_CLIENT_IDS:
            with self.subTest(client=client):
                new = {**old, client: b"different signer or bundle identity"}
                with mock.patch.object(MODULE, "capture_signing_identity", side_effect=[("TEAM", old), ("TEAM", new)]):
                    with self.assertRaisesRegex(RuntimeError, "Refusing permission identity change"):
                        MODULE.verify_capture_signing_continuity(Path("old"), Path("new"))

    def test_team_change_blocks_promotion(self):
        req = {client: client.encode() for client in MODULE.CAPTURE_CLIENT_IDS}
        with mock.patch.object(MODULE, "capture_signing_identity", side_effect=[("OLD", req), ("NEW", req)]):
            with self.assertRaisesRegex(RuntimeError, "signing team"):
                MODULE.verify_capture_signing_continuity(Path("old"), Path("new"))

    def test_verify_only_does_not_read_or_write_privacy_database(self):
        with mock.patch("sys.argv", [str(SCRIPT_PATH), "--verify-only"]), \
             mock.patch.object(Path, "is_dir", return_value=True), \
             mock.patch.object(Path, "is_file", side_effect=AssertionError("privacy database touched")), \
             mock.patch.object(MODULE, "verify_capture_signing_continuity", return_value="TEAM"), \
             mock.patch.object(MODULE, "repair_supervisor_launch_identity") as repair, \
             mock.patch.object(MODULE, "grant_permissions") as grant, \
             mock.patch.object(MODULE, "reload_user_tccd") as reload:
            MODULE.main()
            repair.assert_not_called()
            grant.assert_not_called()
            reload.assert_not_called()


if __name__ == "__main__":
    unittest.main()
