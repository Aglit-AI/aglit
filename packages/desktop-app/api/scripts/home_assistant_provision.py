"""Auto-provision a Home Assistant admin user and long-lived token."""
from __future__ import annotations

import asyncio
import json
import os
import secrets
from datetime import timedelta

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
    lifespan_days = int(os.environ.get("AGLIT_HA_TOKEN_LIFESPAN_DAYS", "3650"))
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
        def is_admin(user: models.User) -> bool:
            group_ids = getattr(user, "group_ids", None)
            if isinstance(group_ids, (list, set, tuple)) and GROUP_ID_ADMIN in group_ids:
                return True
            groups = getattr(user, "groups", None) or []
            return any(getattr(group, "id", None) == GROUP_ID_ADMIN for group in groups)

        eligible_users = [
            user for user in users if is_admin(user) and not user.system_generated
        ]
        if eligible_users:
            admin_user = eligible_users[0]
            if not admin_user.is_active:
                await auth.async_activate_user(admin_user)
            for refresh in admin_user.refresh_tokens.values():
                if (
                    refresh.client_name == "Aglit Desktop"
                    and refresh.token_type == models.TOKEN_TYPE_LONG_LIVED_ACCESS_TOKEN
                ):
                    auth.async_remove_refresh_token(refresh)
                    break
            refresh = await auth.async_create_refresh_token(
                admin_user,
                client_name="Aglit Desktop",
                token_type=models.TOKEN_TYPE_LONG_LIVED_ACCESS_TOKEN,
                access_token_expiration=timedelta(days=lifespan_days),
            )
            access_token = auth.async_create_access_token(refresh)
            await auth._store._store.async_save(auth._store._data_to_save())
            return {
                "provisioned": True,
                "existing_user": True,
                "username": admin_user.name or admin_user.id,
                "token": access_token,
            }

    user = await auth.async_create_user(username, group_ids=[GROUP_ID_ADMIN])
    credentials = await provider.async_get_or_create_credentials({"username": username})
    await auth.async_link_user(user, credentials)
    await provider.async_add_auth(username, password)
    await auth.async_activate_user(user)

    refresh = await auth.async_create_refresh_token(
        user,
        client_name="Aglit Desktop",
        token_type=models.TOKEN_TYPE_LONG_LIVED_ACCESS_TOKEN,
        access_token_expiration=timedelta(days=lifespan_days),
    )
    access_token = auth.async_create_access_token(refresh)
    await auth._store._store.async_save(auth._store._data_to_save())

    return {
        "provisioned": True,
        "username": username,
        "password": password,
        "token": access_token,
    }


def main() -> None:
    result = asyncio.run(provision())
    print(json.dumps(result, separators=(",", ":")))


if __name__ == "__main__":
    main()
