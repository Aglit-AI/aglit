export type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
export declare class HttpError extends Error {
    readonly status: number;
    readonly statusText: string;
    readonly url: string;
    readonly body: unknown;
    constructor(params: {
        status: number;
        statusText: string;
        url: string;
        body: unknown;
    });
}
export declare function parseResponseBody(response: Response): Promise<unknown>;
export declare function buildUrl(params: {
    baseUrl: string;
    path: string;
    query?: Record<string, unknown> | undefined;
}): string;
export declare function compilePath(pathTemplate: string, pathParams?: Record<string, unknown> | undefined): string;
