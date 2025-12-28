/**
 * Example: OpenAI-compatible TTS Provider
 *
 * This example demonstrates how to implement a custom TTS provider
 * that connects to an OpenAI-compatible TTS API.
 *
 * Usage:
 *   OPENAI_API_KEY=sk-xxx node openai-tts-provider.mjs
 *
 * Or run as HTTP server:
 *   OPENAI_API_KEY=sk-xxx node openai-tts-provider.mjs --server --port 8080
 */

import http from 'node:http';

// =============================================================================
// Configuration
// =============================================================================

const OPENAI_API_KEY = process.env.OPENAI_API_KEY;
const OPENAI_BASE_URL = process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1';

const MODEL_CATALOG = {
  providerId: 'openai-tts',
  displayName: 'OpenAI TTS',
  version: '1.0.0',
  description: 'OpenAI Text-to-Speech API integration',
  capabilities: ['tts'],
  models: {
    tts: [
      {
        id: 'tts-1',
        displayName: 'TTS-1 (Standard)',
        voices: [
          { id: 'alloy', displayName: 'Alloy', gender: 'neutral' },
          { id: 'echo', displayName: 'Echo', gender: 'male' },
          { id: 'fable', displayName: 'Fable', gender: 'neutral' },
          { id: 'onyx', displayName: 'Onyx', gender: 'male' },
          { id: 'nova', displayName: 'Nova', gender: 'female', isDefault: true },
          { id: 'shimmer', displayName: 'Shimmer', gender: 'female' },
        ],
        supportedFormats: ['mp3', 'opus', 'aac', 'flac', 'wav', 'pcm'],
        isDefault: true,
      },
      {
        id: 'tts-1-hd',
        displayName: 'TTS-1 HD (High Quality)',
        voices: [
          { id: 'alloy', displayName: 'Alloy', gender: 'neutral' },
          { id: 'echo', displayName: 'Echo', gender: 'male' },
          { id: 'fable', displayName: 'Fable', gender: 'neutral' },
          { id: 'onyx', displayName: 'Onyx', gender: 'male' },
          { id: 'nova', displayName: 'Nova', gender: 'female', isDefault: true },
          { id: 'shimmer', displayName: 'Shimmer', gender: 'female' },
        ],
        supportedFormats: ['mp3', 'opus', 'aac', 'flac', 'wav', 'pcm'],
      },
    ],
  },
};

// =============================================================================
// TTS Provider Implementation
// =============================================================================

/**
 * Synthesize speech using OpenAI TTS API
 */
async function synthesize(request) {
  const {
    text,
    modelId = 'tts-1',
    voiceId = 'nova',
    outputFormat = 'mp3',
    speed = 1.0,
  } = request;

  if (!OPENAI_API_KEY) {
    throw new Error('OPENAI_API_KEY environment variable is required');
  }

  // Map format names
  const formatMap = {
    wav: 'wav',
    mp3: 'mp3',
    ogg: 'opus',
    flac: 'flac',
  };

  const response = await fetch(`${OPENAI_BASE_URL}/audio/speech`, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${OPENAI_API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: modelId,
      input: text,
      voice: voiceId,
      response_format: formatMap[outputFormat] || outputFormat,
      speed: Math.max(0.25, Math.min(4.0, speed)),
    }),
  });

  if (!response.ok) {
    const error = await response.text();
    throw new Error(`OpenAI API error: ${response.status} ${error}`);
  }

  // Return audio buffer
  const arrayBuffer = await response.arrayBuffer();
  return Buffer.from(arrayBuffer);
}

/**
 * List available voices
 */
function listVoices(modelId) {
  const models = MODEL_CATALOG.models.tts;
  const model = modelId
    ? models.find(m => m.id === modelId)
    : models.find(m => m.isDefault) || models[0];

  return { voices: model?.voices || [] };
}

// =============================================================================
// HTTP Server Mode
// =============================================================================

function createServer(port) {
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host}`);

    // CORS headers
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    try {
      // GET /v1/models - Return model catalog
      if (req.method === 'GET' && url.pathname === '/v1/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(MODEL_CATALOG));
        return;
      }

      // GET /v1/tts/voices - List voices
      if (req.method === 'GET' && url.pathname === '/v1/tts/voices') {
        const modelId = url.searchParams.get('modelId');
        const result = listVoices(modelId);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(result));
        return;
      }

      // POST /v1/tts/synthesize - Synthesize speech
      if (req.method === 'POST' && url.pathname === '/v1/tts/synthesize') {
        const body = await readBody(req);
        const request = JSON.parse(body);
        const audio = await synthesize(request);

        // Determine content type
        const format = request.outputFormat || 'mp3';
        const contentTypes = {
          wav: 'audio/wav',
          mp3: 'audio/mpeg',
          ogg: 'audio/ogg',
          flac: 'audio/flac',
        };

        res.writeHead(200, {
          'Content-Type': contentTypes[format] || 'audio/mpeg',
          'Content-Length': audio.length,
        });
        res.end(audio);
        return;
      }

      // Health check
      if (req.method === 'GET' && url.pathname === '/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'ok', provider: MODEL_CATALOG.providerId }));
        return;
      }

      // 404 for unknown routes
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Not found' }));
    } catch (error) {
      console.error('Request error:', error);
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: error.message }));
    }
  });

  server.listen(port, () => {
    console.log(`OpenAI TTS Provider listening on http://localhost:${port}`);
    console.log('');
    console.log('Endpoints:');
    console.log(`  GET  /v1/models          - Model catalog`);
    console.log(`  GET  /v1/tts/voices      - List voices`);
    console.log(`  POST /v1/tts/synthesize  - Synthesize speech`);
    console.log(`  GET  /health             - Health check`);
  });
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks).toString()));
    req.on('error', reject);
  });
}

// =============================================================================
// CLI Mode
// =============================================================================

async function runCli() {
  // Read request from stdin
  const stdin = await new Promise((resolve) => {
    let data = '';
    process.stdin.on('data', chunk => data += chunk);
    process.stdin.on('end', () => resolve(data));
  });

  const request = JSON.parse(stdin);

  // Determine action based on request
  if (request.action === 'list_models') {
    console.log(JSON.stringify(MODEL_CATALOG));
  } else if (request.action === 'list_voices') {
    console.log(JSON.stringify(listVoices(request.modelId)));
  } else if (request.action === 'synthesize' || request.text) {
    const audio = await synthesize(request);
    // Output base64-encoded audio
    console.log(JSON.stringify({
      audio: audio.toString('base64'),
      format: request.outputFormat || 'mp3',
    }));
  } else {
    console.error(JSON.stringify({ error: 'Unknown action' }));
    process.exit(1);
  }
}

// =============================================================================
// Entry Point
// =============================================================================

const args = process.argv.slice(2);

if (args.includes('--server')) {
  const portIndex = args.indexOf('--port');
  const port = portIndex >= 0 ? parseInt(args[portIndex + 1], 10) : 8080;
  createServer(port);
} else if (args.includes('--help')) {
  console.log(`
OpenAI TTS Provider - Aglit Model SPI Example

Usage:
  node openai-tts-provider.mjs [options]

Options:
  --server         Run as HTTP server
  --port <port>    Server port (default: 8080)
  --help           Show this help message

Environment:
  OPENAI_API_KEY   Required. Your OpenAI API key.
  OPENAI_BASE_URL  Optional. Custom API base URL.

Examples:
  # Run as HTTP server
  OPENAI_API_KEY=sk-xxx node openai-tts-provider.mjs --server --port 8080

  # Run as CLI (stdin/stdout)
  echo '{"text":"Hello world","voiceId":"nova"}' | OPENAI_API_KEY=sk-xxx node openai-tts-provider.mjs
`);
} else {
  runCli().catch(err => {
    console.error(JSON.stringify({ error: err.message }));
    process.exit(1);
  });
}
