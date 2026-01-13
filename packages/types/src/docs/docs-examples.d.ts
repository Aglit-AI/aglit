export type DocsExampleLanguage =
  | 'curl'
  | 'typescript'
  | 'javascript'
  | 'python'
  | 'java'
  | 'go'
  | 'ruby'
  | 'rust'
  | 'scala'
  | 'cpp';
export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
export type JsonValue = string | number | boolean | null | JsonObject | JsonValue[];
export type JsonObject = {
  [key: string]: JsonValue;
};
export interface DocsExampleRequest {
  method: HttpMethod;
  path: string;
  headers?: Record<string, string>;
  body?: JsonObject;
  responseMode?: 'json' | 'text' | 'stream';
}
export interface DocsExampleEntry {
  id: string;
  title?: string;
  description?: string;
  request: DocsExampleRequest;
}
export type DocsExampleGroup = 'api' | 'tools';
export type DocsInstallCommand = {
  label: string;
  language?: string;
  commands: Partial<Record<DocsExampleGroup, string>>;
};
export declare const DOCS_LANGUAGE_OPTIONS: Array<{
  id: DocsExampleLanguage;
  label: string;
  codeLanguage: string;
}>;
export declare const DOCS_INSTALL_COMMANDS: Partial<
  Record<DocsExampleLanguage, DocsInstallCommand>
>;
export declare const resolveDocsInstallCommand: (
  language: DocsExampleLanguage,
  group: DocsExampleGroup
) => {
  label: string;
  command: string;
  language: string;
} | null;
export declare const buildDocsSnippet: (
  baseUrl: string,
  request: DocsExampleRequest,
  language: DocsExampleLanguage
) => string;
export declare const buildDocsSnippets: (
  baseUrl: string,
  request: DocsExampleRequest
) => {
  curl: string;
  typescript: string;
  javascript: string;
  python: string;
  java: string;
  go: string;
  ruby: string;
  rust: string;
  scala: string;
  cpp: string;
};
