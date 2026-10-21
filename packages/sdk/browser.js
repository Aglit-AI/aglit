// Separate entry keeps Node-only local credential and IPC modules out of browser bundles.
module.exports = require('./dist/browser.js');
