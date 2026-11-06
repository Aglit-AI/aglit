'use strict';
const { TextEncoder, TextDecoder } = require('node:util');
globalThis.TextEncoder = TextEncoder;
globalThis.TextDecoder = TextDecoder;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
