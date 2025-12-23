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

export type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonObject
  | JsonValue[];

export type JsonObject = { [key: string]: JsonValue };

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

export const DOCS_LANGUAGE_OPTIONS: Array<{
  id: DocsExampleLanguage;
  label: string;
  codeLanguage: string;
}> = [
  { id: 'curl', label: 'cURL', codeLanguage: 'bash' },
  { id: 'typescript', label: 'TypeScript', codeLanguage: 'typescript' },
  { id: 'javascript', label: 'JavaScript', codeLanguage: 'javascript' },
  { id: 'python', label: 'Python', codeLanguage: 'python' },
  { id: 'java', label: 'Java', codeLanguage: 'java' },
  { id: 'go', label: 'Go', codeLanguage: 'go' },
  { id: 'ruby', label: 'Ruby', codeLanguage: 'ruby' },
  { id: 'rust', label: 'Rust', codeLanguage: 'rust' },
  { id: 'scala', label: 'Scala', codeLanguage: 'scala' },
  { id: 'cpp', label: 'C++', codeLanguage: 'cpp' },
];

export const DOCS_INSTALL_COMMANDS: Partial<Record<DocsExampleLanguage, DocsInstallCommand>> = {
  typescript: {
    label: 'Install SDK',
    commands: {
      api: 'npm install @aglit-ai/sdk-typescript',
      tools: 'npm install @aglit-ai/sdk-typescript',
    },
  },
  javascript: {
    label: 'Install SDK',
    commands: {
      api: 'npm install @aglit-ai/sdk-javascript',
      tools: 'npm install @aglit-ai/sdk-javascript',
    },
  },
  python: {
    label: 'Install SDK',
    commands: {
      api: 'pip install openapi-client',
      tools: 'pip install openapi-client',
    },
  },
  java: {
    label: 'Install SDK',
    language: 'bash',
    commands: {
      api: './gradlew publishToMavenLocal',
      tools: './gradlew publishToMavenLocal',
    },
  },
  go: {
    label: 'Install SDK',
    commands: {
      api: 'go get github.com/Aglit-AI/sdk-go/desktop@latest',
      tools: 'go get github.com/Aglit-AI/sdk-go/tools@latest',
    },
  },
  ruby: {
    label: 'Install SDK',
    commands: {
      api: 'gem install openapi_client',
      tools: 'gem install openapi_client',
    },
  },
  rust: {
    label: 'Install SDK',
    commands: {
      api: 'cargo add openapi',
      tools: 'cargo add openapi',
    },
  },
  scala: {
    label: 'Install SDK',
    commands: {
      api: 'sbt publishLocal',
      tools: 'sbt publishLocal',
    },
  },
  cpp: {
    label: 'Install SDK',
    language: 'bash',
    commands: {
      api: 'cmake --build ./build',
      tools: 'cmake --build ./build',
    },
  },
};

export const resolveDocsInstallCommand = (
  language: DocsExampleLanguage,
  group: DocsExampleGroup
) => {
  const entry = DOCS_INSTALL_COMMANDS[language];
  if (!entry) {
    return null;
  }
  const command = entry.commands[group] ?? entry.commands.api ?? entry.commands.tools;
  if (!command) {
    return null;
  }
  return {
    label: entry.label,
    command,
    language: entry.language ?? 'bash',
  };
};

const joinUrl = (baseUrl: string, path: string) => {
  const trimmedBase = baseUrl.endsWith('/') ? baseUrl.slice(0, -1) : baseUrl;
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  return `${trimmedBase}${normalizedPath}`;
};

const ensureContentType = (headers: Record<string, string>, body?: unknown) => {
  if (body === undefined) {
    return headers;
  }
  const normalized = Object.keys(headers).some(header => header.toLowerCase() === 'content-type');
  if (normalized) {
    return headers;
  }
  return { ...headers, 'Content-Type': 'application/json' };
};

const serializeBody = (body?: unknown, pretty = true) => {
  if (body === undefined) {
    return null;
  }
  if (typeof body === 'string') {
    return body;
  }
  return JSON.stringify(body, null, pretty ? 2 : 0);
};

const escapeCurlBody = (body: string) => body.replace(/'/g, "'\\''");

const escapeJavaString = (value: string) =>
  value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');

const formatHeadersObject = (headers: Record<string, string>, indent = 2) => {
  const entries = Object.entries(headers);
  if (entries.length === 0) {
    return null;
  }
  const padding = ' '.repeat(indent);
  return entries.map(([key, value]) => `${padding}"${key}": "${value}"`).join(',\n');
};

const buildCurlSnippet = (baseUrl: string, request: DocsExampleRequest) => {
  const url = joinUrl(baseUrl, request.path);
  const headers = ensureContentType(request.headers ?? {}, request.body);
  const body = serializeBody(request.body, true);
  const lines: string[] = [];
  lines.push(`curl -X ${request.method.toUpperCase()} ${url} \\`);
  Object.entries(headers).forEach(([key, value]) => {
    lines.push(`  -H '${key}: ${value}' \\`);
  });
  if (body !== null) {
    lines.push(`  -d '${escapeCurlBody(body)}'`);
  } else {
    lines[lines.length - 1] = lines[lines.length - 1].replace(/ \\$/, '');
  }
  return lines.join('\n');
};

const buildFetchSnippet = (
  baseUrl: string,
  request: DocsExampleRequest,
  language: 'typescript' | 'javascript'
) => {
  const url = joinUrl(baseUrl, request.path);
  const headers = ensureContentType(request.headers ?? {}, request.body);
  const body = serializeBody(request.body, true);
  const headerEntries = formatHeadersObject(headers, 4);
  const hasHeaders = Boolean(headerEntries);
  const hasBody = body !== null;
  const lines: string[] = [];
  const payloadLine =
    hasBody && typeof request.body !== 'string'
      ? `const payload = ${body};`
      : hasBody
        ? `const payload = ${JSON.stringify(body)};`
        : null;
  if (payloadLine) {
    lines.push(payloadLine);
    lines.push('');
  }
  lines.push('const response = await fetch(');
  lines.push(`  "${url}",`);
  lines.push('  {');
  lines.push(`    method: "${request.method.toUpperCase()}",`);
  if (hasHeaders) {
    lines.push('    headers: {');
    lines.push(headerEntries ?? '');
    lines.push('    },');
  }
  if (hasBody) {
    lines.push('    body: JSON.stringify(payload),');
  }
  lines.push('  }');
  lines.push(');');
  if (language === 'typescript') {
    lines.push('const data = (await response.json()) as unknown;');
  } else {
    lines.push('const data = await response.json();');
  }
  lines.push('console.log(data);');
  return lines.join('\n');
};

const buildPythonSnippet = (baseUrl: string, request: DocsExampleRequest) => {
  const url = joinUrl(baseUrl, request.path);
  const headers = ensureContentType(request.headers ?? {}, request.body);
  const body = serializeBody(request.body, true);
  const hasBody = body !== null;
  const headerEntries = Object.entries(headers)
    .map(([key, value]) => `    "${key}": "${value}"`)
    .join(',\n');
  const lines: string[] = [];
  lines.push('import requests');
  lines.push('');
  if (Object.keys(headers).length > 0) {
    lines.push('headers = {');
    lines.push(headerEntries);
    lines.push('}');
  } else {
    lines.push('headers = {}');
  }
  if (hasBody) {
    lines.push(`payload = ${body}`);
  }
  const method = request.method.toLowerCase();
  const args: string[] = [`"${url}"`];
  if (hasBody) {
    args.push('json=payload');
  }
  if (Object.keys(headers).length > 0) {
    args.push('headers=headers');
  }
  lines.push(`response = requests.${method}(${args.join(', ')})`);
  lines.push('print(response.json())');
  return lines.join('\n');
};

const buildJavaSnippet = (baseUrl: string, request: DocsExampleRequest) => {
  const url = joinUrl(baseUrl, request.path);
  const headers = ensureContentType(request.headers ?? {}, request.body);
  const body = serializeBody(request.body, true);
  const hasBody = body !== null;
  const headerLines = Object.entries(headers).map(
    ([key, value]) => `        .addHeader("${key}", "${value}")`
  );
  const lines: string[] = [];
  lines.push('import okhttp3.MediaType;');
  lines.push('import okhttp3.OkHttpClient;');
  lines.push('import okhttp3.Request;');
  lines.push('import okhttp3.RequestBody;');
  lines.push('import okhttp3.Response;');
  lines.push('');
  lines.push('public class Example {');
  lines.push('  public static void main(String[] args) throws Exception {');
  lines.push('    OkHttpClient client = new OkHttpClient();');
  if (hasBody) {
    const json = escapeJavaString(body ?? '');
    lines.push('    MediaType JSON = MediaType.parse("application/json; charset=utf-8");');
    lines.push(`    String json = "${json}";`);
    lines.push('    RequestBody body = RequestBody.create(json, JSON);');
  }
  lines.push('    Request request = new Request.Builder()');
  lines.push(`        .url("${url}")`);
  if (request.method.toUpperCase() === 'GET' && !hasBody) {
    lines.push('        .get()');
  } else if (request.method.toUpperCase() === 'DELETE' && !hasBody) {
    lines.push('        .delete()');
  } else {
    lines.push(`        .method("${request.method.toUpperCase()}", body)`);
  }
  if (headerLines.length > 0) {
    lines.push(...headerLines);
  }
  lines.push('        .build();');
  lines.push('');
  lines.push('    try (Response response = client.newCall(request).execute()) {');
  lines.push('      System.out.println(response.body().string());');
  lines.push('    }');
  lines.push('  }');
  lines.push('}');
  return lines.join('\n');
};

const buildGoSnippet = (baseUrl: string, request: DocsExampleRequest) => {
  const url = joinUrl(baseUrl, request.path);
  const headers = ensureContentType(request.headers ?? {}, request.body);
  const body = serializeBody(request.body, true);
  const hasBody = body !== null;
  const lines: string[] = [];
  lines.push('package main');
  lines.push('');
  lines.push('import (');
  lines.push('  "bytes"');
  lines.push('  "fmt"');
  lines.push('  "io"');
  lines.push('  "net/http"');
  lines.push(')');
  lines.push('');
  lines.push('func main() {');
  if (hasBody) {
    lines.push(`  payload := []byte(${JSON.stringify(body)})`);
  }
  lines.push(
    `  req, err := http.NewRequest("${request.method.toUpperCase()}", "${url}", ${
      hasBody ? 'bytes.NewBuffer(payload)' : 'nil'
    })`
  );
  lines.push('  if err != nil {');
  lines.push('    panic(err)');
  lines.push('  }');
  Object.entries(headers).forEach(([key, value]) => {
    lines.push(`  req.Header.Set("${key}", "${value}")`);
  });
  lines.push('  client := &http.Client{}');
  lines.push('  resp, err := client.Do(req)');
  lines.push('  if err != nil {');
  lines.push('    panic(err)');
  lines.push('  }');
  lines.push('  defer resp.Body.Close()');
  lines.push('  bodyBytes, err := io.ReadAll(resp.Body)');
  lines.push('  if err != nil {');
  lines.push('    panic(err)');
  lines.push('  }');
  lines.push('  fmt.Println(string(bodyBytes))');
  lines.push('}');
  return lines.join('\n');
};

const buildRubySnippet = (baseUrl: string, request: DocsExampleRequest) => {
  const url = joinUrl(baseUrl, request.path);
  const headers = ensureContentType(request.headers ?? {}, request.body);
  const body = serializeBody(request.body, true);
  const hasBody = body !== null;
  const method = request.method.toUpperCase();
  const requestClass =
    method === 'GET'
      ? 'Net::HTTP::Get'
      : method === 'DELETE'
        ? 'Net::HTTP::Delete'
        : 'Net::HTTP::Post';
  const lines: string[] = [];
  lines.push("require 'uri'");
  lines.push("require 'net/http'");
  lines.push("require 'json'");
  lines.push('');
  lines.push(`url = URI("${url}")`);
  lines.push('http = Net::HTTP.new(url.host, url.port)');
  lines.push('http.use_ssl = url.scheme == "https"');
  lines.push('');
  lines.push(`request = ${requestClass}.new(url)`);
  Object.entries(headers).forEach(([key, value]) => {
    lines.push(`request["${key}"] = "${value}"`);
  });
  if (hasBody) {
    lines.push(`request.body = ${JSON.stringify(body)}`);
  }
  lines.push('');
  lines.push('response = http.request(request)');
  lines.push('puts response.body');
  return lines.join('\n');
};

const buildRustSnippet = (baseUrl: string, request: DocsExampleRequest) => {
  const url = joinUrl(baseUrl, request.path);
  const headers = ensureContentType(request.headers ?? {}, request.body);
  const body = serializeBody(request.body, true);
  const hasBody = body !== null;
  const lines: string[] = [];
  lines.push('use reqwest::blocking::Client;');
  lines.push('use reqwest::header::{HeaderMap, HeaderValue, CONTENT_TYPE};');
  lines.push('');
  lines.push('fn main() -> Result<(), Box<dyn std::error::Error>> {');
  lines.push('  let client = Client::new();');
  lines.push(
    `  let mut request = client.request(reqwest::Method::${request.method.toUpperCase()}, "${url}");`
  );
  const headerEntries = Object.entries(headers);
  if (headerEntries.length > 0) {
    lines.push('  let mut headers = HeaderMap::new();');
    headerEntries.forEach(([key, value]) => {
      if (key.toLowerCase() === 'content-type') {
        lines.push(`  headers.insert(CONTENT_TYPE, HeaderValue::from_static("${value}"));`);
      } else {
        lines.push(`  headers.insert("${key}", HeaderValue::from_static("${value}"));`);
      }
    });
    lines.push('  request = request.headers(headers);');
  }
  if (hasBody) {
    lines.push(`  let body = r#"${body}"#;`);
    lines.push('  request = request.body(body);');
  }
  lines.push('  let response = request.send()?;');
  lines.push('  let text = response.text()?;');
  lines.push('  println!("{}", text);');
  lines.push('  Ok(())');
  lines.push('}');
  return lines.join('\n');
};

const buildScalaSnippet = (baseUrl: string, request: DocsExampleRequest) => {
  const url = joinUrl(baseUrl, request.path);
  const headers = ensureContentType(request.headers ?? {}, request.body);
  const body = serializeBody(request.body, true);
  const hasBody = body !== null;
  const lines: string[] = [];
  lines.push('import java.net.URI');
  lines.push('import java.net.http.{HttpClient, HttpRequest, HttpResponse}');
  lines.push('');
  lines.push('object Example {');
  lines.push('  def main(args: Array[String]): Unit = {');
  lines.push('    val client = HttpClient.newHttpClient()');
  if (hasBody) {
    lines.push(`    val body = """${body?.replace(/"""/g, '\\"\\"\\"')}"""`);
  }
  lines.push('    val request = HttpRequest.newBuilder()');
  lines.push(`      .uri(URI.create("${url}"))`);
  Object.entries(headers).forEach(([key, value]) => {
    lines.push(`      .header("${key}", "${value}")`);
  });
  if (request.method.toUpperCase() === 'GET' && !hasBody) {
    lines.push('      .GET()');
  } else if (request.method.toUpperCase() === 'DELETE' && !hasBody) {
    lines.push('      .DELETE()');
  } else if (hasBody) {
    lines.push(
      `      .method("${request.method.toUpperCase()}", HttpRequest.BodyPublishers.ofString(body))`
    );
  } else {
    lines.push(
      `      .method("${request.method.toUpperCase()}", HttpRequest.BodyPublishers.noBody())`
    );
  }
  lines.push('      .build()');
  lines.push('');
  lines.push('    val response = client.send(request, HttpResponse.BodyHandlers.ofString())');
  lines.push('    println(response.body())');
  lines.push('  }');
  lines.push('}');
  return lines.join('\n');
};

const buildCppSnippet = (baseUrl: string, request: DocsExampleRequest) => {
  const url = joinUrl(baseUrl, request.path);
  const headers = ensureContentType(request.headers ?? {}, request.body);
  const body = serializeBody(request.body, true);
  const hasBody = body !== null;
  const lines: string[] = [];
  lines.push('#include <curl/curl.h>');
  lines.push('#include <iostream>');
  lines.push('');
  lines.push(
    'static size_t writeCallback(void* contents, size_t size, size_t nmemb, void* userp) {'
  );
  lines.push('  std::cout.write(static_cast<const char*>(contents), size * nmemb);');
  lines.push('  return size * nmemb;');
  lines.push('}');
  lines.push('');
  lines.push('int main() {');
  lines.push('  CURL* curl = curl_easy_init();');
  lines.push('  if (!curl) {');
  lines.push('    return 1;');
  lines.push('  }');
  lines.push(`  curl_easy_setopt(curl, CURLOPT_URL, "${url}");`);
  lines.push(
    '  curl_easy_setopt(curl, CURLOPT_CUSTOMREQUEST, "' + request.method.toUpperCase() + '");'
  );
  lines.push('  curl_easy_setopt(curl, CURLOPT_WRITEFUNCTION, writeCallback);');
  lines.push('');
  lines.push('  struct curl_slist* headers = nullptr;');
  Object.entries(headers).forEach(([key, value]) => {
    lines.push(`  headers = curl_slist_append(headers, "${key}: ${value}");`);
  });
  lines.push('  curl_easy_setopt(curl, CURLOPT_HTTPHEADER, headers);');
  if (hasBody) {
    lines.push(`  const char* payload = ${JSON.stringify(body)};`);
    lines.push('  curl_easy_setopt(curl, CURLOPT_POSTFIELDS, payload);');
  }
  lines.push('');
  lines.push('  CURLcode res = curl_easy_perform(curl);');
  lines.push('  if (res != CURLE_OK) {');
  lines.push('    std::cerr << "curl error: " << curl_easy_strerror(res) << std::endl;');
  lines.push('  }');
  lines.push('  curl_slist_free_all(headers);');
  lines.push('  curl_easy_cleanup(curl);');
  lines.push('  return res == CURLE_OK ? 0 : 1;');
  lines.push('}');
  return lines.join('\n');
};

export const buildDocsSnippet = (
  baseUrl: string,
  request: DocsExampleRequest,
  language: DocsExampleLanguage
) => {
  switch (language) {
    case 'curl':
      return buildCurlSnippet(baseUrl, request);
    case 'typescript':
      return buildFetchSnippet(baseUrl, request, 'typescript');
    case 'javascript':
      return buildFetchSnippet(baseUrl, request, 'javascript');
    case 'python':
      return buildPythonSnippet(baseUrl, request);
    case 'java':
      return buildJavaSnippet(baseUrl, request);
    case 'go':
      return buildGoSnippet(baseUrl, request);
    case 'ruby':
      return buildRubySnippet(baseUrl, request);
    case 'rust':
      return buildRustSnippet(baseUrl, request);
    case 'scala':
      return buildScalaSnippet(baseUrl, request);
    case 'cpp':
      return buildCppSnippet(baseUrl, request);
  }
};

export const buildDocsSnippets = (baseUrl: string, request: DocsExampleRequest) => ({
  curl: buildCurlSnippet(baseUrl, request),
  typescript: buildFetchSnippet(baseUrl, request, 'typescript'),
  javascript: buildFetchSnippet(baseUrl, request, 'javascript'),
  python: buildPythonSnippet(baseUrl, request),
  java: buildJavaSnippet(baseUrl, request),
  go: buildGoSnippet(baseUrl, request),
  ruby: buildRubySnippet(baseUrl, request),
  rust: buildRustSnippet(baseUrl, request),
  scala: buildScalaSnippet(baseUrl, request),
  cpp: buildCppSnippet(baseUrl, request),
});
