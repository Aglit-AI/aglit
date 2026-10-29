'use strict';
// Schema generators belong to the types package, even when invoked from scripts/.
const path=require('node:path');
const {createRequire}=require('node:module');
const tools=createRequire(path.resolve(__dirname,'../../packages/types/package.json'));
module.exports={load:name=>tools(name),resolve:name=>tools.resolve(name)};
