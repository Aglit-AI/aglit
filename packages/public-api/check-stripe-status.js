/**
 * Check recent Stripe events and sessions
 */

async function checkStripeStatus(stripeSecretKey) {
  const stripe = require('stripe')(stripeSecretKey);

  console.log('🔍 Checking recent Stripe activity...');

  try {
    // Check recent checkout sessions
    console.log('\n📋 Recent checkout sessions:');
    const sessions = await stripe.checkout.sessions.list({
      limit: 10
    });

    if (sessions.data.length === 0) {
      console.log('📭 No recent checkout sessions found');
    } else {
      sessions.data.forEach((session, index) => {
        console.log(`   ${index + 1}. Session ${session.id}`);
        console.log(`      Status: ${session.status}`);
        console.log(`      Payment Status: ${session.payment_status}`);
        console.log(`      Customer Email: ${session.customer_details?.email || 'N/A'}`);
        console.log(`      Amount: $${session.amount_total / 100}`);
        console.log(`      Created: ${new Date(session.created * 1000).toISOString()}`);
        console.log(`      Success URL: ${session.success_url}`);

        if (session.subscription) {
          console.log(`      Subscription: ${session.subscription}`);
        }
        console.log('');
      });
    }

    // Check recent events
    console.log('🕐 Recent webhook events:');
    const events = await stripe.events.list({
      limit: 10,
      types: ['checkout.session.completed']
    });

    if (events.data.length === 0) {
      console.log('📭 No recent checkout.session.completed events found');
    } else {
      events.data.forEach((event, index) => {
        console.log(`   ${index + 1}. Event ${event.id}`);
        console.log(`      Type: ${event.type}`);
        console.log(`      Created: ${new Date(event.created * 1000).toISOString()}`);
        console.log(`      Webhook Attempts: ${event.request?.idempotency_key ? 'Yes' : 'No'}`);
        console.log('');
      });
    }

    // Check webhook endpoints
    console.log('📡 Webhook endpoints:');
    const webhooks = await stripe.webhookEndpoints.list();

    if (webhooks.data.length === 0) {
      console.log('❌ NO WEBHOOK ENDPOINTS CONFIGURED!');
      console.log('🔧 This is why subscription status is not updating.');
      console.log('');
      console.log('To fix this, you need to create a webhook endpoint:');
      console.log('URL: https://aglit.ai/api/subscriptions/webhook');
      console.log('Events: checkout.session.completed, customer.subscription.deleted, charge.succeeded');
    } else {
      webhooks.data.forEach((webhook, index) => {
        console.log(`   ${index + 1}. ${webhook.url}`);
        console.log(`      Status: ${webhook.status}`);
        console.log(`      Events: ${webhook.enabled_events.join(', ')}`);
        console.log('');
      });
    }

  } catch (error) {
    console.error('❌ Error:', error.message);
  }
}

const secretKey = process.argv[2];
if (!secretKey || !secretKey.startsWith('sk_test_')) {
  console.log('Usage: node check-stripe-status.js sk_test_...');
  process.exit(1);
}

checkStripeStatus(secretKey);