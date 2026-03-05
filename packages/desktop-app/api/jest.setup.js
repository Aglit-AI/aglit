// Import reflect-metadata for tsyringe
require('reflect-metadata');
const streamWeb = require('node:stream/web');

// Set up any global test configuration here
// Note: Don't mock console.log for integration tests - we want to see the output
global.console = {
  ...console,
  error: console.error,
  warn: console.warn,
  info: console.info,
  debug: console.debug,
};

if (!globalThis.ReadableStream && streamWeb.ReadableStream) {
  globalThis.ReadableStream = streamWeb.ReadableStream;
}
if (!globalThis.WritableStream && streamWeb.WritableStream) {
  globalThis.WritableStream = streamWeb.WritableStream;
}
if (!globalThis.TransformStream && streamWeb.TransformStream) {
  globalThis.TransformStream = streamWeb.TransformStream;
}
