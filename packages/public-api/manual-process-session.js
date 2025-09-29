const stripe = require('stripe')(process.argv[2]);

async function processSession(sessionId) {
  console.log('Processing session manually:', sessionId);
  
  // This simulates what the webhook should do
  const session = await stripe.checkout.sessions.retrieve(sessionId, {
    expand: ['subscription']
  });
  
  console.log('Session details:');
  console.log('- Status:', session.status);
  console.log('- Payment Status:', session.payment_status);
  console.log('- Subscription:', session.subscription);
  console.log('- Customer Email:', session.customer_details?.email);
  
  if (session.subscription) {
    const subscription = await stripe.subscriptions.retrieve(session.subscription);
    console.log('Subscription details:');
    console.log('- Status:', subscription.status);
    console.log('- Current period end:', new Date(subscription.current_period_end * 1000));
    console.log('- Plan:', subscription.items.data[0].price.lookup_key || subscription.items.data[0].price.id);
  }
}

processSession('cs_test_example');
