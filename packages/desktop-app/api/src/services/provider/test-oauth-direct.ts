import Anthropic from '@anthropic-ai/sdk';
import { execSync } from 'child_process';

async function testOAuthDirect() {
  // Get OAuth token from keychain
  const credsJson = execSync('security find-generic-password -s "Claude Code-credentials" -w', { encoding: 'utf-8' });
  const creds = JSON.parse(credsJson);
  const token = creds.claudeAiOauth.accessToken;

  console.log('Token prefix:', token.substring(0, 25) + '...');

  const start = Date.now();

  // Try with authToken option and beta headers
  const client = new Anthropic({
    authToken: token,
    defaultHeaders: {
      'anthropic-beta': 'oauth-2025-04-20',
      'x-service-name': 'claude-code',
      'User-Agent': 'claude-code/2.1.5'
    }
  });

  try {
    const message = await client.messages.create({
      model: 'claude-sonnet-4-20250514',
      max_tokens: 50,
      messages: [{ role: 'user', content: 'say hi' }]
    });
    console.log('Response:', (message.content[0] as any).text);
    console.log('Time:', Date.now() - start, 'ms');
  } catch (err: any) {
    console.log('Error:', err.message);
    console.log('Status:', err.status);
    console.log('Time:', Date.now() - start, 'ms');
  }
}

testOAuthDirect();
