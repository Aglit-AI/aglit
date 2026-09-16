"""LiteLLM's documented central auth hook for the local, single-key launcher.

No database or virtual-key lookup is needed. Missing/invalid credentials fail
before inference; routing/model identifiers never confer access.
"""
import hmac
import os

from fastapi import HTTPException
from litellm.proxy._types import UserAPIKeyAuth


async def authenticate(request, api_key):
    expected = os.environ.get("AGLIT_GLM_PROXY_KEY", "")
    supplied = request.headers.get("authorization", "")
    if not expected or not hmac.compare_digest(supplied.encode(), f"Bearer {expected}".encode()):
        raise HTTPException(status_code=401, detail="Unauthorized")
    return UserAPIKeyAuth(api_key=expected, user_role="proxy_admin")
