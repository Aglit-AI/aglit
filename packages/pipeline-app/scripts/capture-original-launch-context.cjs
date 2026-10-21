#!/usr/bin/env node
'use strict';
const context=require('../src/original-agle-launch-context.cjs');
const args=process.argv.slice(2);
let operation;
if(args.length===4&&['--bind-context','--migrate-context'].includes(args[0])&&args[2]==='--review-names')operation=()=>context[args[0]==='--migrate-context'?'migrateOriginalAgleLaunchContextPolicy':'bindOriginalAgleLaunchContextPolicy']({sha256:args[1],namesSha256:args[3]});
else if(args.length<=1&&(!args[0]||['--inspect','--capture'].includes(args[0])))operation=()=>args[0]==='--capture'?context.captureOriginalAgleLaunchContext():context.inspectOriginalAgleLaunchContext().summary;
else throw Error('Usage: capture-original-launch-context.cjs [--inspect|--capture|--bind-context|--migrate-context <sha256> --review-names <sha256>]');
Promise.resolve().then(operation).then(value=>process.stdout.write(JSON.stringify(value)+'\n')).catch(()=>{process.stderr.write('Original launch context capture refused; no environment values emitted\n');process.exitCode=1;});
