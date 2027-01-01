import { DOMAIN_NAME } from '../config';

export const DEVICE_CONTACT = 'mailto:licensing@aglit.ai';

// Keep the existing preview rollout until hosted device pricing is published.
export const showPricing = import.meta.env.DEV ||
  ['staging.aglit.ai', 'dev.aglit.ai'].includes(DOMAIN_NAME);
