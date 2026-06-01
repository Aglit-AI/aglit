import { HttpExecutor, configureRequestOptions, configureRequestUrl } from 'builder-util-runtime';
import type { DownloadOptions } from 'builder-util-runtime';
import type { URL } from 'node:url';
import type { ClientRequest, IncomingMessage, RequestOptions } from 'node:http';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';

export type NodeHttpRequestHeaderProvider = (input: {
  url: string;
  method: string;
  headers: Record<string, string>;
}) => Record<string, string> | null | undefined;

export class NodeHttpExecutor extends HttpExecutor<ClientRequest> {
  private requestHeaderProvider: NodeHttpRequestHeaderProvider | null = null;

  setRequestHeaderProvider(provider: NodeHttpRequestHeaderProvider | null): void {
    this.requestHeaderProvider = provider;
  }

  private normalizeHeaders(headers: RequestOptions['headers']): Record<string, string> {
    const normalized: Record<string, string> = {};
    if (!headers) {
      return normalized;
    }
    for (const [key, value] of Object.entries(headers)) {
      if (typeof value === 'string') {
        normalized[key] = value;
      } else if (typeof value === 'number') {
        normalized[key] = String(value);
      } else if (Array.isArray(value)) {
        normalized[key] = value.join(', ');
      }
    }
    return normalized;
  }

  private applyRequestHeaderProvider(
    url: string,
    method: string,
    headers: RequestOptions['headers']
  ): RequestOptions['headers'] {
    const baseHeaders = this.normalizeHeaders(headers);
    const provided = this.requestHeaderProvider?.({ url, method, headers: baseHeaders });
    return provided ? { ...baseHeaders, ...provided } : baseHeaders;
  }

  private requestUrlFromOptions(options: RequestOptions): string | null {
    const protocol = options.protocol || 'https:';
    const headers =
      options.headers && !Array.isArray(options.headers)
        ? (options.headers as Record<string, unknown>)
        : undefined;
    const host =
      options.hostname ||
      options.host ||
      (typeof headers?.Host === 'string' ? headers.Host : null) ||
      (typeof headers?.host === 'string' ? headers.host : null);
    if (!host) {
      return null;
    }
    const path = options.path || '/';
    try {
      return new globalThis.URL(String(path), `${protocol}//${host}`).toString();
    } catch {
      return null;
    }
  }

  async download(url: URL, destination: string, options: DownloadOptions): Promise<string> {
    return await options.cancellationToken.createPromise((resolve, reject, onCancel) => {
      const requestOptions: RequestOptions = {
        headers: this.applyRequestHeaderProvider(
          url.toString(),
          'GET',
          options.headers || undefined
        ),
      };
      configureRequestUrl(url, requestOptions);
      configureRequestOptions(requestOptions);
      this.doDownload(
        requestOptions,
        {
          destination,
          options,
          onCancel,
          callback: error => {
            if (error == null) {
              resolve(destination);
            } else {
              reject(error);
            }
          },
          responseHandler: null,
        },
        0
      );
    });
  }

  createRequest(
    options: RequestOptions,
    callback: (response: IncomingMessage) => void
  ): ClientRequest {
    const requestUrl = this.requestUrlFromOptions(options);
    if (requestUrl) {
      options.headers = this.applyRequestHeaderProvider(
        requestUrl,
        String(options.method || 'GET'),
        options.headers
      );
    }
    const protocol = options.protocol || 'https:';
    const request = (protocol === 'http:' ? httpRequest : httpsRequest)(options, callback);
    return request;
  }
}
