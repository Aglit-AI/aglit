#!/usr/bin/env node
'use strict';
// Legacy entry point only; compiler ownership lives in host-app.
const compiler=require('../../host-app/scripts/compile.cjs');
module.exports=compiler;
if(require.main===module)void compiler.build(process.argv[2]).then(value=>console.log(JSON.stringify(value))).catch(()=>{console.error('Thin controller compilation denied');process.exitCode=1;});
