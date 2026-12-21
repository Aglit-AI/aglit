import importlib.util,pathlib,tempfile,os,unittest
spec=importlib.util.spec_from_file_location('upload',pathlib.Path(__file__).with_name('upload-android-existing-edit.py'))
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
class UploadTests(unittest.TestCase):
 def test_no_range_is_zero(self):self.assertEqual(m.offset({},100,50),0)
 def test_acknowledged_range(self):self.assertEqual(m.offset({'Range':'bytes=0-49'},100,50),50)
 def test_lowercase_range(self):self.assertEqual(m.offset({'range':'bytes=0-49'},100,50),50)
 def test_over_acknowledgement(self):
  with self.assertRaises(RuntimeError):m.offset({'Range':'bytes=0-70'},100,50)
 def test_wrong_range_start(self):
  with self.assertRaises(RuntimeError):m.offset({'Range':'bytes=1-49'},100,50)
 def test_invalid_range(self):
  with self.assertRaises(RuntimeError):m.offset({'Range':'anything'},100,50)
 def test_total_bound(self):
  with self.assertRaises(RuntimeError):m.offset({'Range':'bytes=0-101'},100,200)
 def test_original_google_session(self):
  u='https://androidpublisher.googleapis.com/resumable/upload/androidpublisher/v3/applications/ai.aglit.mobile/edits/123/bundles?upload_id=private'
  self.assertEqual(m.session_url(u),u)
 def test_session_bound_to_edit(self):
  with self.assertRaises(RuntimeError):m.session_url('https://androidpublisher.googleapis.com/upload/androidpublisher/v3/applications/ai.aglit.mobile/edits/456/bundles','123')
 def test_non_google_origin(self):
  with self.assertRaises(RuntimeError):m.session_url('https://attacker.invalid/upload/androidpublisher/v3/')
 def test_wrong_google_endpoint(self):
  with self.assertRaises(RuntimeError):m.session_url('https://androidpublisher.googleapis.com/not-upload')
 def test_embedded_credentials(self):
  with self.assertRaises(RuntimeError):m.session_url('https://a:b@androidpublisher.googleapis.com/upload/androidpublisher/v3/')
 def test_non_https(self):
  with self.assertRaises(RuntimeError):m.session_url('http://androidpublisher.googleapis.com/upload/androidpublisher/v3/')
 def test_redirect_not_followed(self):self.assertIsNone(m.NoRedirect().redirect_request(None,None,302,None,None,None))
 def test_checkpoint_exclusive(self):
  with tempfile.TemporaryDirectory() as d:
   p=pathlib.Path(d).resolve()/'state.json';m.save(p,{'first':True},True)
   with self.assertRaises(FileExistsError):m.save(p,{'replace':True},True)
   self.assertEqual(m.private(p),b'{"first": true}')
 def test_private_evidence_permissions(self):
  with tempfile.TemporaryDirectory() as d:
   p=pathlib.Path(d).resolve()/'evidence';p.write_text('x');p.chmod(0o644)
   with self.assertRaises(RuntimeError):m.private(p)
 def test_private_evidence_symlink(self):
  with tempfile.TemporaryDirectory() as d:
   p=pathlib.Path(d).resolve()/'evidence';p.write_text('x');p.chmod(0o600);q=p.with_name('link');q.symlink_to(p)
   with self.assertRaises(RuntimeError):m.private(q)
if __name__=='__main__':unittest.main()
