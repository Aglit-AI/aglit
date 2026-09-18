"""Loopback inference backend using Hermes credential pools, never an agent loop.

Run with Hermes's Python environment. Upstream credentials remain in HERMES_HOME;
the Aglit gateway is the only client and retains signed ingress and usage logging.
"""
from __future__ import annotations

import asyncio
import hmac
import json
import os
from pathlib import Path

from aiohttp import ClientSession, ClientTimeout, web
from agent.credential_pool import CredentialPool, load_pool
from hermes_cli.auth import _decode_jwt_claims

DROP_HEADERS = {'authorization', 'host', 'content-length', 'connection',
                'transfer-encoding', 'content-encoding', 'chatgpt-account-id', 'cookie'}
FORMATS = {'responses': '/responses', 'chat_completions': '/chat/completions'}


def error(status, message):
    return web.json_response({'error': {'type': 'provider_error', 'message': message}}, status=status)


def refresh_failed_credential(pool, entry, bearer):
    current = next((e for e in pool.entries() if e.id == entry.id), None)
    if current is not None and current.runtime_api_key != bearer:
        return current
    refreshed = pool.try_refresh_matching(api_key_hint=bearer)
    if refreshed is not None:
        return refreshed
    current = next((e for e in pool.entries() if e.id == entry.id), None)
    return current if current is not None and current.runtime_api_key != bearer else None


class CredentialBackend:
    def __init__(self, routes, client_key, pool_loader=load_pool):
        if not client_key:
            raise ValueError('A private gateway credential is required')
        self.client_key = client_key
        self.routes = routes
        self.pool_loader = pool_loader
        self.pools = {}
        self.affinity = {}
        seen = set()
        for route in routes:
            if route['format'] not in FORMATS or not route['models'] or not route.get('pools'):
                raise ValueError('Every route requires models, format and authorized account pools')
            for model in route['models']:
                key = (model, route['format'])
                if key in seen:
                    raise ValueError('Ambiguous model/format route')
                seen.add(key)

    def get_pool(self, route, pool_id):
        allowed = route['pools'].get(pool_id)
        if not allowed:
            raise PermissionError('Account pool is not authorized for this route')
        cache_key = (route['id'], pool_id)
        if cache_key not in self.pools:
            full = self.pool_loader(route['provider'])
            if full is None:
                raise LookupError('No provider credentials available')
            entries = [entry for entry in full.entries() if '*' in allowed or entry.id in allowed]
            if not entries:
                raise LookupError('No authorized provider credentials available')
            # Hermes persists a merge, retaining other pools' entries. OAuth refresh
            # uses its auth-store file lock and adopts concurrently refreshed tokens.
            self.pools[cache_key] = CredentialPool(route['provider'], entries)
        return self.pools[cache_key]

    async def handle(self, request):
        if not hmac.compare_digest(request.headers.get('authorization', ''), f'Bearer {self.client_key}'):
            return error(401, 'Gateway authentication required')
        try:
            body = await request.read()
            payload = json.loads(body)
            if not isinstance(payload, dict) or not isinstance(payload.get('model'), str):
                return error(400, 'A JSON inference request with a model is required')
            model = payload['model']
        except (ValueError, KeyError, TypeError):
            return error(400, 'A JSON inference request with a model is required')
        path = request.path.removeprefix('/v1')
        route = next((r for r in self.routes if model in r['models'] and FORMATS[r['format']] == path), None)
        if route is None:
            return error(400, 'Model/API format is not configured')
        pool_id = request.headers.get('x-aglit-model-account-pool-id', 'default')
        try:
            pool = await asyncio.to_thread(self.get_pool, route, pool_id)
        except PermissionError:
            return error(403, 'Account pool is not authorized for this route')
        except LookupError:
            return error(429, 'No healthy provider credentials available')
        affinity_key = (route['id'], pool_id, request.headers.get('x-aglit-session-id', ''))
        preferred = self.affinity.get(affinity_key)
        # Reuse the successful entry when it remains healthy. Otherwise Hermes
        # selects/refreshes from the complete authorized pool.
        entry = next((e for e in pool.entries() if e.id == preferred and e.last_status in (None, 'ok')), None)
        if entry is not None:
            entry = await asyncio.to_thread(CredentialPool(route['provider'], [entry]).select)
        if entry is None:
            entry = await asyncio.to_thread(pool.select, model=model)
        attempted = set()
        timeout = ClientTimeout(total=None, sock_connect=15, sock_read=300)
        async with ClientSession(timeout=timeout, auto_decompress=True) as client:
            while entry is not None:
                bearer = entry.runtime_api_key
                if not bearer or bearer in attempted:
                    break
                attempted.add(bearer)
                base = (route.get('baseUrl') or entry.runtime_base_url or '').rstrip('/')
                if not base:
                    return error(503, 'Provider endpoint is not configured')
                headers = {k: v for k, v in request.headers.items()
                           if k.lower() not in DROP_HEADERS and not k.lower().startswith('x-aglit-')}
                headers['Authorization'] = f'Bearer {bearer}'
                if route['provider'] == 'openai-codex':
                    claims = _decode_jwt_claims(bearer).get('https://api.openai.com/auth', {})
                    account = claims.get('chatgpt_account_id') if isinstance(claims, dict) else None
                    if account:
                        headers['ChatGPT-Account-Id'] = account
                try:
                    upstream = await client.post(base + path + ('?' + request.query_string if request.query_string else ''), data=body, headers=headers, allow_redirects=False)
                except (OSError, asyncio.TimeoutError):
                    return error(502, 'Provider connection failed')
                if upstream.status in (401, 402, 429):
                    status = upstream.status
                    text = (await upstream.content.read(8192)).decode('utf-8', errors='replace')
                    upstream.close()
                    refreshed = await asyncio.to_thread(refresh_failed_credential, pool, entry, bearer) if status == 401 else None
                    if refreshed is not None and refreshed.runtime_api_key != bearer:
                        entry = refreshed
                    else:
                        entry = await asyncio.to_thread(pool.mark_exhausted_and_rotate,
                            status_code=status, credential_id=entry.id,
                            error_context={'message': text}, model=model)
                    # A foreign account cannot resolve server-side continuation IDs.
                    if payload.get('previous_response_id'):
                        break
                    continue
                response_headers = {k: v for k, v in upstream.headers.items() if k.lower() not in DROP_HEADERS and not k.lower().startswith('x-aglit-')}
                response_headers.update({'x-aglit-model-route': model,
                    'x-aglit-routed-provider': route['provider'], 'x-aglit-routed-account-id': entry.id,
                    'x-aglit-upstream-attempts': str(len(attempted))})
                response = web.StreamResponse(status=upstream.status, headers=response_headers)
                if upstream.status < 400 and affinity_key[2]:
                    if len(self.affinity) >= 10000:
                        self.affinity.pop(next(iter(self.affinity)))
                    self.affinity[affinity_key] = entry.id
                await response.prepare(request)
                try:
                    async for chunk in upstream.content.iter_any():
                        await response.write(chunk)
                    await response.write_eof()
                finally:
                    upstream.close()
                return response
        return error(429, 'All authorized provider accounts are exhausted')

    def app(self):
        app = web.Application(client_max_size=10_000_000)
        async def health(_):
            return web.json_response({'ok': True, 'backend': 'hermes-credentials'})
        app.router.add_get('/health', health)
        app.router.add_post('/v1/{tail:.*}', self.handle)
        return app


def main():
    key_path = Path(os.environ['HERMES_PROXY_CLIENT_KEY_FILE'])
    if key_path.is_symlink() or not key_path.is_file() or key_path.stat().st_mode & 0o077:
        raise ValueError('Gateway credential file must be owner-only')
    routes = json.loads(Path(os.environ['HERMES_PROXY_ROUTES_FILE']).read_text())
    web.run_app(CredentialBackend(routes, key_path.read_text().strip()).app(),
                host='127.0.0.1', port=int(os.environ.get('HERMES_PROXY_PORT', '8645')),
                access_log=None, print=None)


if __name__ == '__main__':
    main()
