"""Auto-provision a Home Assistant admin user and long-lived token."""
from __future__ import annotations

import asyncio
import json
import os
import secrets

from homeassistant.auth import auth_manager_from_config, models
from homeassistant.auth.const import GROUP_ID_ADMIN
from homeassistant.core import HomeAssistant
from homeassistant.helpers import device_registry as dr
from homeassistant.helpers import entity_registry as er


async def provision() -> dict:
    config_dir = os.environ.get("AGLIT_HA_CONFIG_DIR", "").strip()
    if not config_dir:
        return {"provisioned": False, "error": "missing_config_dir"}

    username = os.environ.get("AGLIT_HA_ADMIN_USER")
    password = os.environ.get("AGLIT_HA_ADMIN_PASSWORD")
    if not username:
        username = f"aglit-{secrets.token_hex(4)}"
    if not password:
        password = secrets.token_urlsafe(18)

    hass = HomeAssistant(config_dir)
    await dr.async_load(hass)
    await er.async_load(hass)
    auth = await auth_manager_from_config(hass, [{"type": "homeassistant"}], [])
    hass.auth = auth

    provider = auth.get_auth_provider("homeassistant", None)
    if provider is None:
        return {"provisioned": False, "error": "missing_auth_provider"}

    await provider.async_initialize()
    users = await auth.async_get_users()
    if users:
        return {"provisioned": False}

    user = await auth.async_create_user(username, group_ids=[GROUP_ID_ADMIN])
    credentials = await provider.async_get_or_create_credentials({"username": username})
    await auth.async_link_user(user, credentials)
    await provider.async_add_auth(username, password)

    refresh = await auth.async_create_refresh_token(
        user,
        client_name="Aglit Desktop",
        token_type=models.TOKEN_TYPE_LONG_LIVED_ACCESS_TOKEN,
    )

    return {
        "provisioned": True,
        "username": username,
        "password": password,
        "token": refresh.token,
    }


def main() -> None:
    result = asyncio.run(provision())
    print(json.dumps(result, separators=(",", ":")))


if __name__ == "__main__":
    main()
