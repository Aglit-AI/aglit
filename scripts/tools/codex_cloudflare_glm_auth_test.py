import os
import unittest
from types import SimpleNamespace
from unittest.mock import patch

from fastapi import HTTPException
from codex_cloudflare_glm_auth import authenticate


class LocalAuthenticationTest(unittest.IsolatedAsyncioTestCase):
    async def test_missing_and_incorrect_credentials_fail_closed(self):
        with patch.dict(os.environ, {"AGLIT_GLM_PROXY_KEY": "sk-test-only"}):
            for supplied in ["", "Bearer incorrect", "Basic sk-test-only", "Bearer sk-test-only-extra"]:
                with self.subTest(supplied=supplied):
                    request = SimpleNamespace(headers={"authorization": supplied})
                    with self.assertRaises(HTTPException) as error:
                        await authenticate(request, "sk-test-only")
                    self.assertEqual(error.exception.status_code, 401)

    async def test_missing_configuration_never_authorizes(self):
        with patch.dict(os.environ, {"AGLIT_GLM_PROXY_KEY": ""}):
            with self.assertRaises(HTTPException) as error:
                await authenticate(SimpleNamespace(headers={"authorization": "Bearer "}), "")
            self.assertEqual(error.exception.status_code, 401)

    async def test_exact_bearer_authorizes(self):
        with patch.dict(os.environ, {"AGLIT_GLM_PROXY_KEY": "sk-test-only"}):
            result = await authenticate(SimpleNamespace(headers={"authorization": "Bearer sk-test-only"}), None)
            self.assertTrue(result.api_key)  # LiteLLM hashes keys in its auth record.
            self.assertEqual(result.user_role, "proxy_admin")


if __name__ == "__main__":
    unittest.main()
