#!/usr/bin/env node
'use strict';
const context=require('../src/original-agle-launch-context.cjs');
const args=process.argv.slice(2);
if(args.length>1||args[0]&&!['--inspect','--capture'].includes(args[0]))throw Error('Usage: capture-original-launch-context.cjs [--inspect|--capture]');
Promise.resolve().then(()=>args[0]==='--capture'?context.captureOriginalAgleLaunchContext():context.inspectOriginalAgleLaunchContext().summary).then(value=>process.stdout.write(JSON.stringify(value)+'\n')).catch(()=>{process.stderr.write('Original launch context capture refused; no environment values emitted\n');process.exitCode=1;});
