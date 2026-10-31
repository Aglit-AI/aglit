# Model SPI (Custom Endpoints)

The Model SPI allows you to connect custom AI model providers for TTS, STT, Vision, and Embedding capabilities.

**OpenAPI Specification**: `@aglit-ai/types/schema/model-spi.openapi.yaml`

## Capabilities

| Capability | Description |
|------------|-------------|
| `tts` | Text-to-Speech synthesis |
| `stt` | Speech-to-Text transcription |
| `vision` | Image analysis and understanding |
| `embedding` | Vector embedding generation |

## Transport Options

### HTTP Transport

Standard REST endpoints with JSON/binary responses.

```yaml
transport:
  type: http
  baseUrl: https://your-provider.com
  headers:
    - name: Authorization
      value: Bearer your-api-key
  timeout: 30000
```

### STDIO Transport

CLI-based providers reading/writing to stdin/stdout (JSON-RPC style).

```yaml
transport:
  type: stdio
  command: python
  args: ["-m", "your_provider"]
  env:
    API_KEY: your-api-key
```

---

## Model Discovery

All providers must implement the model discovery endpoint:

```
GET /v1/models
```

### Response: ModelCatalog

```json
{
  "providerId": "my-voice-provider",
  "displayName": "My Voice Provider",
  "version": "1.0.0",
  "capabilities": ["tts", "stt"],
  "models": {
    "tts": [
      {
        "id": "tts-hd",
        "displayName": "HD Voice",
        "voices": [
          { "id": "nova", "displayName": "Nova (Female)", "languages": ["en-US", "en-GB"] },
          { "id": "onyx", "displayName": "Onyx (Male)", "languages": ["en-US"] }
        ],
        "isDefault": true
      }
    ],
    "stt": [
      {
        "id": "whisper-large",
        "displayName": "Whisper Large",
        "languages": ["en", "es", "fr", "de", "ja", "zh"],
        "isDefault": true
      }
    ]
  }
}
```

---

## Text-to-Speech (TTS)

### Synthesize Speech

```
POST /v1/tts/synthesize
Content-Type: application/json
```

**Request:**

```json
{
  "text": "Hello, welcome to Aglit AI!",
  "modelId": "tts-hd",
  "voiceId": "nova",
  "language": "en-US",
  "outputFormat": "wav",
  "sampleRate": 24000,
  "speed": 1.0,
  "pitch": 0
}
```

**Response (Binary):**

```
Content-Type: audio/wav
[raw audio bytes]
```

**Response (JSON):**

```json
{
  "audio": "UklGRi...",
  "format": "wav",
  "sampleRate": 24000,
  "durationMs": 2500
}
```

### List Voices

```
GET /v1/tts/voices?modelId=tts-hd
```

```json
{
  "voices": [
    {
      "id": "nova",
      "displayName": "Nova (Female)",
      "gender": "female",
      "languages": ["en-US", "en-GB"],
      "styles": ["cheerful", "professional"],
      "previewUrl": "https://example.com/nova-preview.mp3"
    }
  ]
}
```

---

## Speech-to-Text (STT)

### Transcribe Audio

```
POST /v1/stt/transcribe
```

**Request (Binary):**

```
Content-Type: audio/wav
[raw audio bytes]
```

**Request (JSON):**

```json
{
  "audio": "UklGRi...",
  "audioFormat": "wav",
  "modelId": "whisper-large",
  "language": "en",
  "diarize": true,
  "numSpeakers": 2,
  "timestamps": "word"
}
```

**Response:**

```json
{
  "text": "Hello world, how are you today?",
  "language": "en",
  "languageConfidence": 0.98,
  "durationSeconds": 3.5,
  "segments": [
    {
      "text": "Hello world,",
      "start": 0.0,
      "end": 1.2,
      "speaker": "SPEAKER_00",
      "words": [
        { "word": "Hello", "start": 0.0, "end": 0.5, "confidence": 0.99 },
        { "word": "world,", "start": 0.6, "end": 1.2, "confidence": 0.97 }
      ]
    }
  ]
}
```

### Real-time Streaming (SSE)

```
POST /v1/stt/stream
```

```json
{
  "modelId": "whisper-large",
  "sampleRate": 16000,
  "encoding": "pcm_s16le",
  "interimResults": true
}
```

**SSE Events:**

```
event: partial
data: {"type": "partial", "text": "Hello wor", "confidence": 0.85}

event: final
data: {"type": "final", "text": "Hello world", "isFinal": true, "confidence": 0.98}
```

---

## Vision Analysis

```
POST /v1/vision/analyze
```

**Request:**

```json
{
  "images": [
    { "url": "https://example.com/photo.jpg" }
  ],
  "modelId": "vision-pro",
  "task": "describe",
  "prompt": "Describe this image in detail",
  "detailLevel": "high"
}
```

**Response:**

```json
{
  "results": [
    {
      "imageIndex": 0,
      "description": "A sunny beach with palm trees...",
      "objects": [
        { "label": "palm tree", "confidence": 0.95, "boundingBox": { "x": 0.1, "y": 0.2, "width": 0.3, "height": 0.6 } }
      ]
    }
  ]
}
```

### Tasks

| Task | Description |
|------|-------------|
| `describe` | General image description |
| `ocr` | Extract text from image |
| `detect` | Object detection with bounding boxes |
| `classify` | Image classification with labels |
| `custom` | Custom prompt-based analysis |

---

## Embedding Generation

```
POST /v1/embedding/generate
```

**Request:**

```json
{
  "input": ["The quick brown fox", "jumps over the lazy dog"],
  "modelId": "text-embed-3",
  "inputType": "text",
  "normalize": true
}
```

**Response:**

```json
{
  "embeddings": [
    { "index": 0, "embedding": [0.123, -0.456, 0.789, ...] },
    { "index": 1, "embedding": [0.234, -0.567, 0.890, ...] }
  ],
  "model": "text-embed-3",
  "totalTokens": 15
}
```

---

## Example: Python TTS Provider

```python
from flask import Flask, request, Response
import json

app = Flask(__name__)

@app.route('/v1/models', methods=['GET'])
def list_models():
    return {
        "providerId": "my-tts",
        "displayName": "My TTS Provider",
        "capabilities": ["tts"],
        "models": {
            "tts": [{
                "id": "default",
                "displayName": "Default Voice",
                "voices": [
                    {"id": "voice-1", "displayName": "Voice 1"}
                ],
                "isDefault": True
            }]
        }
    }

@app.route('/v1/tts/synthesize', methods=['POST'])
def synthesize():
    data = request.json
    text = data.get('text', '')

    # Your TTS synthesis logic here
    audio_bytes = synthesize_speech(text)

    return Response(audio_bytes, mimetype='audio/wav')

if __name__ == '__main__':
    app.run(port=8080)
```

---

## Example: Node.js STT Provider

```typescript
import http from 'node:http';

interface STTRequest {
  audio?: string;
  audioFormat?: string;
  modelId?: string;
  language?: string;
}

const server = http.createServer(async (req, res) => {
  if (req.url === '/v1/models') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      providerId: 'my-stt',
      displayName: 'My STT Provider',
      capabilities: ['stt'],
      models: {
        stt: [{
          id: 'default',
          displayName: 'Default Model',
          languages: ['en', 'es', 'fr'],
          isDefault: true
        }]
      }
    }));
    return;
  }

  if (req.url === '/v1/stt/transcribe' && req.method === 'POST') {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const body = JSON.parse(Buffer.concat(chunks).toString()) as STTRequest;

    // Your STT transcription logic here
    const transcription = await transcribe(body.audio);

    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      text: transcription,
      language: 'en',
      durationSeconds: 5.0
    }));
    return;
  }

  res.statusCode = 404;
  res.end();
});

server.listen(8080);
```

---

## Configuring in Aglit

1. Open **Settings** → **AI Providers**
2. Click **Configure** on any provider card
3. Toggle **Custom Endpoint** mode
4. Enter your endpoint URL (e.g., `http://localhost:8080`)
5. Add any required headers (e.g., `Authorization: Bearer your-key`)
6. Click **Discover Models** to test the connection
7. Select your preferred model and voice
8. Save settings

The endpoint URL should point to your provider's base URL. Aglit will automatically append the SPI paths (`/v1/models`, `/v1/tts/synthesize`, etc.).
