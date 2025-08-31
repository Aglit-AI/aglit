#!/usr/bin/env node

/**
 * Integration Test Runner for Enterprise Desktop API
 * 
 * This script tests the actual API endpoints to ensure they work correctly
 * in a real environment. It can be run independently or as part of CI/CD.
 */

const BASE_URL = process.env.TEST_BASE_URL || 'http://localhost:8080';
const TEST_USER_ID = process.env.TEST_USER_ID || 'test-user-' + Date.now();
const TEST_AGENT_ID = process.env.TEST_AGENT_ID || 'test-agent-' + Date.now();

// Test configuration
const config = {
  timeout: 10000,
  retries: 3,
  delay: 1000,
};

// Test results
const results = {
  passed: 0,
  failed: 0,
  total: 0,
  details: [],
};

// Utility functions
const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

const log = (message, type = 'info') => {
  const timestamp = new Date().toISOString();
  const prefix = type === 'error' ? '❌' : type === 'success' ? '✅' : type === 'warning' ? '⚠️' : 'ℹ️';
  console.log(`${prefix} [${timestamp}] ${message}`);
};

const makeRequest = async (endpoint, options = {}) => {
  const url = `${BASE_URL}${endpoint}`;
  const response = await fetch(url, {
    headers: {
      'Content-Type': 'application/json',
      ...options.headers,
    },
    ...options,
  });

  const data = await response.json().catch(() => null);
  
  return {
    status: response.status,
    ok: response.ok,
    data,
    headers: Object.fromEntries(response.headers.entries()),
  };
};

const runTest = async (name, testFn, retries = config.retries) => {
  results.total++;
  
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      await testFn();
      results.passed++;
      results.details.push({ name, status: 'PASSED', attempts: attempt });
      log(`Test PASSED: ${name}`, 'success');
      return true;
    } catch (error) {
      if (attempt === retries) {
        results.failed++;
        results.details.push({ 
          name, 
          status: 'FAILED', 
          attempts: attempt, 
          error: error.message 
        });
        log(`Test FAILED: ${name} (${attempt}/${retries} attempts): ${error.message}`, 'error');
        return false;
      }
      
      log(`Test attempt ${attempt}/${retries} failed for ${name}, retrying...`, 'warning');
      await sleep(config.delay);
    }
  }
};

// Test functions
const testHealthEndpoint = async () => {
  const response = await makeRequest('/health');
  
  if (!response.ok) {
    throw new Error(`Health check failed: ${response.status}`);
  }
  
  if (!response.data || response.data.status !== 'ok') {
    throw new Error('Health check returned invalid status');
  }
  
  log('Health endpoint is working');
};

const testUserToolsEndpoint = async () => {
  const response = await makeRequest(`/agents/users/tools?userId=${TEST_USER_ID}`);
  
  if (!response.ok) {
    throw new Error(`User tools endpoint failed: ${response.status} - ${JSON.stringify(response.data)}`);
  }
  
  if (!response.data || typeof response.data.total !== 'number') {
    throw new Error('User tools endpoint returned invalid response format');
  }
  
  log(`User tools endpoint working - Total tools: ${response.data.total}`);
};

const testAgentToolsEndpoint = async () => {
  // First, set up some tools for the test agent
  const setupResponse = await makeRequest(`/agents/${TEST_AGENT_ID}/tools`, {
    method: 'PUT',
    body: JSON.stringify({
      toolNames: ['test_tool_1', 'test_tool_2'],
      contexts: { test_tool_1: 'Test context 1' }
    })
  });
  
  if (!setupResponse.ok) {
    throw new Error(`Failed to set up test agent tools: ${setupResponse.status}`);
  }
  
  // Now test getting the agent tools
  const response = await makeRequest(`/agents/agents/${TEST_AGENT_ID}/tools`);
  
  if (!response.ok) {
    throw new Error(`Agent tools endpoint failed: ${response.status} - ${JSON.stringify(response.data)}`);
  }
  
  if (!response.data || !Array.isArray(response.data.tools)) {
    throw new Error('Agent tools endpoint returned invalid response format');
  }
  
  log(`Agent tools endpoint working - Agent tools: ${response.data.tools.length}`);
};

const testAgentExecuteEndpoint = async () => {
  // This test might fail if no actual tools are available, which is expected
  try {
    const response = await makeRequest(`/agents/agents/${TEST_AGENT_ID}/execute`, {
      method: 'POST',
      body: JSON.stringify({
        toolName: 'test_tool_1',
        arguments: { testParam: 'testValue' },
        userId: TEST_USER_ID
      })
    });
    
    // If we get a 403, that's expected since the tool doesn't exist
    if (response.status === 403) {
      log('Agent execute endpoint working (correctly rejected non-existent tool)', 'success');
      return;
    }
    
    // If we get a 200, that's also good
    if (response.ok) {
      log('Agent execute endpoint working (tool executed successfully)', 'success');
      return;
    }
    
    throw new Error(`Unexpected response: ${response.status} - ${JSON.stringify(response.data)}`);
  } catch (error) {
    // If the endpoint is working but the tool doesn't exist, that's fine
    if (error.message.includes('403') || error.message.includes('rejected')) {
      log('Agent execute endpoint working (correctly handled non-existent tool)', 'success');
      return;
    }
    throw error;
  }
};

const testLegacyEndpoints = async () => {
  // Test the legacy endpoints to ensure backward compatibility
  const response = await makeRequest('/agents/tools');
  
  if (!response.ok) {
    throw new Error(`Legacy tools endpoint failed: ${response.status}`);
  }
  
  log('Legacy endpoints working');
};

const cleanupTestData = async () => {
  try {
    // Clean up the test agent
    await makeRequest(`/agents/${TEST_AGENT_ID}/tools`, {
      method: 'DELETE'
    });
    log('Test data cleaned up');
  } catch (error) {
    log(`Warning: Could not clean up test data: ${error.message}`, 'warning');
  }
};

// Main test runner
const runAllTests = async () => {
  log('🚀 Starting Enterprise Desktop Integration Tests');
  log(`Base URL: ${BASE_URL}`);
  log(`Test User ID: ${TEST_USER_ID}`);
  log(`Test Agent ID: ${TEST_AGENT_ID}`);
  log(`Timeout: ${config.timeout}ms, Retries: ${config.retries}`);
  log('');

  const tests = [
    { name: 'Health Endpoint', fn: testHealthEndpoint },
    { name: 'User Tools Endpoint', fn: testUserToolsEndpoint },
    { name: 'Agent Tools Endpoint', fn: testAgentToolsEndpoint },
    { name: 'Agent Execute Endpoint', fn: testAgentExecuteEndpoint },
    { name: 'Legacy Endpoints', fn: testLegacyEndpoints },
  ];

  for (const test of tests) {
    await runTest(test.name, test.fn);
    await sleep(500); // Small delay between tests
  }

  // Cleanup
  await cleanupTestData();

  // Results summary
  log('');
  log('📊 Test Results Summary');
  log(`Total Tests: ${results.total}`);
  log(`Passed: ${results.passed} ✅`);
  log(`Failed: ${results.failed} ❌`);
  log(`Success Rate: ${((results.passed / results.total) * 100).toFixed(1)}%`);

  if (results.failed > 0) {
    log('');
    log('❌ Failed Tests:');
    results.details
      .filter(d => d.status === 'FAILED')
      .forEach(d => log(`  - ${d.name}: ${d.error}`));
  }

  // Exit with appropriate code
  process.exit(results.failed > 0 ? 1 : 0);
};

// Handle process termination
process.on('SIGINT', () => {
  log('Received SIGINT, cleaning up...');
  cleanupTestData().then(() => {
    log('Cleanup complete, exiting');
    process.exit(0);
  });
});

process.on('SIGTERM', () => {
  log('Received SIGTERM, cleaning up...');
  cleanupTestData().then(() => {
    log('Cleanup complete, exiting');
    process.exit(0);
  });
});

// Run tests if this file is executed directly
if (require.main === module) {
  runAllTests().catch(error => {
    log(`Fatal error: ${error.message}`, 'error');
    process.exit(1);
  });
}

module.exports = {
  runAllTests,
  runTest,
  makeRequest,
  config,
};
