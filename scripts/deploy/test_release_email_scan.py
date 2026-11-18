import importlib.util
import io
import pathlib
import unittest


SPEC = importlib.util.spec_from_file_location(
    'release_scanner', pathlib.Path(__file__).with_name('scan-github-release.py')
)
scanner = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(scanner)


class ReleaseEmailScanTest(unittest.TestCase):
    def test_checks_neighboring_window_with_an_invalid_anchor(self):
        # The first @ creates a window that ends inside the long TLD. The
        # original rule recognizes that window's end as a word boundary.
        tail = b'a@b.' + b'a' * 64
        self.assertIsNone(scanner.matches_private_data(tail))
        self.assertEqual(
            scanner.matches_private_data(b'@' + b' ' * 309 + tail), 'email-address'
        )

    def test_accepts_maximum_domain_before_the_tld(self):
        self.assertEqual(
            scanner.matches_private_data(b'a@b' + b'-' * 190 + b'.com'), 'email-address'
        )
        self.assertIsNone(scanner.matches_private_data(b'a@b' + b'-' * 191 + b'.com'))

    def test_detects_encoded_email_split_across_reads(self):
        for address in (b'a\\x40b.com', 'allen@aglit.ai'.encode('utf-16-le'),
                        'allen@aglit.ai'.encode('utf-16-be')):
            with self.subTest(address=address):
                data = b' ' * (1024 * 1024 - 2) + address
                with self.assertRaisesRegex(scanner.Rejected, '^email-address$'):
                    scanner.scan_stream(io.BytesIO(data), len(data))

    def test_reviewed_sdk_license_contact_requires_original_member_and_source_bytes(self):
        here = pathlib.Path(__file__).resolve().parent
        repo = here.parents[1]
        spec = importlib.util.spec_from_file_location('mac_sdk', here / 'public_sdk_provenance.py')
        mac = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mac)
        blobs = {name: (repo / name).read_bytes() for name in scanner.public_sdk.SOURCE_PATHS}
        license_path = 'packages/sdk/LICENSE'
        body = blobs[license_path]
        address = b'sales@aglit.ai'
        start = body.index(address)
        end = start + len(address)
        source = 'a' * 40
        mac_proof = mac.Provenance(source, {name: blobs[name] for name in mac.SOURCE_PATHS}, scanner.public_sdk)
        mac_member = 'Contents/Resources/app.asar.unpacked/node_modules/@aglit-ai/sdk/LICENSE'
        win_member = 'resources/app.asar.unpacked/node_modules/@aglit-ai/sdk/LICENSE'
        role = 'sdk-reviewed-license-sales-contact'
        self.assertEqual(mac_proof.prove(mac_member, body, start, end, 'email-address', 'mac')['role'], role)
        self.assertEqual(scanner.public_sdk.prove(win_member, 'email-address', body, start, end, source, blobs, 'win'), role)
        altered = body + b'\n'
        self.assertIsNone(mac_proof.prove(mac_member, altered, start, end, 'email-address', 'mac'))
        self.assertIsNone(scanner.public_sdk.prove(win_member, 'email-address', altered, start, end, source,
                                                   {**blobs, license_path: altered}, 'win'))
        self.assertIsNone(scanner.public_sdk.prove(win_member, 'email-address', body, start - 1, end, source, blobs, 'win'))


if __name__ == '__main__':
    unittest.main()
