'use strict';
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname,'../..');
function syncPipelineConfigSchema() {
  const source = JSON.parse(fs.readFileSync(path.join(root,'packages/types/schema/pipeline-config.schema.json'),'utf8'));
  const definitions = source.$defs;
  for (const key of ['$schema','$id','$defs','title']) delete source[key];
  const convert = value => Array.isArray(value) ? value.map(convert) : value && typeof value === 'object'
    ? Object.fromEntries(Object.entries(value).map(([key,item])=>[key,key==='$ref' && item.startsWith('#/$defs/')
      ? '#/components/schemas/PipelineConfig' + item.split('/').at(-1).replace(/^./,letter=>letter.toUpperCase()) : convert(item)])) : value;
  const schemas = {PipelinePackageConfig:source,...Object.fromEntries(Object.entries(definitions).map(([key,value])=>['PipelineConfig'+key.replace(/^./,letter=>letter.toUpperCase()),value]))};
  const file = path.join(root,'packages/types/schema/public-api.openapi.yaml');
  let text = fs.readFileSync(file,'utf8');
  for (const [name,value] of Object.entries(schemas)) {
    const line = '    '+name+': '+JSON.stringify(convert(value));
    const pattern = new RegExp('^    '+name+': .*$', 'm');
    if (!pattern.test(text)) throw Error('Missing managed pipeline config schema '+name);
    text = text.replace(pattern,()=>line);
  }
  if (text !== fs.readFileSync(file,'utf8')) fs.writeFileSync(file,text);
}
if(require.main===module)syncPipelineConfigSchema();
module.exports={syncPipelineConfigSchema};
