#!/bin/bash
#
# Run integration tests and update the test badge.
#
# This script:
# 1. Checks if the dev server is running (required for integration tests)
# 2. Runs the integration tests
# 3. Updates the badge file based on results
#
# Usage:
#   ./scripts/test/run-integration-tests.sh [test-file-pattern]
#
# Examples:
#   ./scripts/test/run-integration-tests.sh                    # Run all integration tests
#   ./scripts/test/run-integration-tests.sh playwright         # Run only playwright tests
#   ./scripts/test/run-integration-tests.sh browser-execute    # Run browser-execute tests
#

set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
BADGE_FILE="$PROJECT_ROOT/.github/badges/tests.json"
SERVER_PORT="${SERVER_PORT:-49117}"
SERVER_URL="http://localhost:$SERVER_PORT"

# Colors for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
NC='\033[0m' # No Color

# Create badges directory if it doesn't exist
mkdir -p "$(dirname "$BADGE_FILE")"

update_badge() {
    local status="$1"
    local color="$2"
    local message="$3"

    cat > "$BADGE_FILE" << EOF
{
  "schemaVersion": 1,
  "label": "integration tests",
  "message": "$status",
  "color": "$color"
}
EOF
    echo -e "${message}"
}

# Check if server is running
echo "Checking if dev server is running at $SERVER_URL..."
if ! curl -s "$SERVER_URL/health" > /dev/null 2>&1; then
    echo -e "${RED}ERROR: Dev server is not running at $SERVER_URL${NC}"
    echo ""
    echo "Integration tests require the dev server to be running."
    echo "Start it with: pnpm run dev"
    echo ""
    update_badge "skipped" "yellow" "${YELLOW}Badge updated: skipped (server not running)${NC}"
    exit 1
fi

echo -e "${GREEN}Dev server is running.${NC}"
echo ""

# Determine which tests to run
TEST_PATTERN="${1:-}"
if [ -n "$TEST_PATTERN" ]; then
    TEST_FILES=$(find "$PROJECT_ROOT/tests/integration" -name "*.test.ts" | grep -i "$TEST_PATTERN" || true)
    if [ -z "$TEST_FILES" ]; then
        echo -e "${RED}No test files found matching pattern: $TEST_PATTERN${NC}"
        exit 1
    fi
    echo "Running tests matching: $TEST_PATTERN"
else
    TEST_FILES="$PROJECT_ROOT/tests/integration"
    echo "Running all integration tests..."
fi

echo ""

# Run the tests
cd "$PROJECT_ROOT"

set +e  # Don't exit on test failure
pnpm exec jest --config tests/integration/jest.config.js $TEST_FILES --runInBand --forceExit
TEST_EXIT_CODE=$?
set -e

echo ""

# Update badge based on results
if [ $TEST_EXIT_CODE -eq 0 ]; then
    update_badge "passing" "brightgreen" "${GREEN}All tests passed! Badge updated: passing${NC}"
    echo ""
    echo "To commit the badge update:"
    echo "  git add .github/badges/tests.json && git commit -m 'chore: update test badge'"
else
    update_badge "failing" "red" "${RED}Some tests failed. Badge updated: failing${NC}"
    echo ""
    echo "Fix the failing tests and run again."
fi

exit $TEST_EXIT_CODE
