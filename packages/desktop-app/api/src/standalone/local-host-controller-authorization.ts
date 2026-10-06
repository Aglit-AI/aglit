import crypto, { type KeyObject } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { RequestHandler } from 'express';
import {
  hostControllerSchemas,
  type HostControllerGrantClaims,
  type HostControllerRequest,
} from './local-host-controller-contract';

export class HostControllerError extends Error {
  constructor(
    public readonly status: number,
    message: string
  ) {
    super(message);
  }
}
type Schema = {
  oneOf?: readonly Schema[];
  type?: string;
  enum?: readonly unknown[];
  properties?: Record<string, Schema>;
  required?: readonly string[];
  additionalProperties?: boolean;
  pattern?: string;
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
};
/** Closed generated contract; unsupported schema constructs are never accepted. */
export function matchesHostControllerSchema(schema: Schema, value: unknown): boolean {
  if (schema.oneOf)
    return schema.oneOf.filter(s => matchesHostControllerSchema(s, value)).length === 1;
  if (schema.enum && !schema.enum.includes(value)) return false;
  if (schema.type === 'object') {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    const fields = value as Record<string, unknown>;
    const properties = schema.properties || {};
    return (
      schema.additionalProperties === false &&
      Object.keys(fields).every(k => Object.prototype.hasOwnProperty.call(properties, k)) &&
      (schema.required || []).every(k => Object.prototype.hasOwnProperty.call(fields, k)) &&
      Object.entries(fields).every(([k, v]) => matchesHostControllerSchema(properties[k], v))
    );
  }
  if (schema.type === 'string')
    return (
      typeof value === 'string' &&
      value.length >= (schema.minLength ?? 0) &&
      value.length <= (schema.maxLength ?? Infinity) &&
      (!schema.pattern || new RegExp(schema.pattern).test(value))
    );
  if (schema.type === 'integer')
    return (
      Number.isSafeInteger(value) &&
      (value as number) >= (schema.minimum ?? -Infinity) &&
      (value as number) <= (schema.maximum ?? Infinity)
    );
  return schema.type === 'boolean' && typeof value === 'boolean';
}
export function canonicalControllerJson(value: Record<string, unknown>): string {
  return JSON.stringify(
    Object.fromEntries(
      Object.keys(value)
        .sort()
        .map(k => [k, value[k]])
    )
  );
}
export function controllerRequestHash(request: HostControllerRequest): string {
  return crypto.createHash('sha256').update(canonicalControllerJson(request)).digest('hex');
}
export interface HostControllerTrust {
  /** Approved issuer PUBLIC key only; never derived from managed or phone identity. */
  issuerPublicKey: string;
  hostBinding: string;
  approvedBuildSha256: string;
  approvedConfigSha256: string;
  /** Preprovisioned canonical 0700 host-side nonce directory. No implicit creation. */
  nonceDirectory: string;
}
export interface AuthorizedHostControllerOperation {
  readonly claims: Readonly<HostControllerGrantClaims>;
  readonly request: Readonly<HostControllerRequest>;
}
/** Sole authorization boundary for the independent controller; no handler-local substitute. */
export class HostControllerAuthority {
  private readonly key?: KeyObject;
  private readonly trust?: Readonly<HostControllerTrust>;
  private readonly issued = new WeakSet<AuthorizedHostControllerOperation>();
  constructor(
    trust?: HostControllerTrust,
    private readonly clock = Date.now
  ) {
    this.trust = trust ? Object.freeze({ ...trust }) : undefined;
    if (trust) {
      this.key = crypto.createPublicKey(trust.issuerPublicKey);
      if (this.key.asymmetricKeyType !== 'ed25519')
        throw new HostControllerError(503, 'approved_bootstrap_issuer_required');
    }
  }
  private now(): number {
    const now = this.clock();
    if (!Number.isSafeInteger(now) || now <= 0)
      throw new HostControllerError(503, 'controller_clock_unavailable');
    return now;
  }
  private assertTime(claims: HostControllerGrantClaims): void {
    const now = this.now();
    if (
      claims.issued_at > now ||
      claims.expires_at <= now ||
      claims.expires_at <= claims.issued_at ||
      claims.expires_at - claims.issued_at > 300000
    )
      throw new HostControllerError(401, 'bootstrap_grant_expired');
  }
  authorize(header: unknown, input: unknown): AuthorizedHostControllerOperation {
    if (!this.trust || !this.key)
      throw new HostControllerError(503, 'bootstrap_controller_disabled');
    if (!matchesHostControllerSchema(hostControllerSchemas.HostControllerRequest, input))
      throw new HostControllerError(400, 'invalid_controller_input');
    if (typeof header !== 'string' || header.length > 8192)
      throw new HostControllerError(401, 'bootstrap_grant_required');
    const match = /^Bearer v1\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/.exec(header);
    if (!match) throw new HostControllerError(401, 'bootstrap_grant_required');
    const payload = Buffer.from(match[1], 'base64url');
    const signature = Buffer.from(match[2], 'base64url');
    if (
      payload.toString('base64url') !== match[1] ||
      signature.toString('base64url') !== match[2] ||
      signature.length !== 64 ||
      !crypto.verify(
        null,
        Buffer.from('aglit-isolated-host-controller/v1\n' + match[1]),
        this.key,
        signature
      )
    )
      throw new HostControllerError(401, 'invalid_bootstrap_grant');
    let raw: unknown;
    try {
      raw = JSON.parse(payload.toString('utf8'));
    } catch {
      throw new HostControllerError(401, 'invalid_bootstrap_grant');
    }
    if (
      !matchesHostControllerSchema(hostControllerSchemas.HostControllerGrantClaims, raw) ||
      canonicalControllerJson(raw as Record<string, unknown>) !== payload.toString('utf8')
    )
      throw new HostControllerError(401, 'invalid_bootstrap_grant');
    const claims = raw as HostControllerGrantClaims;
    const request = input as HostControllerRequest;
    this.assertTime(claims);
    if (
      claims.host_binding !== this.trust.hostBinding ||
      claims.approved_build_sha256 !== this.trust.approvedBuildSha256 ||
      claims.approved_config_sha256 !== this.trust.approvedConfigSha256 ||
      claims.request_sha256 !== controllerRequestHash(request)
    )
      throw new HostControllerError(403, 'bootstrap_binding_mismatch');
    // Persist replay consumption only after all closed-input/signature/scope checks.
    const directory = this.trust.nonceDirectory;
    const stat = fs.lstatSync(directory);
    if (
      !path.isAbsolute(directory) ||
      !stat.isDirectory() ||
      stat.isSymbolicLink() ||
      fs.realpathSync(directory) !== directory ||
      (stat.mode & 0o077) !== 0 ||
      (process.getuid && stat.uid !== process.getuid())
    )
      throw new HostControllerError(503, 'private_bootstrap_ledger_required');
    const nonce = crypto
      .createHash('sha256')
      .update(claims.host_binding + ':' + claims.nonce)
      .digest('hex');
    try {
      fs.writeFileSync(path.join(directory, nonce), '', { flag: 'wx', mode: 0o600 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST')
        throw new HostControllerError(401, 'bootstrap_grant_replayed');
      throw new HostControllerError(503, 'bootstrap_ledger_unavailable');
    }
    const operation = Object.freeze({
      claims: Object.freeze({ ...claims }),
      request: Object.freeze({ ...request }),
    }) as AuthorizedHostControllerOperation;
    this.issued.add(operation);
    return operation;
  }
  take(operation: AuthorizedHostControllerOperation): void {
    if (!this.issued.delete(operation))
      throw new HostControllerError(401, 'verified_bootstrap_operation_required');
    this.assertTime(operation.claims);
  }
  recheck(operation: AuthorizedHostControllerOperation): void {
    this.assertTime(operation.claims);
  }
}
export function createHostControllerAuthorizationMiddleware(
  authority: HostControllerAuthority
): RequestHandler {
  return (req, res, next) => {
    try {
      res.locals.hostControllerOperation = authority.authorize(req.headers.authorization, req.body);
      next();
    } catch (error) {
      res.status(error instanceof HostControllerError ? error.status : 503).json({
        error:
          error instanceof HostControllerError
            ? error.message
            : 'bootstrap_authorization_unavailable',
      });
    }
  };
}
