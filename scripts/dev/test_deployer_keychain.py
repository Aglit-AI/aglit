import ast
import ctypes as c
from pathlib import Path
import unittest


def store_types():
    source = Path(__file__).with_name("deployer-keychain.py")
    tree = ast.parse(source.read_text())
    selected = [node for node in tree.body if isinstance(node, ast.ClassDef)
                and node.name in {"Missing", "LoginKeychainLocked", "MacStore"}]
    class OriginalHome:
        @staticmethod
        def home():
            return Path("/original-user")
    scope = {"c": c, "Path": OriginalHome, "SERVICE": "fixture-service"}
    exec(compile(ast.Module(body=selected, type_ignores=[]), str(source), "exec"), scope)
    return scope


class NativeFixture:
    def __init__(self, statuses, open_status=0):
        self.statuses = iter(statuses)
        self.open_status = open_status
        self.lookups, self.opens, self.releases = [], [], []
        self.buffer = c.create_string_buffer(b"fixture-value")
        self.freed = 0

    def SecKeychainFindGenericPassword(self, keychain, _sl, _service, _al, account, size, data, item):
        self.lookups.append((None if keychain is None else keychain.value, account))
        status = next(self.statuses)
        if status == 0:
            size._obj.value = len(b"fixture-value")
            data._obj.value = c.addressof(self.buffer)
            item._obj.value = 222
        return status

    def SecKeychainOpen(self, location, keychain):
        self.opens.append(location)
        keychain._obj.value = 111
        return self.open_status

    def SecKeychainItemFreeContent(self, _attributes, _data):
        self.freed += 1

    def CFRelease(self, value):
        self.releases.append(value.value)


def fixture(statuses, open_status=0, locked=False):
    types = store_types()
    native = NativeFixture(statuses, open_status)
    store = types["MacStore"].__new__(types["MacStore"])
    store.s = store.cf = native
    store.login_locked = lambda: locked
    return store, native, types


class OriginalLoginFallback(unittest.TestCase):
    def test_existing_searchlist_hit_is_preserved(self):
        store, native, _ = fixture([0])
        self.assertEqual(store.get("project/name"), b"fixture-value")
        self.assertEqual(native.opens, [])
        self.assertEqual(native.lookups, [(None, b"project/name")])

    def test_missing_searchlist_uses_only_original_login(self):
        store, native, _ = fixture([-25300, 0])
        self.assertEqual(store.get("project/name"), b"fixture-value")
        self.assertEqual(native.opens, [b"/original-user/Library/Keychains/login.keychain-db"])
        self.assertEqual(native.lookups, [(None, b"project/name"), (111, b"project/name")])
        self.assertEqual(native.releases, [111, 222])
        self.assertEqual(native.freed, 1)

    def test_missing_both_stores_remains_missing(self):
        store, native, types = fixture([-25300, -25300])
        with self.assertRaises(types["Missing"]):
            store.get("project/name")
        self.assertEqual(native.releases, [111])

    def test_locked_searchlist_does_not_trigger_fallback(self):
        store, native, types = fixture([-25293], locked=True)
        with self.assertRaises(types["LoginKeychainLocked"]):
            store.get("project/name")
        self.assertEqual(native.opens, [])

    def test_locked_original_login_keeps_locked_classification(self):
        store, native, types = fixture([-25300, -25293], locked=True)
        with self.assertRaises(types["LoginKeychainLocked"]):
            store.get("project/name")
        self.assertEqual(native.releases, [111])

    def test_other_native_failure_does_not_trigger_fallback(self):
        store, native, _ = fixture([-25308])
        with self.assertRaisesRegex(RuntimeError, "KEYCHAIN_UNAVAILABLE"):
            store.get("project/name")
        self.assertEqual(native.opens, [])

    def test_unavailable_original_login_fails_closed(self):
        store, native, _ = fixture([-25300], open_status=-25291)
        with self.assertRaisesRegex(RuntimeError, "KEYCHAIN_UNAVAILABLE"):
            store.get("project/name")
        self.assertEqual(len(native.lookups), 1)


if __name__ == "__main__":
    unittest.main()
