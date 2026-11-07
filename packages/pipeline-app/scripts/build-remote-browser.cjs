'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { build } = require('esbuild');
const root = path.resolve(__dirname, '../../..');
const source = file => path.join(root, file).replace(/\\/g, '/');
build({
  entryPoints: [source('packages/pipeline-app/src/remote-browser.mts')],
  bundle: true, write: false, platform: 'browser', format: 'iife', target: ['es2022'],
  minify: true, legalComments: 'none',
  define: { 'import.meta.env': '{}' },
  nodePaths: (process.env.NODE_PATH || '').split(path.delimiter).filter(Boolean),
  plugins: [{
    name: 'canonical-browser-sources',
    setup(builder) {
      // Select the canonical package leaves needed by this surface. Do not bundle
      // unrelated desktop stores, chat hydration, Node transports or native bridges.
      builder.onResolve({ filter: /^@aglit-ai\/types$/ }, () => ({ path: 'types', namespace: 'pipeline-shared' }));
      builder.onResolve({ filter: /^@aglit-ai\/public-api-client$/ }, () => ({ path: 'identity', namespace: 'pipeline-shared' }));
      builder.onLoad({ filter: /.*/, namespace: 'pipeline-shared' }, args => ({
        contents: args.path === 'types'
          ? 'export {buildRuntimeApiPath,RuntimeApiEndpoint,matchRoute,RUNTIME_API_ROUTE_DEFS,REMOTE_ROUTE_PATTERNS,buildRemoteBrowserRoutePath,matchRemoteBrowserRoute} from ' + JSON.stringify(source('packages/types/src/generated/runtime-api-types.ts')) + ';export {isPipelineDeviceId} from ' + JSON.stringify(source('packages/types/src/pipeline-native-execution.ts')) + ';export {privateAssetRequest,parseSessionAssetReference} from ' + JSON.stringify(source('packages/types/src/session-asset-reference.ts')) + ';export {isLocalDevHostname,isVanityWorkspaceHostname,isBrowserHostedAppHostname,getLocalDesktopRuntimeOrigin,getLocalPublicApiOrigin} from ' + JSON.stringify(source('packages/types/src/local-dev-origins.ts')) + ';export {AUTHENTICATION_SECURITY_ICON_SVG,AUTHENTICATION_DIALOG_CSS} from ' + JSON.stringify(source('packages/types/src/authentication-dialog.ts')) + ';export {ACCOUNT_PASSKEY_WEB_ORIGINS} from ' + JSON.stringify(source('packages/types/src/account-passkeys.ts')) + ';'
          : 'export {verifyRemoteBootstrapIdentity,pinKey,readVerifiedDeviceFingerprint} from ' + JSON.stringify(source('packages/public-api-client/src/browser-device-identity.ts')) + ';export {createPublicApiClient} from ' + JSON.stringify(source('packages/public-api-client/src/index.ts')) + ';export {GENERATED_PUBLIC_API_ROUTE_SPECS} from ' + JSON.stringify(source('packages/public-api-client/src/generated-routes.ts')) + ';',
        loader: 'ts', resolveDir: root,
      }));
      builder.onResolve({ filter: /^@aglit-ai\/(?:crypto|public-api-client)\// }, args => {
        const match = /^@aglit-ai\/(crypto|public-api-client)\/(.+)$/.exec(args.path);
        return { path: source('packages/' + match[1] + '/src/' + match[2] + '.ts') };
      });
    },
  }],
}).then(result => {
  const output = path.join(root, 'packages/pipeline-app/dist');
  fs.mkdirSync(output, { recursive: true });
  fs.writeFileSync(path.join(output, 'remote-browser-source.js'),
    'export const pipelineRemoteBrowserSource = ' + JSON.stringify(result.outputFiles[0].text) + ';\n');
  fs.writeFileSync(path.join(output, 'remote-browser-source.d.ts'),
    'export declare const pipelineRemoteBrowserSource: string;\n');
}).catch(error => { console.error(error); process.exitCode = 1; });
