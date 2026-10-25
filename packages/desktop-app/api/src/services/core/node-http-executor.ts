import { HttpExecutor, configureRequestOptions, configureRequestUrl } from 'builder-util-runtime';
import type { DownloadOptions } from 'builder-util-runtime';
import type { URL } from 'node:url';
import type { ClientRequest, IncomingMessage, RequestOptions } from 'node:http';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';

// Public differential downloads never attach user or device credentials.
export class NodeHttpExecutor extends HttpExecutor<ClientRequest> {
  override addErrorAndTimeoutHandlers(request: ClientRequest, callback: (error: Error) => void, timeout = 60 * 1000): void {
    // The generic executor leaves a timeout listener on the reused TLS socket
    // for every range. Node's request timeout follows this request's lifecycle.
    request.setTimeout(timeout, () => {
      request.destroy();
      callback(new Error('Request timed out'));
    });
    request.on('error', callback);
    request.on('aborted', () => callback(new Error('Request has been aborted by the server')));
  }

  async download(url: URL, destination: string, options: DownloadOptions): Promise<string> {
    return await options.cancellationToken.createPromise((resolve, reject, onCancel) => {
      const requestOptions: RequestOptions = {
        headers: options.headers || undefined,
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
    const protocol = options.protocol || 'https:';
    const request = (protocol === 'http:' ? httpRequest : httpsRequest)(options, callback);
    return request;
  }
}
