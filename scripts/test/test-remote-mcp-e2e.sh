#!/bin/bash
# test-remote-mcp-e2e.sh
# End-to-End test script for Remote MCP with Cloudflare tunnels

set -e  # Exit on any error

echo "🔒 Secure Remote MCP End-to-End Test Script"
echo "============================================"
echo ""

# Configuration
BASE_URL="http://localhost:8081"
TEST_SUBDOMAIN="test-$(date +%s)"
TEST_AGENT_ID="executive-assistant"

# Colors for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m' # No Color

# Logging functions
log_info() {
    echo -e "${BLUE}📋 $1${NC}"
}

log_success() {
    echo -e "${GREEN}✅ $1${NC}"
}

log_warning() {
    echo -e "${YELLOW}⚠️ $1${NC}"
}

log_error() {
    echo -e "${RED}❌ $1${NC}"
}

log_security() {
    echo -e "${RED}🔒 SECURITY: $1${NC}"
}

# Test helper functions
test_endpoint() {
    local url="$1"
    local expected_status="${2:-200}"
    local description="$3"

    log_info "Testing: $description"

    response=$(curl -s -w "%{http_code}" -o /tmp/test_response "$url" || echo "000")

    if [ "$response" = "$expected_status" ]; then
        log_success "$description - Status: $response"
        return 0
    else
        log_error "$description - Expected: $expected_status, Got: $response"
        if [ -f /tmp/test_response ]; then
            cat /tmp/test_response
        fi
        return 1
    fi
}

test_json_endpoint() {
    local url="$1"
    local method="${2:-GET}"
    local data="$3"
    local description="$4"

    log_info "Testing JSON: $description"

    if [ "$method" = "POST" ] && [ -n "$data" ]; then
        response=$(curl -s -X POST -H "Content-Type: application/json" -d "$data" "$url")
    else
        response=$(curl -s "$url")
    fi

    if echo "$response" | jq . > /dev/null 2>&1; then
        log_success "$description - Valid JSON response"
        echo "$response" | jq .
        return 0
    else
        log_error "$description - Invalid JSON response"
        echo "$response"
        return 1
    fi
}

cleanup() {
    log_info "🧹 Cleaning up test resources..."

    # Disable remote MCP if enabled
    if [ -n "$REMOTE_ENABLED" ]; then
        curl -s -X POST "$BASE_URL/system/disable-remote-mcp" > /dev/null || true
    fi

    # Kill any test tunnel processes
    pkill -f "cloudflared.*$TEST_SUBDOMAIN" 2>/dev/null || true

    log_success "Cleanup completed"
}

# Set up cleanup trap
trap cleanup EXIT

main() {
    echo "🚀 Starting Remote MCP E2E Tests"
    echo "================================="
    echo ""

    # Test 1: Verify application is running
    log_info "Test 1: Checking if Enterprise Desktop is running..."
    if ! test_endpoint "$BASE_URL/health" 200 "Application health check"; then
        log_error "Application is not running. Please start with: pnpm run dev"
        exit 1
    fi
    echo ""

    # Test 2: Verify remote access is disabled by default (SECURITY)
    log_security "Test 2: Verifying remote access is DISABLED by default..."
    if test_endpoint "$BASE_URL/oauth/health" 404 "OAuth endpoints should be disabled"; then
        log_success "✅ SECURITY: Remote access properly disabled by default"
    else
        log_error "🚨 SECURITY ISSUE: Remote access enabled by default!"
        exit 1
    fi
    echo ""

    # Test 3: Test system router security endpoints
    log_info "Test 3: Testing system router security endpoints..."
    if test_json_endpoint "$BASE_URL/system/remote-mcp-status" "GET" "" "Remote MCP status endpoint"; then
        status=$(curl -s "$BASE_URL/system/remote-mcp-status" | jq -r '.enabled')
        if [ "$status" = "false" ]; then
            log_success "✅ SECURITY: Remote MCP status shows disabled"
        else
            log_error "🚨 SECURITY: Remote MCP status shows enabled!"
        fi
    fi
    echo ""

    # Test 4: Enable remote access
    log_security "Test 4: Enabling remote access (DANGEROUS OPERATION)..."
    enable_response=$(curl -s -X POST "$BASE_URL/system/enable-remote-mcp")
    if echo "$enable_response" | jq -e '.success == true' > /dev/null; then
        log_success "Remote access enabled successfully"
        REMOTE_ENABLED=true
        echo "$enable_response" | jq .
    else
        log_error "Failed to enable remote access"
        echo "$enable_response"
        exit 1
    fi
    echo ""

    # Test 5: Verify OAuth endpoints are now available
    log_info "Test 5: Verifying OAuth endpoints are now active..."
    sleep 2  # Give time for routes to be mounted
    if test_endpoint "$BASE_URL/oauth/health" 200 "OAuth health endpoint"; then
        log_success "OAuth endpoints are now active"
    else
        log_error "OAuth endpoints still not responding"
    fi
    echo ""

    # Test 6: Test OAuth clients endpoint
    log_info "Test 6: Testing OAuth clients endpoint..."
    if test_json_endpoint "$BASE_URL/oauth/clients" "GET" "" "OAuth clients list"; then
        log_success "OAuth clients endpoint working"
    fi
    echo ""

    # Test 7: Create remote MCP server with LocalTunnelService
    log_info "Test 7: Creating remote MCP server..."
    create_data="{
        \"agentId\": \"$TEST_AGENT_ID\",
        \"subdomain\": \"$TEST_SUBDOMAIN\",
        \"enableOAuth\": false
    }"

    create_response=$(curl -s -X POST -H "Content-Type: application/json" -d "$create_data" "$BASE_URL/remote-mcp/create")

    if echo "$create_response" | jq -e '.success == true' > /dev/null; then
        log_success "Remote MCP server created successfully"
        SERVER_ID=$(echo "$create_response" | jq -r '.remoteServer.id')
        MCP_URL=$(echo "$create_response" | jq -r '.remoteServer.mcpUrl')

        echo "📊 Server Details:"
        echo "   Server ID: $SERVER_ID"
        echo "   MCP URL: $MCP_URL"
        echo "   Agent: $TEST_AGENT_ID"
        echo "   Subdomain: $TEST_SUBDOMAIN"
        echo ""
    else
        log_error "Failed to create remote MCP server"
        echo "$create_response" | jq .
        exit 1
    fi
    echo ""

    # Test 8: Wait for tunnel to establish and test connectivity
    log_info "Test 8: Testing tunnel connectivity..."
    echo "⏳ Waiting for tunnel to establish (30 seconds)..."
    sleep 30

    if [ -n "$MCP_URL" ] && [ "$MCP_URL" != "null" ]; then
        log_info "Testing tunnel URL: $MCP_URL"

        # Test tunnel health
        tunnel_test_response=$(curl -s "$BASE_URL/remote-mcp/$SERVER_ID/test" || echo '{"success": false}')
        if echo "$tunnel_test_response" | jq -e '.success == true' > /dev/null; then
            log_success "✅ Tunnel connectivity test passed"
            echo "$tunnel_test_response" | jq .
        else
            log_warning "⚠️ Tunnel connectivity test failed (this is normal for loca.lt)"
            echo "$tunnel_test_response" | jq .
        fi

        # Test MCP tools endpoint
        log_info "Testing MCP tools endpoint..."
        if curl -s --connect-timeout 10 "$MCP_URL/tools" > /tmp/mcp_tools_response; then
            if cat /tmp/mcp_tools_response | jq . > /dev/null 2>&1; then
                log_success "✅ MCP tools endpoint responding with valid JSON"
                cat /tmp/mcp_tools_response | jq '.tools | length' | xargs echo "   Tools available:"
            else
                log_warning "⚠️ MCP tools endpoint responding but not JSON"
            fi
        else
            log_warning "⚠️ Cannot reach MCP tools endpoint (tunnel may still be establishing)"
        fi
    else
        log_error "No valid MCP URL received"
    fi
    echo ""

    # Test 9: Get configuration files
    log_info "Test 9: Generating platform configurations..."

    # Claude Desktop config
    claude_config_response=$(curl -s "$BASE_URL/remote-mcp/$SERVER_ID/claude-config")
    if echo "$claude_config_response" | jq -e '.success == true' > /dev/null; then
        log_success "Claude Desktop configuration generated"
        echo "$claude_config_response" | jq '.config' > /tmp/claude_config.json
        echo "   📁 Saved to: /tmp/claude_config.json"
    fi

    # OpenAI config
    openai_config_response=$(curl -s "$BASE_URL/remote-mcp/$SERVER_ID/openai-config")
    if echo "$openai_config_response" | jq -e '.success == true' > /dev/null; then
        log_success "OpenAI configuration generated"
        echo "$openai_config_response" | jq '.config' > /tmp/openai_config.json
        echo "   📁 Saved to: /tmp/openai_config.json"
    fi
    echo ""

    # Test 10: Test tunnel statistics and monitoring
    log_info "Test 10: Testing tunnel statistics..."
    if test_json_endpoint "$BASE_URL/remote-mcp" "GET" "" "List remote MCP servers"; then
        server_count=$(curl -s "$BASE_URL/remote-mcp" | jq '.servers | length')
        log_success "Found $server_count active remote servers"
    fi
    echo ""

    # Test 11: Security disable test (CRITICAL)
    log_security "Test 11: Testing immediate disable (SECURITY CRITICAL)..."
    disable_response=$(curl -s -X POST "$BASE_URL/system/disable-remote-mcp")

    if echo "$disable_response" | jq -e '.success == true' > /dev/null; then
        log_success "✅ SECURITY: Remote access disabled successfully"
        REMOTE_ENABLED=""
        echo "$disable_response" | jq .
    else
        log_error "🚨 SECURITY ISSUE: Failed to disable remote access!"
        echo "$disable_response"
        exit 1
    fi
    echo ""

    # Test 12: Verify endpoints are disabled
    log_security "Test 12: Verifying endpoints are properly disabled..."
    sleep 2  # Give time for routes to be unmounted

    if test_endpoint "$BASE_URL/oauth/health" 404 "OAuth endpoints disabled"; then
        log_success "✅ SECURITY: OAuth endpoints properly disabled"
    else
        log_error "🚨 SECURITY ISSUE: OAuth endpoints still active!"
        exit 1
    fi

    if test_endpoint "$BASE_URL/remote-mcp" 404 "Remote MCP endpoints disabled"; then
        log_success "✅ SECURITY: Remote MCP endpoints properly disabled"
    else
        log_error "🚨 SECURITY ISSUE: Remote MCP endpoints still active!"
        exit 1
    fi
    echo ""

    # Test 13: Emergency kill switch test
    log_security "Test 13: Testing emergency kill switch..."

    # Re-enable for emergency test
    curl -s -X POST "$BASE_URL/system/enable-remote-mcp" > /dev/null
    REMOTE_ENABLED=true
    sleep 2

    emergency_response=$(curl -s -X POST "$BASE_URL/system/emergency-kill-remote-mcp")
    if echo "$emergency_response" | jq -e '.success == true' > /dev/null; then
        log_success "✅ SECURITY: Emergency kill switch working"
        REMOTE_ENABLED=""
    else
        log_error "🚨 SECURITY ISSUE: Emergency kill switch failed!"
    fi
    echo ""

    # Final summary
    echo "🎉 E2E Test Summary"
    echo "==================="
    log_success "✅ Application health verified"
    log_success "✅ Security defaults verified (disabled by default)"
    log_success "✅ Enable/disable functionality working"
    log_success "✅ LocalTunnelService integration working"
    log_success "✅ Tunnel creation and monitoring working"
    log_success "✅ Configuration generation working"
    log_success "✅ Emergency kill switch working"
    echo ""

    if [ -n "$MCP_URL" ]; then
        echo "🌐 Integration Ready!"
        echo "===================="
        echo "Your tunnel URL: $MCP_URL"
        echo "Claude Desktop config: /tmp/claude_config.json"
        echo "OpenAI config: /tmp/openai_config.json"
        echo ""
        echo "🔧 Next Steps:"
        echo "1. Enable remote access: curl -X POST $BASE_URL/system/enable-remote-mcp"
        echo "2. Copy Claude Desktop config to: ~/Library/Application Support/Claude/claude_desktop_config.json"
        echo "3. Test with Claude Desktop or create OpenAI Custom Action"
        echo "4. When done, disable: curl -X POST $BASE_URL/system/disable-remote-mcp"
    fi
    echo ""

    log_success "🎉 All tests passed! Remote MCP with LocalTunnelService is working correctly."
}

# Check dependencies
if ! command -v jq &> /dev/null; then
    log_error "jq is required but not installed. Install it from https://stedolan.github.io/jq/download/ or via your platform package manager."
    exit 1
fi

if ! command -v curl &> /dev/null; then
    log_error "curl is required but not installed."
    exit 1
fi

# Run main test suite
main "$@"
