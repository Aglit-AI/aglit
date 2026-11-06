/**
 * Typed Handler Factory for Express Routers
 *
 * This module provides type-safe handler wrappers that enforce request/response
 * types from the OpenAPI specification at compile time.
 *
 * Usage:
 *   import { createTypedHandler, Schemas } from '../utils/typed-handler';
 *
 *   const getAgentHandler = createTypedHandler<'/agents/{employeeId}', 'get'>(
 *     async (req, res) => {
 *       const { employeeId } = req.params; // typed as string
 *       const agent = await agentService.getAgent(employeeId);
 *       res.json(agent); // type-checked against schema
 *     }
 *   );
 */

import type { Request, Response, RequestHandler } from 'express';
import type { ParamsDictionary } from 'express-serve-static-core';
import type {
  paths,
  components,
  ApiPaths,
} from '@aglit-ai/types';

// Re-export schema types for router use
export type Schemas = components['schemas'];

// ============================================================================
// Type Extraction Helpers
// ============================================================================

/**
 * Get the operation type for a path and method
 */
type GetOperation<P extends ApiPaths, M extends keyof paths[P]> = paths[P][M];

/**
 * Extract path parameters from an operation
 * Returns Record<string, string> as fallback to maintain Express compatibility
 */
type OperationPathParams<Op> = Op extends { parameters: { path: infer P } }
  ? P extends Record<string, unknown>
    ? { [K in keyof P]: string }
    : Record<string, string>
  : Record<string, string>;

/**
 * Extract query parameters from an operation
 */
type OperationQueryParams<Op> = Op extends { parameters: { query?: infer Q } }
  ? Q extends Record<string, unknown>
    ? Q
    : Record<string, string | string[] | undefined>
  : Record<string, string | string[] | undefined>;

/**
 * Extract request body from an operation
 */
type OperationRequestBody<Op> = Op extends {
  requestBody: { content: { 'application/json': infer B } };
}
  ? B
  : unknown;

/**
 * Extract response body from an operation
 */
type OperationResponseBody<Op> = Op extends {
  responses: { 200: { content: { 'application/json': infer R } } };
}
  ? R
  : Op extends { responses: { 201: { content: { 'application/json': infer R } } } }
  ? R
  : unknown;

/**
 * Extract path parameters from an endpoint definition
 */
export type ExtractPathParams<P extends ApiPaths, M extends keyof paths[P]> =
  OperationPathParams<GetOperation<P, M>>;

/**
 * Extract query parameters from an endpoint definition
 */
export type ExtractQueryParams<P extends ApiPaths, M extends keyof paths[P]> =
  OperationQueryParams<GetOperation<P, M>>;

/**
 * Extract request body from an endpoint definition
 */
export type ExtractRequestBody<P extends ApiPaths, M extends keyof paths[P]> =
  OperationRequestBody<GetOperation<P, M>>;

/**
 * Extract successful response body from an endpoint definition
 */
export type ExtractResponseBody<P extends ApiPaths, M extends keyof paths[P]> =
  OperationResponseBody<GetOperation<P, M>>;

// ============================================================================
// Typed Request/Response Interfaces
// ============================================================================

/**
 * Enhanced Express Request with typed params, query, and body.
 * We use intersection type instead of extends to avoid Express type conflicts.
 */
export type TypedRequest<P extends ApiPaths, M extends keyof paths[P]> = Request & {
  params: ExtractPathParams<P, M>;
  query: ExtractQueryParams<P, M>;
  body: ExtractRequestBody<P, M>;
};

/**
 * Strips index signatures from a type, keeping only known property keys.
 * This allows service types to satisfy OpenAPI types that have additionalProperties: true.
 *
 * How it works: Index signatures have `string` or `number` as their key type.
 * We filter those out using a conditional in the mapped type's `as` clause.
 */
type KnownKeys<T> = {
  [K in keyof T as string extends K ? never : number extends K ? never : K]: T[K];
};

/**
 * Makes a type accept any object with matching known properties.
 * Recursively applies to nested objects and arrays.
 * - Ignores index signatures from OpenAPI's additionalProperties: true
 * - Allows Date where string is expected (res.json() serializes Date to ISO string)
 */
type StructuralMatch<T> = T extends Array<infer U>
  ? Array<StructuralMatch<U>>
  : T extends string
    ? string | Date  // Allow Date for string fields (JSON serialization)
    : T extends object
      ? { [K in keyof KnownKeys<T>]: StructuralMatch<T[K]> }
      : T;

/**
 * Typed Express Response where res.json() accepts structurally compatible objects.
 * Includes error response shape to allow res.status(4xx).json({ error: '...' })
 */
export type TypedResponse<P extends ApiPaths, M extends keyof paths[P]> = Response<
  StructuralMatch<ExtractResponseBody<P, M>> | { error: string; details?: string; message?: string }
>;

// ============================================================================
// Handler Factory
// ============================================================================

/**
 * Type for the handler function.
 * Enforces both request types (params, query, body) and response type via res.json().
 */
export type TypedHandlerFn<P extends ApiPaths, M extends keyof paths[P]> = (
  req: TypedRequest<P, M>,
  res: TypedResponse<P, M>
) => Promise<void | Response>;

/**
 * Create a typed Express handler with automatic type inference from OpenAPI spec.
 *
 * The handler receives typed request objects where:
 * - `req.params` is typed based on path parameters
 * - `req.query` is typed based on query parameters
 * - `req.body` is typed based on request body schema
 * - `res.json()` is type-checked against response schema
 *
 * @example
 * const getAgentHandler = createTypedHandler<'/agents/{employeeId}', 'get'>(
 *   async (req, res) => {
 *     const { employeeId } = req.params; // typed as string
 *     const agent = await agentService.getAgent(employeeId);
 *     res.json(agent); // type-checked
 *   }
 * );
 *
 * @example
 * const createAgentHandler = createTypedHandler<'/agents', 'post'>(
 *   async (req, res) => {
 *     const body = req.body; // typed as CreateAgentRequest
 *     const agent = await agentService.createAgent(body);
 *     res.json(agent);
 *   }
 * );
 */
export function createTypedHandler<P extends ApiPaths, M extends keyof paths[P]>(
  handler: TypedHandlerFn<P, M>
): (req: Request, res: Response) => Promise<void | Response> {
  // Cast is safe because we're just adding type information
  return handler as (req: Request, res: Response) => Promise<void | Response>;
}

// ============================================================================
// Utility Types for Common Patterns
// ============================================================================

/**
 * Type for a standard success response
 */
export type SuccessResponse = Schemas['SuccessResponse'];

/**
 * Type for a standard error response
 */
export type ErrorResponse = Schemas['ErrorResponse'];

/**
 * Helper type for handlers that may return errors
 */
export type HandlerResult<T> = T | ErrorResponse;

/**
 * Recursively converts Date properties to string (mimics JSON serialization).
 * Use this to type service responses that contain Date objects before sending via res.json().
 */
export type Serialized<T> = T extends Date
  ? string
  : T extends Array<infer U>
  ? Array<Serialized<U>>
  : T extends object
  ? { [K in keyof T]: Serialized<T[K]> }
  : T;

/**
 * Helper to cast service response to serialized form for res.json().
 * This is type-safe because res.json() will serialize Dates to ISO strings.
 */
export function serialize<T>(data: T): Serialized<T> {
  return data as Serialized<T>;
}

// ============================================================================
// Response Helper Functions
// ============================================================================

/**
 * Send a success response
 */
export function sendSuccess(res: Response, message?: string): void {
  res.json({ success: true, message });
}

/**
 * Send an error response with status code
 */
export function sendError(res: Response, statusCode: number, error: string, details?: string): void {
  res.status(statusCode).json({ error, details });
}

/**
 * Send a 404 Not Found response
 */
export function sendNotFound(res: Response, resource: string): void {
  sendError(res, 404, `${resource} not found`);
}

/**
 * Send a 400 Bad Request response
 */
export function sendBadRequest(res: Response, error: string): void {
  sendError(res, 400, error);
}

/**
 * Send a 500 Internal Server Error response
 */
export function sendServerError(res: Response, error: Error | string): void {
  const message = error instanceof Error ? error.message : error;
  sendError(res, 500, message);
}
