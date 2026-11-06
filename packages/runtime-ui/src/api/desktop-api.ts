/**
 * Typed API Client with Path-Literal Type Inference
 *
 * This module provides a type-safe wrapper around the API client
 * that automatically infers request and response types based on the API path.
 *
 * Usage:
 *   // Response type is automatically inferred
 *   const { agents } = await typedApi.get('/agents');
 *
 *   // Path params are type-checked
 *   const agent = await typedApi.get('/agents/{employeeId}', {
 *     params: { employeeId: 'abc123' }
 *   });
 *
 *   // Request body type is enforced
 *   const newAgent = await typedApi.post('/agents', {
 *     name: 'My Agent',
 *     description: 'A helpful agent'
 *   });
 */

import type {
  paths,
  components,
  ApiPaths,
  PathParams,
  QueryParams,
  RequestBody,
  ResponseBody,
} from '@aglit-ai/types/generated/desktop-api-types';
import api from './api-client';

// Re-export types for convenience
export type { paths, components, ApiPaths };
export type Schemas = components['schemas'];

// ============================================================================
// Type Helpers
// ============================================================================

/**
 * Check if a path has a specific HTTP method defined
 */
type HasMethod<P extends ApiPaths, M extends string> = M extends keyof paths[P]
  ? paths[P][M] extends undefined
    ? false
    : true
  : false;

/**
 * Paths that support GET method
 */
type GetPaths = {
  [P in ApiPaths]: HasMethod<P, 'get'> extends true ? P : never;
}[ApiPaths];

/**
 * Paths that support POST method
 */
type PostPaths = {
  [P in ApiPaths]: HasMethod<P, 'post'> extends true ? P : never;
}[ApiPaths];

/**
 * Paths that support PUT method
 */
type PutPaths = {
  [P in ApiPaths]: HasMethod<P, 'put'> extends true ? P : never;
}[ApiPaths];

/**
 * Paths that support DELETE method
 */
type DeletePaths = {
  [P in ApiPaths]: HasMethod<P, 'delete'> extends true ? P : never;
}[ApiPaths];

/**
 * Paths that support PATCH method
 */
type PatchPaths = {
  [P in ApiPaths]: HasMethod<P, 'patch'> extends true ? P : never;
}[ApiPaths];

/**
 * Check if path params are required (not never/empty)
 */
type RequiresPathParams<P extends ApiPaths, M extends keyof paths[P]> =
  PathParams<P, M> extends never
    ? false
    : PathParams<P, M> extends Record<string, never>
    ? false
    : true;

/**
 * Options for GET requests
 */
type GetOptions<P extends GetPaths> = RequiresPathParams<P, 'get'> extends true
  ? {
      params: PathParams<P, 'get'>;
      query?: QueryParams<P, 'get'>;
    }
  : {
      params?: PathParams<P, 'get'>;
      query?: QueryParams<P, 'get'>;
    };

/**
 * Options for POST requests
 */
type PostOptions<P extends PostPaths> = RequiresPathParams<P, 'post'> extends true
  ? {
      params: PathParams<P, 'post'>;
      query?: QueryParams<P, 'post'>;
    }
  : {
      params?: PathParams<P, 'post'>;
      query?: QueryParams<P, 'post'>;
    };


/**
 * Options for PUT requests
 */
type PutOptions<P extends PutPaths> = RequiresPathParams<P, 'put'> extends true
  ? {
      params: PathParams<P, 'put'>;
      query?: QueryParams<P, 'put'>;
    }
  : {
      params?: PathParams<P, 'put'>;
      query?: QueryParams<P, 'put'>;
    };

/**
 * Options for DELETE requests
 */
type DeleteOptions<P extends DeletePaths> = RequiresPathParams<P, 'delete'> extends true
  ? {
      params: PathParams<P, 'delete'>;
      query?: QueryParams<P, 'delete'>;
      body?: RequestBody<P, 'delete'>;
    }
  : {
      params?: PathParams<P, 'delete'>;
      query?: QueryParams<P, 'delete'>;
      body?: RequestBody<P, 'delete'>;
    };

/**
 * Options for PATCH requests
 */
type PatchOptions<P extends PatchPaths> = RequiresPathParams<P, 'patch'> extends true
  ? {
      params: PathParams<P, 'patch'>;
      query?: QueryParams<P, 'patch'>;
    }
  : {
      params?: PathParams<P, 'patch'>;
      query?: QueryParams<P, 'patch'>;
    };

// ============================================================================
// Helper Functions
// ============================================================================

/**
 * Resolve path parameters by replacing {paramName} with actual values
 */
function resolvePath(
  path: string,
  params?: Record<string, string | number | undefined>
): string {
  if (!params) return path;

  let resolved = path;
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) {
      resolved = resolved.replace(`{${key}}`, String(value));
    }
  }
  return resolved;
}

/**
 * Build query string from query parameters
 */
function buildQueryString(query?: Record<string, unknown>): string {
  if (!query) return '';

  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== null) {
      params.append(key, String(value));
    }
  }

  const queryString = params.toString();
  return queryString ? `?${queryString}` : '';
}

// ============================================================================
// Typed API Client
// ============================================================================

/**
 * Typed API client with path-literal type inference.
 *
 * All methods automatically infer response types based on the path and method.
 * Path parameters are type-checked and required when the endpoint has them.
 */
export const typedApi = {
  /**
   * Make a raw API call (for dynamic paths or special cases)
   */
  async call<T = unknown>(request: {
    method: string;
    path: string;
    body?: unknown;
    headers?: Record<string, string>;
    rawResponse?: boolean;
    isFormData?: boolean;
    skipCache?: boolean;
  }): Promise<T> {
    return api.call<T>(request);
  },

  /**
   * Make a GET request with automatic type inference
   */
  async get<P extends GetPaths>(
    path: P,
    options?: GetOptions<P>
  ): Promise<ResponseBody<P, 'get'>> {
    const resolvedPath = resolvePath(path as string, options?.params as Record<string, string>);
    const queryString = buildQueryString(options?.query as Record<string, unknown>);

    return api.call({
      method: 'GET',
      path: resolvedPath + queryString,
    });
  },

  /**
   * Make a POST request with automatic type inference
   */
  async post<P extends PostPaths>(
    path: P,
    body: RequestBody<P, 'post'>,
    options?: PostOptions<P>
  ): Promise<ResponseBody<P, 'post'>> {
    const resolvedPath = resolvePath(path as string, options?.params as Record<string, string>);
    const queryString = buildQueryString(options?.query as Record<string, unknown>);

    return api.call({
      method: 'POST',
      path: resolvedPath + queryString,
      body,
    });
  },

  /**
   * Make a PUT request with automatic type inference
   */
  async put<P extends PutPaths>(
    path: P,
    body: RequestBody<P, 'put'>,
    options?: PutOptions<P>
  ): Promise<ResponseBody<P, 'put'>> {
    const resolvedPath = resolvePath(path as string, options?.params as Record<string, string>);
    const queryString = buildQueryString(options?.query as Record<string, unknown>);

    return api.call({
      method: 'PUT',
      path: resolvedPath + queryString,
      body,
    });
  },

  /**
   * Make a DELETE request with automatic type inference
   */
  async delete<P extends DeletePaths>(
    path: P,
    options?: DeleteOptions<P>
  ): Promise<ResponseBody<P, 'delete'>> {
    const resolvedPath = resolvePath(path as string, options?.params as Record<string, string>);
    const queryString = buildQueryString(options?.query as Record<string, unknown>);

    return api.call({
      method: 'DELETE',
      path: resolvedPath + queryString,
      body: options?.body,
    });
  },

  /**
   * Make a PATCH request with automatic type inference
   */
  async patch<P extends PatchPaths>(
    path: P,
    body: RequestBody<P, 'patch'>,
    options?: PatchOptions<P>
  ): Promise<ResponseBody<P, 'patch'>> {
    const resolvedPath = resolvePath(path as string, options?.params as Record<string, string>);
    const queryString = buildQueryString(options?.query as Record<string, unknown>);

    return api.call({
      method: 'PATCH',
      path: resolvedPath + queryString,
      body,
    });
  },
};

// ============================================================================
// Legacy Compatibility
// ============================================================================

/**
 * Create a typed API client instance (for cases where you need a new instance)
 */
export function createTypedApi() {
  return typedApi;
}

export function resolveUrl(path: string): string {
  return api.resolveUrl(path);
}

/**
 * Raw API call for special cases (streaming, FormData).
 * Prefer typed methods (get/post/put/delete/patch) when possible.
 */
export async function rawApiCall<T = unknown>(request: {
  method: string;
  path: string;
  body?: unknown;
  headers?: Record<string, string>;
  rawResponse?: boolean;
  isFormData?: boolean;
}): Promise<T> {
  return api.call<T>(request);
}

// Default export for convenience
export default typedApi;
