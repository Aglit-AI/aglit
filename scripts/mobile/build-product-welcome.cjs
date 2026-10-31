#!/usr/bin/env node
'use strict';
// Export the actual shared website presentation as a network-free mobile document.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const root = path.resolve(__dirname, '../..');
const mobile = path.join(root, 'packages/mobile-app');
const shared = 'packages/host-setup-shared/src/ui/';
const output = path.join(mobile, 'components/generated/product-welcome-document.ts');
const receipt = path.join(mobile, 'components/generated/product-welcome-document.json');
const inputs = ['packages/types/src/product-copy.json', 'packages/host-setup-shared/src/billing/release-policy.json', shared+'ProductIntroduction.tsx', shared+'product-intro-assets.ts', shared+'product-intro-copy.json', shared+'product-introduction.css', 'scripts/mobile/build-product-welcome.cjs'];
const digest = value => crypto.createHash('sha256').update(value).digest('hex');
const hashes = Object.fromEntries(inputs.map(file => [file, digest(fs.readFileSync(path.join(root, file)))]));
const args = process.argv.slice(2);
if (args[0] === '--check' && args.length === 1) {
  const saved = JSON.parse(fs.readFileSync(receipt, 'utf8'));
  if (saved.version !== 1 || JSON.stringify(saved.inputs) !== JSON.stringify(hashes)
      || saved.documentModuleSha256 !== digest(fs.readFileSync(output))) {
    throw Error('Shared product welcome changed. Regenerate its offline mobile document before building.');
  }
  console.log('Offline welcome source and document hashes verified.');
  process.exit(0);
}
if (args[0] !== '--write' || (args.length !== 1 && !(args.length === 3 && args[1] === '--node-modules'))) throw Error('Use --check or --write [--node-modules <directory>].');
const modules = args.length === 3 ? path.resolve(args[2]) : path.join(mobile, 'node_modules');
const resolve = name => require.resolve(name, { paths: [path.dirname(modules), mobile] });
const esbuild = require(resolve('esbuild'));
const React = require(resolve('react'));
const renderer = require(resolve('react-dom/server'));
for (const [name, expected] of Object.entries({ esbuild:'0.25.12', react:'19.1.0', 'react-dom':'19.1.0' })) {
  if (require(resolve(name+'/package.json')).version !== expected) throw Error('Use the existing mobile dependency version: '+name+'@'+expected);
}
const compiled = esbuild.buildSync({ entryPoints:[path.join(root, shared+'ProductIntroduction.tsx')], bundle:true, write:false,
  platform:'node', format:'cjs', target:'node18', jsx:'automatic', external:['react','react/jsx-runtime'], nodePaths:[modules], metafile:true });
for (const file of Object.keys(compiled.metafile.inputs)) {
  if (!inputs.includes(path.relative(root, path.resolve(file)).split(path.sep).join('/'))) throw Error('Register every welcome input before exporting: '+file);
}
const compiledModule = { exports:{} };
Function('require','module','exports',compiled.outputFiles[0].text)(name=>require(resolve(name)),compiledModule,compiledModule.exports);
const { ProductIntroduction, productIntroductionButton } = compiledModule.exports;
const content = renderer.renderToStaticMarkup(React.createElement(ProductIntroduction, { variant:'app', details:true,
  actions:React.createElement('button', { type:'button', className:productIntroductionButton, 'data-aglit-action':'view-plans' }, 'View plans') }));
const css = fs.readFileSync(path.join(root, shared+'product-introduction.css'), 'utf8');
const script = `(function(){
  var documentId='__AGLIT_WELCOME_DOCUMENT__',sequence=0,requested=false;
  function post(type){var value={type:type,document:documentId,sequence:++sequence};if(window.ReactNativeWebView)window.ReactNativeWebView.postMessage(JSON.stringify(value));else if(window.parent!==window)window.parent.postMessage(value,'*');}
  Object.defineProperty(window,'__aglitWelcomeResume',{value:function(){requested=false;}});
  document.addEventListener('click',function(event){
    if(!event.isTrusted)return;
    var target=event.target instanceof Element?event.target:null;
    if(target&&target.closest('[data-aglit-action="view-plans"]')){event.preventDefault();if(!requested){requested=true;post('aglit:view-plans');}}
    var link=target&&target.closest('a');
    if(link&&link.getAttribute('href')==='mailto:support@aglit.ai'){event.preventDefault();post('aglit:enterprise-contact');}
  });
  post('aglit:welcome-ready');
})();`;
const html = '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'+
  '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'nonce-__AGLIT_WELCOME_NONCE__\'; style-src \'unsafe-inline\'; img-src data:; font-src data:; connect-src \'none\'; frame-src \'none\'; worker-src \'none\'; form-action \'none\'; base-uri \'none\'">'+
  '<style>html,body{margin:0;min-height:100%;background:#fff}'+css+'</style></head><body>'+content+
  '<script nonce="__AGLIT_WELCOME_NONCE__">'+script+'</script></body></html>';
const source = '// Generated from the shared web presentation by scripts/mobile/build-product-welcome.cjs. Do not edit.\nexport const PRODUCT_WELCOME_DOCUMENT = '+JSON.stringify(html)+';\n';
fs.mkdirSync(path.dirname(output), { recursive:true });
fs.writeFileSync(output,source);
fs.writeFileSync(receipt,JSON.stringify({version:1,inputs:hashes,documentModuleSha256:digest(source),htmlSha256:digest(html),htmlBytes:Buffer.byteLength(html),dependencies:{esbuild:'0.25.12',react:'19.1.0','react-dom':'19.1.0'}},null,2)+'\n');
console.log(JSON.stringify({output,bytes:Buffer.byteLength(source),sha256:digest(source)}));
