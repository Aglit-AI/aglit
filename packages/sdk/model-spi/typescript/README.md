# Aglit Model SPI

Service Provider Interface for pluggable AI models in Aglit.

## Overview

The Model SPI allows you to integrate custom TTS, STT, Vision, and Embedding models into Aglit. You can implement providers that connect to:

- Cloud APIs (OpenAI, ElevenLabs, Google Cloud, etc.)
- Self-hosted models (Whisper, Coqui TTS, etc.)
- Local inference (ONNX, llama.cpp, etc.)

## Capabilities

| Capability | Description |
|------------|-------------|
| `tts` | Text-to-Speech synthesis |
| `stt` | Speech-to-Text transcription |
| `vision` | Image analysis and understanding |
| `embedding` | Vector embedding generation |

## Transport Options

### HTTP Transport

Run your provider as an HTTP server:

```typescript
const transport = {
  type: 'http',
  baseUrl: 'http://localhost:8080',
  headers: [
    { name: 'Authorization', value: 'Bearer sk-xxx' }
  ],
  timeout: 30000
};
```

### Stdio Transport

Run your provider as a CLI process:

```typescript
const transport = {
  type: 'stdio',
  command: 'python',
  args: ['-m', 'my_tts_provider'],
  env: { MODEL_PATH: '/models/tts' }
};
```

## API Endpoints

### Model Discovery

```
GET /v1/models
```

Returns a catalog of all available models:

```json
{
  "providerId": "my-provider",
  "displayName": "My Custom Provider",
  "capabilities": ["tts", "stt"],
  "models": {
    "tts": [
      {
        "id": "tts-hd",
        "displayName": "HD Voice",
        "voices": [
          { "id": "nova", "displayName": "Nova", "gender": "female" }
        ],
        "isDefault": true
      }
    ],
    "stt": [
      {
        "id": "whisper-large",
        "displayName": "Whisper Large",
        "languages": ["en", "es", "fr"],
        "isDefault": true
      }
    ]
  }
}
```

### TTS - Synthesize Speech

```
POST /v1/tts/synthesize
Content-Type: application/json

{
  "text": "Hello, welcome to Aglit!",
  "modelId": "tts-hd",
  "voiceId": "nova",
  "language": "en-US",
  "outputFormat": "wav",
  "speed": 1.0
}
```

Response: Binary audio or JSON with base64-encoded audio.

### TTS - List Voices

```
GET /v1/tts/voices?modelId=tts-hd
```

### STT - Transcribe Audio

```
POST /v1/stt/transcribe
Content-Type: application/json

{
  "audio": "<base64-encoded-audio>",
  "audioFormat": "wav",
  "modelId": "whisper-large",
  "language": "en",
  "diarize": true,
  "timestamps": "segment"
}
```

Response:

```json
{
  "text": "Hello, this is a test.",
  "language": "en",
  "durationSeconds": 2.5,
  "segments": [
    {
      "text": "Hello, this is a test.",
      "start": 0.0,
      "end": 2.5,
      "speaker": "SPEAKER_00"
    }
  ]
}
```

### Vision - Analyze Image

```
POST /v1/vision/analyze
Content-Type: application/json

{
  "images": [
    { "url": "https://example.com/photo.jpg" }
  ],
  "modelId": "vision-pro",
  "task": "describe",
  "prompt": "Describe this image in detail"
}
```

### Embedding - Generate Vectors

```
POST /v1/embedding/generate
Content-Type: application/json

{
  "input": ["Hello world", "Goodbye world"],
  "modelId": "text-embed-3",
  "inputType": "text",
  "normalize": true
}
```

## Examples

### Quick Start: Mock Voice Provider (No Dependencies)

The mock provider is a fully self-contained example that generates real audio without any external APIs:

```bash
cd packages/sdk/model-spi/typescript/examples

# Start the mock server
node mock-voice-provider.mjs --server --port 8080

# In another terminal, test the endpoints:

# 1. Get model catalog
curl http://localhost:8080/v1/models | jq .

# 2. List available voices
curl http://localhost:8080/v1/tts/voices | jq .

# 3. Synthesize speech (generates actual WAV audio!)
curl -X POST http://localhost:8080/v1/tts/synthesize \
  -H "Content-Type: application/json" \
  -d '{"text":"Hello, this is a test!","voiceId":"alice"}' \
  --output hello.wav

# 4. Play the audio (macOS)
afplay hello.wav

# 5. Test transcription
curl -X POST http://localhost:8080/v1/stt/transcribe \
  -H "Content-Type: application/json" \
  -d '{"audio":"SGVsbG8=","diarize":true}' | jq .
```

### Run E2E Test Suite

```bash
cd packages/sdk/model-spi/typescript/examples
./test-e2e.sh
```

This runs automated tests for all endpoints and plays the generated audio.

### OpenAI TTS Provider (Requires API Key)

```bash
# Run as HTTP server
OPENAI_API_KEY=sk-xxx node examples/openai-tts-provider.mjs --server --port 8080

# Test synthesis
curl -X POST http://localhost:8080/v1/tts/synthesize \
  -H "Content-Type: application/json" \
  -d '{"text":"Hello world","voiceId":"nova"}' \
  --output hello.mp3
```

### OpenAI STT Provider (Requires API Key)

```bash
# Run as HTTP server
OPENAI_API_KEY=sk-xxx node examples/openai-stt-provider.mjs --server --port 8081

# Test transcription
curl -X POST http://localhost:8081/v1/stt/transcribe \
  -H "Content-Type: audio/wav" \
  --data-binary @audio.wav
```

## TypeScript Types

```typescript
import type {
  // Core types
  ModelCatalog,
  ModelProviderTransport,
  ModelCapability,

  // TTS types
  TTSModel,
  Voice,
  TTSSynthesizeRequest,
  TTSSynthesizeResponse,
  TTSProvider,

  // STT types
  STTModel,
  STTTranscribeRequest,
  STTTranscribeResponse,
  STTProvider,

  // Vision types
  VisionModel,
  VisionAnalyzeRequest,
  VisionAnalyzeResponse,
  VisionProvider,

  // Embedding types
  EmbeddingModel,
  EmbeddingRequest,
  EmbeddingResponse,
  EmbeddingProvider,
} from '@aglit-ai/model-spi';
```

## Registering a Custom Provider

In Aglit settings, add your custom provider:

1. Go to **Settings > Voice & Avatar**
2. Click **Add Custom Provider**
3. Enter the provider endpoint URL
4. Configure authentication (if needed)
5. Select the model and voice

## Authentication

Providers can require authentication:

```json
{
  "authType": "api_key",
  "authConfig": {
    "apiKeyHeader": "Authorization",
    "apiKeyPrefix": "Bearer"
  }
}
```

For custom authentication:

```json
{
  "authType": "custom",
  "authConfig": {
    "customFields": [
      {
        "id": "region",
        "label": "Region",
        "type": "select",
        "options": ["us-east-1", "eu-west-1", "ap-northeast-1"]
      },
      {
        "id": "api_key",
        "label": "API Key",
        "type": "password",
        "required": true
      }
    ]
  }
}
```

## OpenAPI Schema

The full OpenAPI schema is available at:

```
packages/types/schema/model-spi.openapi.yaml
```

Use it to generate client libraries in any language.
