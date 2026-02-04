import { HttpExecutor } from 'builder-util-runtime';
import type { ClientRequest, IncomingMessage, RequestOptions } from 'node:http';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';

export class NodeHttpExecutor extends HttpExecutor<ClientRequest> {
  createRequest(
    options: RequestOptions,
    callback: (response: IncomingMessage) => void
  ): ClientRequest {
    const protocol = options.protocol || 'https:';
    const request = (protocol === 'http:' ? httpRequest : httpsRequest)(options, callback);
    return request;
  }
}
