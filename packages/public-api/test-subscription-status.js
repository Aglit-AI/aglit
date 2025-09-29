/**
 * Test script to check subscription status directly from API
 */

async function testSubscriptionStatus() {
  console.log('🔍 Testing subscription status API...');

  try {
    // Test the public API subscription status endpoint
    const response = await fetch('https://aglit.ai/api/subscriptions/status', {
      method: 'GET',
      headers: {
        'Authorization': 'Bearer YOUR_GOOGLE_ACCESS_TOKEN_HERE',
        'Content-Type': 'application/json'
      }
    });

    console.log('📡 API Response Status:', response.status);

    if (response.ok) {
      const data = await response.json();
      console.log('📊 Subscription Data:', JSON.stringify(data, null, 2));
    } else {
      const errorData = await response.text();
      console.log('❌ API Error:', errorData);
    }
  } catch (error) {
    console.error('🚨 Request failed:', error.message);
  }
}

console.log('To use this script:');
console.log('1. Replace YOUR_GOOGLE_ACCESS_TOKEN_HERE with a valid Google access token');
console.log('2. Run: node test-subscription-status.js');
console.log('');
console.log('You can get an access token from the browser dev tools in the app:');
console.log('- Open dev tools → Application → Local Storage → look for auth tokens');
console.log('- Or check Network tab when the app makes API calls');

// Uncomment to run the test (after adding a real access token)
// testSubscriptionStatus();