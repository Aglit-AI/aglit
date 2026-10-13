import { Router, type Application, type RequestHandler } from 'express';
import { requireAuthenticatedRemoteChannel } from './remote-channel-admission';

/** Register this before any content route. Exceptions are concrete terminating handlers. */
export function mountRemoteChannelBoundary(
  app: Application,
  prefix: string,
  options: {
    transport: RequestHandler;
    bootstrap?: RequestHandler;
    encryptedAsset?: RequestHandler;
    health?: RequestHandler;
    resolveAndAdmit: RequestHandler;
  }
): void {
  const boundary = Router();
  if (options.health) {
    boundary.get('/health', options.health);
    boundary.head('/health', options.health);
  }
  boundary.use(options.transport);
  if (options.bootstrap) boundary.use(options.bootstrap);
  if (options.encryptedAsset) boundary.get('/notification-assets/:assetId', options.encryptedAsset);
  boundary.use(options.resolveAndAdmit);
  // No context resolver, future bootstrap predicate or relay identity can bypass admission.
  boundary.use(requireAuthenticatedRemoteChannel);
  app.use(prefix, boundary);
}
