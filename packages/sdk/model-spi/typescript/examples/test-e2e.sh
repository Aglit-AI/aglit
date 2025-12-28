#!/bin/bash
#
# E2E Test Script for Mock Voice Provider
#
# This script demonstrates the complete flow of using a custom Model SPI provider.
#
# Usage:
#   ./test-e2e.sh
#

set -e

PORT=8099
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
SERVER_PID=""

# Colors for output
RED='\033[0;31m'
GREEN='\033[0;32m'
BLUE='\033[0;34m'
YELLOW='\033[1;33m'
NC='\033[0m' # No Color

echo -e "${BLUE}╔══════════════════════════════════════════════════════════════╗${NC}"
echo -e "${BLUE}║        Model SPI - End-to-End Test Suite                     ║${NC}"
echo -e "${BLUE}╚══════════════════════════════════════════════════════════════╝${NC}"
echo ""

# Cleanup function
cleanup() {
    if [ -n "$SERVER_PID" ]; then
        echo -e "\n${YELLOW}Cleaning up...${NC}"
        kill $SERVER_PID 2>/dev/null || true
    fi
    rm -f /tmp/test-output.wav /tmp/test-response.json
}
trap cleanup EXIT

# Start the mock server
echo -e "${BLUE}[1/6]${NC} Starting mock voice provider on port $PORT..."
node "$SCRIPT_DIR/mock-voice-provider.mjs" --server --port $PORT &
SERVER_PID=$!
sleep 2

# Check if server started
if ! kill -0 $SERVER_PID 2>/dev/null; then
    echo -e "${RED}Failed to start server${NC}"
    exit 1
fi
echo -e "${GREEN}✓ Server started (PID: $SERVER_PID)${NC}"
echo ""

# Test 1: Health check
echo -e "${BLUE}[2/6]${NC} Testing health endpoint..."
HEALTH=$(curl -s "http://localhost:$PORT/health")
if echo "$HEALTH" | grep -q '"status":"ok"'; then
    echo -e "${GREEN}✓ Health check passed${NC}"
    echo "  Response: $HEALTH"
else
    echo -e "${RED}✗ Health check failed${NC}"
    exit 1
fi
echo ""

# Test 2: Model catalog
echo -e "${BLUE}[3/6]${NC} Testing model catalog..."
MODELS=$(curl -s "http://localhost:$PORT/v1/models")
if echo "$MODELS" | grep -q '"providerId":"mock-voice"'; then
    echo -e "${GREEN}✓ Model catalog retrieved${NC}"
    echo "  Provider: $(echo "$MODELS" | grep -o '"displayName":"[^"]*"' | head -1)"
    echo "  Capabilities: $(echo "$MODELS" | grep -o '"capabilities":\[[^]]*\]')"
else
    echo -e "${RED}✗ Model catalog failed${NC}"
    exit 1
fi
echo ""

# Test 3: List voices
echo -e "${BLUE}[4/6]${NC} Testing voice listing..."
VOICES=$(curl -s "http://localhost:$PORT/v1/tts/voices")
if echo "$VOICES" | grep -q '"id":"alice"'; then
    echo -e "${GREEN}✓ Voices retrieved${NC}"
    VOICE_COUNT=$(echo "$VOICES" | grep -o '"id":' | wc -l | tr -d ' ')
    echo "  Found $VOICE_COUNT voices"
else
    echo -e "${RED}✗ Voice listing failed${NC}"
    exit 1
fi
echo ""

# Test 4: TTS synthesis
echo -e "${BLUE}[5/6]${NC} Testing TTS synthesis..."
curl -s -X POST "http://localhost:$PORT/v1/tts/synthesize" \
    -H "Content-Type: application/json" \
    -d '{"text":"Hello, this is a test of the Model SPI text to speech system!","voiceId":"alice","speed":1.0}' \
    --output /tmp/test-output.wav

if [ -f /tmp/test-output.wav ] && [ -s /tmp/test-output.wav ]; then
    FILE_SIZE=$(stat -f%z /tmp/test-output.wav 2>/dev/null || stat -c%s /tmp/test-output.wav)
    echo -e "${GREEN}✓ TTS synthesis successful${NC}"
    echo "  Output file: /tmp/test-output.wav"
    echo "  File size: $FILE_SIZE bytes"

    # Verify it's a valid WAV file
    if head -c 4 /tmp/test-output.wav | grep -q "RIFF"; then
        echo "  Format: Valid WAV file"
    fi

    # Try to play on macOS
    if command -v afplay &> /dev/null; then
        echo ""
        echo -e "${YELLOW}  Playing audio...${NC}"
        afplay /tmp/test-output.wav
        echo -e "${GREEN}  ✓ Audio playback complete${NC}"
    fi
else
    echo -e "${RED}✗ TTS synthesis failed${NC}"
    exit 1
fi
echo ""

# Test 5: STT transcription
echo -e "${BLUE}[6/6]${NC} Testing STT transcription..."
curl -s -X POST "http://localhost:$PORT/v1/stt/transcribe" \
    -H "Content-Type: application/json" \
    -d '{"audio":"SGVsbG8gV29ybGQ=","diarize":true,"timestamps":"word"}' \
    -o /tmp/test-response.json

if [ -f /tmp/test-response.json ]; then
    TRANSCRIPT=$(cat /tmp/test-response.json)
    if echo "$TRANSCRIPT" | grep -q '"text":'; then
        echo -e "${GREEN}✓ STT transcription successful${NC}"
        echo "  Transcript: $(echo "$TRANSCRIPT" | grep -o '"text":"[^"]*"' | head -1)"
        if echo "$TRANSCRIPT" | grep -q '"speakers"'; then
            echo "  Diarization: enabled"
            echo "  Speakers: $(echo "$TRANSCRIPT" | grep -o '"speakers":\[[^]]*\]')"
        fi
    else
        echo -e "${RED}✗ STT transcription failed${NC}"
        exit 1
    fi
else
    echo -e "${RED}✗ STT transcription failed - no response${NC}"
    exit 1
fi
echo ""

# Summary
echo -e "${GREEN}╔══════════════════════════════════════════════════════════════╗${NC}"
echo -e "${GREEN}║                    All Tests Passed! ✓                       ║${NC}"
echo -e "${GREEN}╚══════════════════════════════════════════════════════════════╝${NC}"
echo ""
echo "The mock voice provider successfully implements the Model SPI."
echo "You can use this as a reference for implementing your own providers."
echo ""
echo "Key endpoints tested:"
echo "  • GET  /v1/models          - Model discovery"
echo "  • GET  /v1/tts/voices      - Voice listing"
echo "  • POST /v1/tts/synthesize  - Speech synthesis"
echo "  • POST /v1/stt/transcribe  - Audio transcription"
echo ""
