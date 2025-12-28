#!/usr/bin/env node
/**
 * Mock Voice Provider - Fully Self-Contained E2E Example
 *
 * This example demonstrates a complete Model SPI implementation that works
 * without any external dependencies. It generates real audio using basic
 * waveform synthesis and returns mock transcriptions.
 *
 * Run the server:
 *   node mock-voice-provider.mjs --server --port 8080
 *
 * Test endpoints:
 *   # Get model catalog
 *   curl http://localhost:8080/v1/models
 *
 *   # Synthesize speech (returns WAV audio)
 *   curl -X POST http://localhost:8080/v1/tts/synthesize \
 *     -H "Content-Type: application/json" \
 *     -d '{"text":"Hello world","voiceId":"alice"}' \
 *     --output hello.wav
 *
 *   # Transcribe audio (mock)
 *   curl -X POST http://localhost:8080/v1/stt/transcribe \
 *     -H "Content-Type: application/json" \
 *     -d '{"audio":"<base64>"}'
 */

import http from 'node:http';
import { Buffer } from 'node:buffer';

// =============================================================================
// Configuration
// =============================================================================

const PORT = parseInt(process.env.PORT || '8080', 10);

const MODEL_CATALOG = {
  providerId: 'mock-voice',
  displayName: 'Mock Voice Provider',
  version: '1.0.0',
  description: 'Self-contained mock provider for testing Model SPI integration',
  capabilities: ['tts', 'stt'],
  models: {
    tts: [
      {
        id: 'mock-tts-v1',
        displayName: 'Mock TTS v1',
        voices: [
          { id: 'alice', displayName: 'Alice', gender: 'female', languages: ['en-US'], isDefault: true },
          { id: 'bob', displayName: 'Bob', gender: 'male', languages: ['en-US'] },
          { id: 'charlie', displayName: 'Charlie', gender: 'neutral', languages: ['en-US', 'en-GB'] },
        ],
        supportedFormats: ['wav'],
        supportedSampleRates: [16000, 22050, 44100],
        supportsSSML: false,
        supportsStreaming: false,
        maxTextLength: 5000,
        isDefault: true,
      },
    ],
    stt: [
      {
        id: 'mock-stt-v1',
        displayName: 'Mock STT v1',
        languages: ['en', 'es', 'fr', 'de', 'ja'],
        supportsDiarization: true,
        supportsTimestamps: true,
        supportsStreaming: false,
        supportedFormats: ['wav', 'mp3', 'webm'],
        maxDurationSeconds: 300,
        isDefault: true,
      },
    ],
  },
  healthEndpoint: '/health',
};

// Voice characteristics for different voices (frequency multipliers)
const VOICE_FREQUENCIES = {
  alice: { base: 220, variance: 1.2 },   // Higher pitch
  bob: { base: 110, variance: 0.8 },     // Lower pitch
  charlie: { base: 165, variance: 1.0 }, // Medium pitch
};

// =============================================================================
// Audio Generation (Pure JavaScript WAV synthesis)
// =============================================================================

/**
 * Generate a simple WAV file with synthesized speech-like audio
 * Uses basic waveform synthesis to create recognizable audio patterns
 */
function generateSpeechAudio(text, voiceId = 'alice', sampleRate = 22050, speed = 1.0) {
  const voice = VOICE_FREQUENCIES[voiceId] || VOICE_FREQUENCIES.alice;

  // Calculate duration based on text length (roughly 100ms per character)
  const baseDuration = Math.max(0.5, text.length * 0.08 / speed);
  const numSamples = Math.floor(sampleRate * baseDuration);

  // Create audio buffer
  const audioData = new Int16Array(numSamples);

  // Generate speech-like audio using multiple harmonics
  const words = text.split(/\s+/);
  const samplesPerWord = Math.floor(numSamples / Math.max(words.length, 1));

  for (let wordIdx = 0; wordIdx < words.length; wordIdx++) {
    const word = words[wordIdx];
    const wordStart = wordIdx * samplesPerWord;
    const wordEnd = Math.min(wordStart + samplesPerWord, numSamples);

    // Each word has slightly different characteristics
    const wordFreq = voice.base * (0.9 + 0.2 * (wordIdx % 3));

    for (let i = wordStart; i < wordEnd; i++) {
      const t = (i - wordStart) / sampleRate;
      const wordProgress = (i - wordStart) / (wordEnd - wordStart);

      // Envelope: attack, sustain, release
      let envelope;
      if (wordProgress < 0.1) {
        envelope = wordProgress / 0.1; // Attack
      } else if (wordProgress > 0.8) {
        envelope = (1 - wordProgress) / 0.2; // Release
      } else {
        envelope = 1.0; // Sustain
      }

      // Add some variation based on character position
      const charIdx = Math.floor(wordProgress * word.length);
      const charCode = word.charCodeAt(charIdx) || 100;
      const charVariation = 0.8 + (charCode % 50) / 100;

      // Generate multiple harmonics for richer sound
      const fundamental = Math.sin(2 * Math.PI * wordFreq * charVariation * t);
      const harmonic2 = 0.5 * Math.sin(2 * Math.PI * wordFreq * 2 * charVariation * t);
      const harmonic3 = 0.25 * Math.sin(2 * Math.PI * wordFreq * 3 * charVariation * t);

      // Add slight noise for more natural sound
      const noise = (Math.random() - 0.5) * 0.1;

      // Combine and apply envelope
      const sample = (fundamental + harmonic2 + harmonic3 + noise) * envelope * 0.3;

      // Convert to 16-bit integer
      audioData[i] = Math.max(-32768, Math.min(32767, Math.floor(sample * 32767)));
    }

    // Add small silence between words
    const silenceEnd = Math.min(wordEnd + Math.floor(sampleRate * 0.05), numSamples);
    for (let i = wordEnd; i < silenceEnd; i++) {
      audioData[i] = 0;
    }
  }

  // Create WAV file
  return createWavBuffer(audioData, sampleRate);
}

/**
 * Create a WAV file buffer from audio samples
 */
function createWavBuffer(samples, sampleRate) {
  const numChannels = 1;
  const bitsPerSample = 16;
  const byteRate = sampleRate * numChannels * (bitsPerSample / 8);
  const blockAlign = numChannels * (bitsPerSample / 8);
  const dataSize = samples.length * (bitsPerSample / 8);
  const headerSize = 44;

  const buffer = Buffer.alloc(headerSize + dataSize);
  let offset = 0;

  // RIFF header
  buffer.write('RIFF', offset); offset += 4;
  buffer.writeUInt32LE(36 + dataSize, offset); offset += 4;
  buffer.write('WAVE', offset); offset += 4;

  // fmt subchunk
  buffer.write('fmt ', offset); offset += 4;
  buffer.writeUInt32LE(16, offset); offset += 4; // Subchunk1Size (16 for PCM)
  buffer.writeUInt16LE(1, offset); offset += 2;  // AudioFormat (1 = PCM)
  buffer.writeUInt16LE(numChannels, offset); offset += 2;
  buffer.writeUInt32LE(sampleRate, offset); offset += 4;
  buffer.writeUInt32LE(byteRate, offset); offset += 4;
  buffer.writeUInt16LE(blockAlign, offset); offset += 2;
  buffer.writeUInt16LE(bitsPerSample, offset); offset += 2;

  // data subchunk
  buffer.write('data', offset); offset += 4;
  buffer.writeUInt32LE(dataSize, offset); offset += 4;

  // Write samples
  for (let i = 0; i < samples.length; i++) {
    buffer.writeInt16LE(samples[i], offset);
    offset += 2;
  }

  return buffer;
}

// =============================================================================
// TTS Implementation
// =============================================================================

function synthesize(request) {
  const {
    text = 'Hello, this is a test.',
    voiceId = 'alice',
    sampleRate = 22050,
    speed = 1.0,
  } = request;

  console.log(`[TTS] Synthesizing: "${text.substring(0, 50)}..." with voice: ${voiceId}`);

  const audio = generateSpeechAudio(text, voiceId, sampleRate, speed);
  const durationMs = Math.floor((audio.length - 44) / (sampleRate * 2) * 1000);

  return {
    audio,
    format: 'wav',
    sampleRate,
    durationMs,
    characterCount: text.length,
  };
}

function listVoices(modelId) {
  const model = MODEL_CATALOG.models.tts.find(m => m.id === modelId)
    || MODEL_CATALOG.models.tts[0];
  return { voices: model?.voices || [] };
}

// =============================================================================
// STT Implementation (Mock)
// =============================================================================

function transcribe(request) {
  const {
    audio,
    audioUrl,
    language = 'en',
    diarize = false,
    timestamps = 'segment',
  } = request;

  // In a real implementation, this would process the audio
  // For the mock, we return a sample transcription

  console.log(`[STT] Transcribing audio (diarize: ${diarize}, lang: ${language})`);

  // Generate mock transcription based on audio size
  const audioSize = audio ? Buffer.from(audio, 'base64').length : 1000;
  const estimatedDuration = audioSize / (16000 * 2); // Rough estimate for 16kHz mono

  const mockTexts = [
    "Hello, this is a test transcription.",
    "The quick brown fox jumps over the lazy dog.",
    "Welcome to the mock voice provider demonstration.",
    "This audio has been successfully processed.",
  ];

  const text = mockTexts[Math.floor(Math.random() * mockTexts.length)];

  const response = {
    text,
    language,
    languageConfidence: 0.95,
    durationSeconds: estimatedDuration,
  };

  if (timestamps !== 'none') {
    response.segments = [
      {
        text,
        start: 0,
        end: estimatedDuration,
        confidence: 0.92,
      },
    ];

    if (timestamps === 'word') {
      const words = text.split(' ');
      const wordDuration = estimatedDuration / words.length;
      response.segments[0].words = words.map((word, i) => ({
        word,
        start: i * wordDuration,
        end: (i + 1) * wordDuration,
        confidence: 0.9 + Math.random() * 0.1,
      }));
    }
  }

  if (diarize) {
    response.speakers = ['SPEAKER_00', 'SPEAKER_01'];
    response.speakerCount = 2;
    if (response.segments) {
      response.segments[0].speaker = 'SPEAKER_00';
    }
  }

  return response;
}

// =============================================================================
// HTTP Server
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

    console.log(`[${req.method}] ${url.pathname}`);

    try {
      // Health check
      if (req.method === 'GET' && url.pathname === '/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          status: 'ok',
          provider: MODEL_CATALOG.providerId,
          uptime: process.uptime(),
        }));
        return;
      }

      // Model catalog
      if (req.method === 'GET' && url.pathname === '/v1/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(MODEL_CATALOG));
        return;
      }

      // List voices
      if (req.method === 'GET' && url.pathname === '/v1/tts/voices') {
        const modelId = url.searchParams.get('modelId');
        const result = listVoices(modelId);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(result));
        return;
      }

      // Synthesize speech
      if (req.method === 'POST' && url.pathname === '/v1/tts/synthesize') {
        const body = await readBody(req);
        const request = JSON.parse(body);
        const result = synthesize(request);

        res.writeHead(200, {
          'Content-Type': 'audio/wav',
          'Content-Length': result.audio.length,
          'X-Duration-Ms': result.durationMs.toString(),
          'X-Character-Count': result.characterCount.toString(),
        });
        res.end(result.audio);
        return;
      }

      // Transcribe audio
      if (req.method === 'POST' && url.pathname === '/v1/stt/transcribe') {
        const contentType = req.headers['content-type'] || '';

        let request;
        if (contentType.startsWith('application/json')) {
          const body = await readBody(req);
          request = JSON.parse(body);
        } else if (contentType.startsWith('audio/')) {
          const audioBuffer = await readBinaryBody(req);
          request = {
            audio: audioBuffer.toString('base64'),
            audioFormat: contentType.split('/')[1] || 'wav',
          };
        } else {
          throw new Error('Unsupported content type');
        }

        const result = transcribe(request);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(result));
        return;
      }

      // 404
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Not found', path: url.pathname }));

    } catch (error) {
      console.error('Request error:', error);
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: error.message }));
    }
  });

  server.listen(port, () => {
    console.log(`
╔══════════════════════════════════════════════════════════════╗
║           Mock Voice Provider - Model SPI Example            ║
╠══════════════════════════════════════════════════════════════╣
║  Server running at: http://localhost:${port.toString().padEnd(25)}║
║                                                              ║
║  Endpoints:                                                  ║
║    GET  /v1/models           - Model catalog                 ║
║    GET  /v1/tts/voices       - List voices                   ║
║    POST /v1/tts/synthesize   - Generate speech (returns WAV) ║
║    POST /v1/stt/transcribe   - Transcribe audio              ║
║    GET  /health              - Health check                  ║
║                                                              ║
║  Test commands:                                              ║
║    curl http://localhost:${port}/v1/models | jq .${' '.repeat(16)}║
║                                                              ║
║    curl -X POST http://localhost:${port}/v1/tts/synthesize \\  ║
║      -H "Content-Type: application/json" \\                   ║
║      -d '{"text":"Hello world","voiceId":"alice"}' \\         ║
║      --output hello.wav                                      ║
╚══════════════════════════════════════════════════════════════╝
`);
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

function readBinaryBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

// =============================================================================
// CLI Mode
// =============================================================================

async function runCli() {
  const stdin = await new Promise((resolve) => {
    let data = '';
    process.stdin.on('data', chunk => data += chunk);
    process.stdin.on('end', () => resolve(data));
  });

  const request = JSON.parse(stdin);

  if (request.action === 'list_models') {
    console.log(JSON.stringify(MODEL_CATALOG));
  } else if (request.action === 'list_voices') {
    console.log(JSON.stringify(listVoices(request.modelId)));
  } else if (request.action === 'synthesize' || request.text) {
    const result = synthesize(request);
    console.log(JSON.stringify({
      audio: result.audio.toString('base64'),
      format: result.format,
      sampleRate: result.sampleRate,
      durationMs: result.durationMs,
    }));
  } else if (request.action === 'transcribe' || request.audio) {
    const result = transcribe(request);
    console.log(JSON.stringify(result));
  } else {
    console.error(JSON.stringify({ error: 'Unknown action' }));
    process.exit(1);
  }
}

// =============================================================================
// Entry Point
// =============================================================================

const args = process.argv.slice(2);

if (args.includes('--help') || args.includes('-h')) {
  console.log(`
Mock Voice Provider - Aglit Model SPI E2E Example

A fully self-contained example that generates real audio without external dependencies.

Usage:
  node mock-voice-provider.mjs [options]

Options:
  --server         Run as HTTP server (default)
  --port <port>    Server port (default: 8080)
  --help, -h       Show this help message

Examples:
  # Start the server
  node mock-voice-provider.mjs --server --port 8080

  # Test TTS (generates actual WAV audio)
  curl -X POST http://localhost:8080/v1/tts/synthesize \\
    -H "Content-Type: application/json" \\
    -d '{"text":"Hello, this is a test!","voiceId":"alice"}' \\
    --output test.wav

  # Play the audio (macOS)
  afplay test.wav

  # Test STT
  curl -X POST http://localhost:8080/v1/stt/transcribe \\
    -H "Content-Type: application/json" \\
    -d '{"audio":"","diarize":true}'

  # Run as CLI (stdin/stdout)
  echo '{"text":"Hello"}' | node mock-voice-provider.mjs
`);
  process.exit(0);
}

if (args.includes('--server') || args.length === 0) {
  const portIndex = args.indexOf('--port');
  const port = portIndex >= 0 ? parseInt(args[portIndex + 1], 10) : PORT;
  createServer(port);
} else {
  runCli().catch(err => {
    console.error(JSON.stringify({ error: err.message }));
    process.exit(1);
  });
}
