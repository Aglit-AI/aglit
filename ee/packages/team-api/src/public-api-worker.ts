// Copyright (c) 2024-2026 Aglit AI, Inc. Licensed under the Aglit Enterprise License (ee/LICENSE).
//
// Hosted public-api Worker entry. It registers the team edition, then serves
// the core Worker unchanged: the same routes in the same order, and the same
// Durable Object classes (TeamAccessState, MobileSubscriptionExpiryState, ...)
// re-exported under the same names, so wrangler migrations do not change.
// The core entry (packages/public-api/src/worker/public-api-worker.ts) never
// names this file. The file keeps the core entry's name because Wrangler names the
// bundle after it, and the release tools check for `public-api-worker.js`.
import './register-edition';

export { default } from '../../../../packages/public-api/src/worker/public-api-worker';
export * from '../../../../packages/public-api/src/worker/public-api-worker';
