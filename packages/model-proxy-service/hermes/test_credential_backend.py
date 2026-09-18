"""Real Hermes pool/refresh persistence with local HTTP inference fixtures only."""
import os
import tempfile
import shutil
import base64
import time
import json
import unittest
from pathlib import Path
from unittest.mock import patch

HOME = tempfile.mkdtemp(prefix='hermes-credential-test-')
os.environ['HERMES_HOME'] = HOME
from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer
from agent.credential_pool import CredentialPool, PooledCredential
from credential_backend import CredentialBackend


def token(account, suffix=''):
    claims = {'exp': int(time.time()) + 3600, 'https://api.openai.com/auth': {'chatgpt_account_id': account}, 'nonce': suffix}
    return 'e30.' + base64.urlsafe_b64encode(json.dumps(claims).encode()).decode().rstrip('=') + '.test'


class BackendTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        Path(HOME, 'auth.json').write_text('{}')
        self.calls = []
        self.status_a = 429
        self.tokens = {'a': token('a'), 'b': token('b')}
        async def upstream(request):
            body = await request.read()
            self.calls.append((request.headers['authorization'], request.headers.get('chatgpt-account-id'), body, request.headers.get('x-aglit-session-id')))
            if request.headers['authorization'] == 'Bearer ' + self.tokens['a']:
                return web.Response(status=self.status_a, text='upstream failure')
            if json.loads(body).get('input') == 'invalid':
                return web.Response(status=400, text='validation failed')
            return web.Response(text='data: {"type":"response.completed","response":{"model":"test-model","output":[]}}\n\n', content_type='text/event-stream')
        app = web.Application(); app.router.add_post('/responses', upstream)
        self.upstream = TestServer(app); await self.upstream.start_server()
        entries = [PooledCredential(provider='openai-codex', id=name, label=name,
            auth_type='oauth', priority=i, source='manual:device_code', access_token=value, refresh_token='fixture-refresh-' + name)
            for i, (name, value) in enumerate(self.tokens.items())]
        self.backend = CredentialBackend([{'id':'codex', 'provider':'openai-codex', 'models':['test-model'], 'format':'responses',
            'baseUrl':str(self.upstream.make_url('/')).rstrip('/'), 'pools':{'default':['a','b'], 'restricted':['b']}}],
            'private-fixture-key', pool_loader=lambda _: CredentialPool('openai-codex', entries))
        self.client = TestClient(TestServer(self.backend.app())); await self.client.start_server()

    async def asyncTearDown(self):
        await self.client.close(); await self.upstream.close()

    async def request(self, body=None, **headers):
        return await self.client.post('/v1/responses', data=json.dumps(body or {'model':'test-model','input':'hello','tools':[{'type':'custom','name':'exec_command'}]}),
            headers={'authorization':'Bearer private-fixture-key', 'content-type':'application/json', **headers})

    async def test_quota_rotation_preserves_native_tools_and_strips_identity_headers(self):
        response = await self.request(**{'chatgpt-account-id':'spoofed', 'x-aglit-session-id':'chat'})
        self.assertEqual(response.status, 200); await response.read()
        self.assertEqual(response.headers['x-aglit-routed-account-id'], 'b')
        self.assertEqual(response.headers['x-aglit-upstream-attempts'], '2')
        self.assertEqual([call[1] for call in self.calls], ['a','b'])
        self.assertEqual(self.calls[0][2], self.calls[1][2])
        self.assertTrue(all(call[3] is None for call in self.calls))
        again = await self.request(**{'x-aglit-session-id':'chat'}); await again.read()
        self.assertEqual(len(self.calls), 3)
        self.assertEqual(again.headers['x-aglit-routed-account-id'], 'b')
        persisted = json.loads(Path(HOME, 'auth.json').read_text())['credential_pool']['openai-codex']
        self.assertEqual(next(row for row in persisted if row['id']=='a')['last_status'], 'exhausted')

    async def test_refreshes_failed_oauth_grant_and_persists_rotated_pair(self):
        self.status_a = 401
        refreshed = token('a', 'refreshed')
        with patch('hermes_cli.auth.refresh_codex_oauth_pure', return_value={'access_token':refreshed,'refresh_token':'rotated-fixture','last_refresh':'2026-09-18T00:00:00Z'}) as refresh:
            response = await self.request(); self.assertEqual(response.status, 200); await response.read()
            refresh.assert_called_once()
        persisted = json.loads(Path(HOME,'auth.json').read_text())['credential_pool']['openai-codex']
        row = next(row for row in persisted if row['id']=='a')
        self.assertEqual(row['access_token'], refreshed); self.assertEqual(row['refresh_token'], 'rotated-fixture')
        self.assertEqual(response.headers['x-aglit-routed-account-id'], 'a')

    async def test_auth_and_pool_restrictions_prevent_upstream_access(self):
        unauthenticated = await self.client.post('/v1/responses', json={'model':'test-model'})
        self.assertEqual(unauthenticated.status, 401)
        denied = await self.request(**{'x-aglit-model-account-pool-id':'unknown'})
        self.assertEqual(denied.status, 403); self.assertEqual(self.calls, [])
        restricted = await self.request(**{'x-aglit-model-account-pool-id':'restricted'})
        self.assertEqual(restricted.status, 200); await restricted.read()
        self.assertEqual([call[1] for call in self.calls], ['b'])

    async def test_validation_errors_do_not_rotate_and_stateful_ids_do_not_cross_accounts(self):
        restricted = await self.request({'model':'test-model','input':'invalid'}, **{'x-aglit-model-account-pool-id':'restricted'})
        self.assertEqual(restricted.status, 400); self.assertEqual(await restricted.text(), 'validation failed')
        self.calls.clear()
        stateful = await self.request({'model':'test-model','previous_response_id':'foreign-id','input':'next'})
        self.assertEqual(stateful.status, 429); self.assertEqual(len(self.calls), 1)


if __name__ == '__main__':
    try: unittest.main()
    finally: shutil.rmtree(HOME, ignore_errors=True)
