// Runtime validators consume the authoritative OpenAPI request schemas.
const fs = require('node:fs');
const path = require('node:path');
process.chdir(path.resolve(__dirname,'../..')); 
const yaml = require('yaml');
const spec = yaml.parse(fs.readFileSync('packages/types/schema/public-api.openapi.yaml', 'utf8'));
fs.mkdirSync('packages/public-api/src/worker', { recursive: true });
fs.writeFileSync('packages/public-api/src/worker/music-contract.generated.json', JSON.stringify({
  MusicRequest: spec.components.schemas.MusicRequest,
  MusicWorkerRequest: spec.components.schemas.MusicWorkerRequest,
}, null, 2) + '\n');
