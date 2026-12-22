import { DOMAIN_NAME } from '../config';

/**
 * US dollars per person per month, once a team's 30-day trial ends.
 * `null` until Allen confirms it: the only price in the code is the $5 Pro plan
 * (one named person, Anywhere Access), and there is no team-seat checkout yet.
 * While it is null, the page shows a contact link instead of a price.
 */
export const SEAT_PRICE_USD: number | null = null;

/** Published in ee/README.md for seats and self-host license keys. */
export const SEAT_CONTACT = 'mailto:licensing@aglit.ai';

/** Pricing stays off Production until the seat price above is confirmed. */
export const showPricing = SEAT_PRICE_USD !== null || import.meta.env.DEV ||
  ['staging.aglit.ai', 'dev.aglit.ai'].includes(DOMAIN_NAME);
