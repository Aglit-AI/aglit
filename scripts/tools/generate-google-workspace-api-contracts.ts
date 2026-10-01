#!/usr/bin/env node
/**
 * Generate Google Workspace API-first action contracts from official Google Discovery docs.
 *
 * This script updates custom_web_google_docs/custom_web_google_sheets/custom_web_google_slides:
 * - spec.openapi.json
 * - action-schemas.generated.json
 * - actions/generated/google-workspace-api.generated.ts
 * - actions/generated/index.ts
 *
 * Run:
 *   node --experimental-strip-types scripts/tools/generate-google-workspace-api-contracts.ts
 */

const fs = require('node:fs');
const path = require('node:path');

const monorepoRoot = path.resolve(__dirname, '..', '..');
const toolsRoot = path.join(
  monorepoRoot,
  'packages',
  'default-workspace',
  'src',
  'tools'
);

const TOOL_CONFIGS = [
  {
    toolId: 'custom_web_google_docs',
    appId: 'google_docs',
    title: 'Google Docs Workspace API Tool',
    description:
      'Direct Google Docs Workspace API integration generated from official discovery schema.',
    website: 'developers.google.com/workspace/docs/api/reference/rest',
    discoveryUrl: 'https://docs.googleapis.com/$discovery/rest?version=v1',
    categories: ['Web', 'Google', 'Workspace', 'Docs', 'API'],
    inputSchemaName: 'GoogleDocsWorkspaceApiInput',
    outputSchemaName: 'GoogleDocsWorkspaceApiOutput',
  },
  {
    toolId: 'custom_web_google_sheets',
    appId: 'google_sheets',
    title: 'Google Sheets Workspace API Tool',
    description:
      'Google Sheets API for scripted create, read, format, and batch updates; workbook import creates a new Sheet.',
    website: 'developers.google.com/workspace/sheets/api/reference/rest',
    discoveryUrl: 'https://sheets.googleapis.com/$discovery/rest?version=v4',
    categories: ['Web', 'Google', 'Workspace', 'Sheets', 'API'],
    inputSchemaName: 'GoogleSheetsWorkspaceApiInput',
    outputSchemaName: 'GoogleSheetsWorkspaceApiOutput',
  },
  {
    toolId: 'custom_web_google_slides',
    appId: 'google_slides',
    title: 'Google Slides Workspace API Tool',
    description:
      'Direct Google Slides Workspace API integration generated from official discovery schema.',
    website: 'developers.google.com/workspace/slides/api/reference/rest',
    discoveryUrl: 'https://slides.googleapis.com/$discovery/rest?version=v1',
    categories: ['Web', 'Google', 'Workspace', 'Slides', 'API'],
    inputSchemaName: 'GoogleSlidesWorkspaceApiInput',
    outputSchemaName: 'GoogleSlidesWorkspaceApiOutput',
  },
];

const readJson = filePath => JSON.parse(fs.readFileSync(filePath, 'utf8'));

const writeTextIfChanged = (filePath, content) => {
  if (fs.existsSync(filePath)) {
    const previous = fs.readFileSync(filePath, 'utf8');
    if (previous === content) {
      return false;
    }
  }
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, 'utf8');
  return true;
};

const deepClone = value => JSON.parse(JSON.stringify(value));

const toNonEmptyString = value => {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : '';
};

const toTitleCase = value =>
  String(value || '')
    .split(/[^a-zA-Z0-9]+/)
    .filter(Boolean)
    .map(part => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');

const sanitizeForTs = value => JSON.stringify(value, null, 2);

const buildSchemaFromDiscoveryRefResolver = discovery => {
  const allSchemas = discovery?.schemas && typeof discovery.schemas === 'object' ? discovery.schemas : {};
  const cache = new Map();

  const derefValue = (value, stack = []) => {
    if (Array.isArray(value)) {
      return value.map(entry => derefValue(entry, stack));
    }
    if (!value || typeof value !== 'object') {
      return value;
    }

    if (typeof value.$ref === 'string') {
      return derefByName(value.$ref, stack);
    }

    const out = {};
    for (const [key, entry] of Object.entries(value)) {
      out[key] = derefValue(entry, stack);
    }
    return out;
  };

  const normalizePrimitiveType = type => {
    if (!type) return '';
    if (type === 'int32' || type === 'int64' || type === 'integer') return 'integer';
    if (type === 'float' || type === 'double' || type === 'number') return 'number';
    if (type === 'bool' || type === 'boolean') return 'boolean';
    if (type === 'array') return 'array';
    if (type === 'object') return 'object';
    if (type === 'string') return 'string';
    if (type === 'any') return '';
    return String(type);
  };

  const normalizeSchemaNode = raw => {
    if (!raw || typeof raw !== 'object') {
      return { type: 'object', additionalProperties: true };
    }

    if (typeof raw.$ref === 'string') {
      return derefByName(raw.$ref, []);
    }

    const node = deepClone(raw);

    if (node.id !== undefined) {
      delete node.id;
    }

    if (node.type) {
      const normalizedType = normalizePrimitiveType(node.type);
      if (normalizedType) {
        node.type = normalizedType;
      } else {
        delete node.type;
      }
    }

    if (node.format && typeof node.format !== 'string') {
      delete node.format;
    }

    if (node.properties && typeof node.properties === 'object') {
      const nextProps = {};
      for (const [propName, propSchema] of Object.entries(node.properties)) {
        nextProps[propName] = normalizeSchemaNode(propSchema);
      }
      node.properties = nextProps;
    }

    if (node.items) {
      node.items = normalizeSchemaNode(node.items);
    }

    if (node.additionalProperties && typeof node.additionalProperties === 'object') {
      node.additionalProperties = normalizeSchemaNode(node.additionalProperties);
    }

    if (node.enum && Array.isArray(node.enum)) {
      node.enum = node.enum.map(entry => String(entry));
    }

    if (node.type === 'object' && !node.properties && !node.additionalProperties) {
      node.additionalProperties = true;
    }

    return derefValue(node, []);
  };

  const derefByName = (schemaName, stack = []) => {
    const name = toNonEmptyString(schemaName);
    if (!name) {
      return { type: 'object', additionalProperties: true };
    }
    if (cache.has(name)) {
      return cache.get(name);
    }
    if (stack.includes(name)) {
      return { type: 'object', additionalProperties: true };
    }

    const raw = allSchemas[name];
    if (!raw || typeof raw !== 'object') {
      return { type: 'object', additionalProperties: true };
    }

    const placeholder = { type: 'object', additionalProperties: true };
    cache.set(name, placeholder);

    const normalized = normalizeSchemaNode(raw, [...stack, name]);
    cache.set(name, normalized);
    return normalized;
  };

  const resolveRef = schemaName => derefByName(schemaName, []);

  const resolveAllSchemas = () => {
    const out = {};
    for (const schemaName of Object.keys(allSchemas)) {
      out[schemaName] = resolveRef(schemaName);
    }
    return out;
  };

  return { resolveRef, resolveAllSchemas };
};

const normalizeParameterSchema = rawParam => {
  const param = rawParam && typeof rawParam === 'object' ? rawParam : {};
  const primitiveType = (() => {
    const type = toNonEmptyString(param.type).toLowerCase();
    if (type === 'integer' || type === 'int32' || type === 'int64') return 'integer';
    if (type === 'number' || type === 'float' || type === 'double') return 'number';
    if (type === 'boolean' || type === 'bool') return 'boolean';
    if (type === 'string') return 'string';
    if (type === 'array') return 'array';
    if (type === 'object') return 'object';
    return 'string';
  })();

  let baseSchema;
  if (primitiveType === 'array') {
    const itemTypeRaw =
      toNonEmptyString(param.itemType || param.items?.type || param.format || 'string').toLowerCase();
    const itemType =
      itemTypeRaw === 'integer' || itemTypeRaw === 'int32' || itemTypeRaw === 'int64'
        ? 'integer'
        : itemTypeRaw === 'number' || itemTypeRaw === 'float' || itemTypeRaw === 'double'
          ? 'number'
          : itemTypeRaw === 'boolean' || itemTypeRaw === 'bool'
            ? 'boolean'
            : 'string';
    baseSchema = {
      type: 'array',
      items: {
        type: itemType,
      },
    };
  } else if (primitiveType === 'object') {
    baseSchema = {
      type: 'object',
      additionalProperties: true,
    };
  } else {
    baseSchema = {
      type: primitiveType,
    };
  }

  if (param.repeated === true && baseSchema.type !== 'array') {
    baseSchema = {
      type: 'array',
      items: baseSchema,
    };
  }

  if (param.enum && Array.isArray(param.enum)) {
    baseSchema.enum = param.enum.map(entry => String(entry));
  }

  if (typeof param.pattern === 'string' && param.pattern.trim()) {
    baseSchema.pattern = param.pattern;
  }

  if (typeof param.minimum === 'string' || typeof param.minimum === 'number') {
    const parsed = Number(param.minimum);
    if (Number.isFinite(parsed)) {
      baseSchema.minimum = parsed;
    }
  }

  if (typeof param.maximum === 'string' || typeof param.maximum === 'number') {
    const parsed = Number(param.maximum);
    if (Number.isFinite(parsed)) {
      baseSchema.maximum = parsed;
    }
  }

  if (typeof param.default !== 'undefined') {
    baseSchema.default = param.default;
  }

  if (typeof param.description === 'string' && param.description.trim()) {
    baseSchema.description = param.description;
  }

  if (typeof param.format === 'string' && param.format.trim()) {
    baseSchema.format = param.format;
  }

  return baseSchema;
};

const collectDiscoveryMethods = discovery => {
  const methods = [];

  const visitResource = resource => {
    if (!resource || typeof resource !== 'object') return;

    if (resource.methods && typeof resource.methods === 'object') {
      for (const method of Object.values(resource.methods)) {
        if (!method || typeof method !== 'object') continue;
        methods.push(method);
      }
    }

    if (resource.resources && typeof resource.resources === 'object') {
      for (const nested of Object.values(resource.resources)) {
        visitResource(nested);
      }
    }
  };

  if (discovery.methods && typeof discovery.methods === 'object') {
    for (const method of Object.values(discovery.methods)) {
      if (!method || typeof method !== 'object') continue;
      methods.push(method);
    }
  }

  if (discovery.resources && typeof discovery.resources === 'object') {
    for (const resource of Object.values(discovery.resources)) {
      visitResource(resource);
    }
  }

  methods.sort((a, b) => String(a.id || '').localeCompare(String(b.id || '')));
  return methods;
};

const buildMethodEntry = (discovery, resolver, method) => {
  const action = toNonEmptyString(method.id);
  if (!action) return null;

  const parameters = {
    ...(discovery.parameters && typeof discovery.parameters === 'object' ? discovery.parameters : {}),
    ...(method.parameters && typeof method.parameters === 'object' ? method.parameters : {}),
  };

  const pathParams = {};
  const queryParams = {};
  const requiredPathParams = [];
  const requiredQueryParams = [];

  for (const [paramName, rawParam] of Object.entries(parameters)) {
    const location = toNonEmptyString(rawParam?.location || rawParam?.in).toLowerCase();
    const schema = normalizeParameterSchema(rawParam);
    if (location === 'path') {
      pathParams[paramName] = schema;
      if (rawParam?.required === true) {
        requiredPathParams.push(paramName);
      }
      continue;
    }
    if (location === 'query' || location === '') {
      queryParams[paramName] = schema;
      if (rawParam?.required === true) {
        requiredQueryParams.push(paramName);
      }
    }
  }

  const requestRef = toNonEmptyString(method.request?.$ref);
  const responseRef = toNonEmptyString(method.response?.$ref);

  const requestSchema = requestRef ? resolver.resolveRef(requestRef) : undefined;
  const responseSchema = responseRef ? resolver.resolveRef(responseRef) : { type: 'object', additionalProperties: true };

  const methodEntry = {
    action,
    httpMethod: toNonEmptyString(method.httpMethod || method.method || 'GET').toUpperCase(),
    pathTemplate: toNonEmptyString(method.path),
    flatPath: toNonEmptyString(method.flatPath),
    description: toNonEmptyString(method.description),
    scopes: Array.isArray(method.scopes) ? method.scopes.map(value => String(value)) : [],
    requestSchemaName: requestRef || undefined,
    responseSchemaName: responseRef || undefined,
    parameters: {
      path: {
        properties: pathParams,
        required: requiredPathParams,
      },
      query: {
        properties: queryParams,
        required: requiredQueryParams,
      },
    },
    requestSchema,
    responseSchema,
  };

  return methodEntry;
};

const buildActionInputSchema = methodEntry => {
  const hasPathParams = Object.keys(methodEntry.parameters.path.properties).length > 0;
  const hasQueryParams = Object.keys(methodEntry.parameters.query.properties).length > 0;
  const hasBody = Boolean(methodEntry.requestSchema);

  const properties = {
    action: {
      type: 'string',
      const: methodEntry.action,
      description: `Discovery method id for ${methodEntry.action}`,
    },
    accessToken: {
      type: 'string',
      description:
        'Optional Google OAuth access token override. If omitted, tool resolves token from local Google OAuth session.',
    },
    ...(toolId === 'custom_web_google_sheets'
      ? {
          openLiveView: {
            type: 'boolean',
            description:
              'For create_spreadsheet or get_sheet, explicitly open the sheet in a browser and capture a preview. Defaults to false; the API result and URL return immediately without browser navigation.',
          },
        }
      : {}),
  };

  const required = ['action'];

  if (hasPathParams) {
    properties.pathParams = {
      type: 'object',
      additionalProperties: false,
      properties: methodEntry.parameters.path.properties,
      ...(methodEntry.parameters.path.required.length > 0
        ? { required: methodEntry.parameters.path.required }
        : {}),
      description: 'Path parameters for this method.',
    };
    if (methodEntry.parameters.path.required.length > 0) {
      required.push('pathParams');
    }
  }

  if (hasQueryParams) {
    properties.query = {
      type: 'object',
      additionalProperties: false,
      properties: methodEntry.parameters.query.properties,
      ...(methodEntry.parameters.query.required.length > 0
        ? { required: methodEntry.parameters.query.required }
        : {}),
      description: 'Query string parameters for this method.',
    };
  }

  if (hasBody) {
    properties.body = methodEntry.requestSchema;
  }

  return {
    type: 'object',
    additionalProperties: false,
    required,
    properties,
  };
};

const buildActionOutputSchema = methodEntry => ({
  type: 'object',
  additionalProperties: false,
  required: ['success', 'action', 'status'],
  properties: {
    success: {
      type: 'boolean',
    },
    action: {
      type: 'string',
      const: methodEntry.action,
    },
    status: {
      type: 'integer',
      description: 'HTTP status code from Google API response.',
    },
    appId: {
      type: 'string',
      description: 'Google Workspace app id context.',
    },
    needsUserAction: {
      type: 'boolean',
    },
    reason: {
      type: 'string',
    },
    error: {
      type: 'string',
    },
    data: methodEntry.responseSchema,
  },
});

const buildTopLevelInputSchema = (schemaName, actions, toolId) => ({
  type: 'object',
  additionalProperties: false,
  required: ['action'],
  properties: {
    action: {
      type: 'string',
      enum: actions,
      description:
        'Google Discovery method id. Per-action schemas in action-schemas.generated.json provide verbatim request parameter/body shapes.',
    },
    accessToken: {
      type: 'string',
      description:
        'Optional Google OAuth access token override. If omitted, tool resolves token from local Google OAuth session.',
    },
    pathParams: {
      type: 'object',
      additionalProperties: true,
      description: 'Method path parameters (shape depends on action).',
    },
    query: {
      type: 'object',
      additionalProperties: true,
      description: 'Method query parameters (shape depends on action).',
    },
    body: {
      type: 'object',
      additionalProperties: true,
      description: 'Method request body (shape depends on action).',
    },
  },
  title: schemaName,
});

const buildTopLevelOutputSchema = schemaName => ({
  type: 'object',
  additionalProperties: false,
  required: ['success', 'action', 'status'],
  properties: {
    success: {
      type: 'boolean',
    },
    action: {
      type: 'string',
    },
    status: {
      type: 'integer',
    },
    appId: {
      type: 'string',
    },
    needsUserAction: {
      type: 'boolean',
    },
    reason: {
      type: 'string',
    },
    error: {
      type: 'string',
    },
    data: {
      type: 'object',
      additionalProperties: true,
    },
  },
  title: schemaName,
});

const buildSpecDocument = ({ config, discovery, actions, topInputSchema, topOutputSchema, discoverySchemas }) => ({
  openapi: '3.1.0',
  info: {
    title: config.title,
    version: toNonEmptyString(discovery.revision) || 'generated',
    description: config.description,
  },
  'x-tool-id': config.toolId,
  'x-tool-name': toTitleCase(config.toolId.replace(/^custom_web_/, '').replace(/_/g, ' ')),
  'x-tool-website': config.website,
  'x-tool-categories': config.categories,
  'x-aglit-action-contract-source': 'google-discovery',
  'x-aglit-discovery-url': config.discoveryUrl,
  'x-tool-input-schema': `#/components/schemas/${config.inputSchemaName}`,
  'x-tool-output-schema': `#/components/schemas/${config.outputSchemaName}`,
  paths: {
    [(`/tools/${config.toolId.replace(/^custom_web_/, '').replace(/_/g, '-')}`)]: {
      post: {
        operationId: `${config.toolId}Invoke`,
        summary: `Invoke ${config.toolId} discovery action.`,
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                $ref: `#/components/schemas/${config.inputSchemaName}`,
              },
            },
          },
        },
        responses: {
          200: {
            description: 'Tool response',
            content: {
              'application/json': {
                schema: {
                  $ref: `#/components/schemas/${config.outputSchemaName}`,
                },
              },
            },
          },
        },
      },
    },
  },
  components: {
    schemas: {
      [config.inputSchemaName]: topInputSchema,
      [config.outputSchemaName]: topOutputSchema,
      ...discoverySchemas,
    },
  },
});

const buildIndexSource = actions => `import type { GeneratedActionHandler } from './types';
import { runToolAction } from './impl';

export const GENERATED_ACTION_IDS = ${JSON.stringify(actions, null, 2)} as const;

export const GENERATED_ACTION_HANDLERS: Record<string, GeneratedActionHandler> =
  Object.fromEntries(
    GENERATED_ACTION_IDS.map(action => [action, runToolAction])
  ) as Record<string, GeneratedActionHandler>;
`;

const buildGeneratedMethodSpecSource = payload => `// Auto-generated by scripts/tools/generate-google-workspace-api-contracts.ts
// Do not edit manually.

export const GOOGLE_WORKSPACE_API_SPEC = ${sanitizeForTs(payload)} as const;
`;

const fetchDiscovery = async url => {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Failed to fetch discovery doc ${url}: HTTP ${response.status}`);
  }
  return await response.json();
};

const generateForTool = async config => {
  const toolDir = path.join(toolsRoot, config.toolId);
  if (!fs.existsSync(toolDir)) {
    throw new Error(`Tool directory not found for ${config.toolId}: ${toolDir}`);
  }

  const discovery = await fetchDiscovery(config.discoveryUrl);
  const resolver = buildSchemaFromDiscoveryRefResolver(discovery);
  const discoveredMethods = collectDiscoveryMethods(discovery);

  const methodEntries = [];
  for (const method of discoveredMethods) {
    const entry = buildMethodEntry(discovery, resolver, method);
    if (!entry) continue;
    methodEntries.push(entry);
  }

  methodEntries.sort((a, b) => a.action.localeCompare(b.action));
  const actions = methodEntries.map(entry => entry.action);

  if (actions.length === 0) {
    throw new Error(`No methods discovered for ${config.toolId}`);
  }

  const inputSchemasByAction = {};
  const outputSchemasByAction = {};
  const actionsContract = {};

  for (const methodEntry of methodEntries) {
    const inputSchema = buildActionInputSchema(methodEntry);
    const outputSchema = buildActionOutputSchema(methodEntry);
    inputSchemasByAction[methodEntry.action] = inputSchema;
    outputSchemasByAction[methodEntry.action] = outputSchema;
    actionsContract[methodEntry.action] = {
      inputSchema,
      outputSchema,
      input: inputSchema,
      output: outputSchema,
    };
  }

  const topInputSchema = buildTopLevelInputSchema(config.inputSchemaName, actions, config.toolId);
  const topOutputSchema = buildTopLevelOutputSchema(config.outputSchemaName);
  const discoverySchemas = resolver.resolveAllSchemas();

  const specDocument = buildSpecDocument({
    config,
    discovery,
    actions,
    topInputSchema,
    topOutputSchema,
    discoverySchemas,
  });

  const actionSchemaDocument = {
    toolId: config.toolId,
    generatedAt: new Date().toISOString(),
    sourceSpec: 'spec.openapi.json',
    sourceDiscoveryUrl: config.discoveryUrl,
    inputSchemaPointer: `#/components/schemas/${config.inputSchemaName}`,
    outputSchemaPointer: `#/components/schemas/${config.outputSchemaName}`,
    inputSchema: topInputSchema,
    outputSchema: topOutputSchema,
    inputSchemasByAction,
    outputSchemasByAction,
    actions: actionsContract,
    mcpFlattened: false,
  };

  const methodSpec = {
    toolId: config.toolId,
    appId: config.appId,
    serviceName: toNonEmptyString(discovery.name),
    serviceVersion: toNonEmptyString(discovery.version),
    discoveryUrl: config.discoveryUrl,
    rootUrl: toNonEmptyString(discovery.rootUrl),
    servicePath: toNonEmptyString(discovery.servicePath),
    generatedAt: new Date().toISOString(),
    methods: Object.fromEntries(
      methodEntries.map(entry => [
        entry.action,
        {
          action: entry.action,
          httpMethod: entry.httpMethod,
          pathTemplate: entry.pathTemplate,
          flatPath: entry.flatPath,
          description: entry.description,
          scopes: entry.scopes,
          requestSchemaName: entry.requestSchemaName,
          responseSchemaName: entry.responseSchemaName,
          parameters: {
            path: {
              properties: entry.parameters.path.properties,
              required: entry.parameters.path.required,
            },
            query: {
              properties: entry.parameters.query.properties,
              required: entry.parameters.query.required,
            },
          },
        },
      ])
    ),
  };

  let filesWritten = 0;

  if (
    writeTextIfChanged(path.join(toolDir, 'spec.openapi.json'), `${JSON.stringify(specDocument, null, 2)}\n`)
  ) {
    filesWritten += 1;
  }

  if (
    writeTextIfChanged(
      path.join(toolDir, 'action-schemas.generated.json'),
      `${JSON.stringify(actionSchemaDocument, null, 2)}\n`
    )
  ) {
    filesWritten += 1;
  }

  if (
    writeTextIfChanged(
      path.join(toolDir, 'actions', 'generated', 'google-workspace-api.generated.ts'),
      buildGeneratedMethodSpecSource(methodSpec)
    )
  ) {
    filesWritten += 1;
  }

  if (
    writeTextIfChanged(
      path.join(toolDir, 'actions', 'generated', 'index.ts'),
      buildIndexSource(actions)
    )
  ) {
    filesWritten += 1;
  }

  return {
    toolId: config.toolId,
    actions: actions.length,
    filesWritten,
  };
};

const run = async () => {
  const startedAt = Date.now();
  const summaries = [];

  for (const config of TOOL_CONFIGS) {
    const summary = await generateForTool(config);
    summaries.push(summary);
  }

  const elapsedMs = Date.now() - startedAt;
  for (const summary of summaries) {
    console.log(
      `[google-workspace-contracts] ${summary.toolId}: ${summary.actions} actions, files updated=${summary.filesWritten}`
    );
  }
  console.log(`[google-workspace-contracts] completed in ${elapsedMs}ms`);
};

run().catch(error => {
  const message = error instanceof Error ? error.stack || error.message : String(error);
  console.error(`[google-workspace-contracts] failed: ${message}`);
  process.exit(1);
});
