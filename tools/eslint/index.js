const requireToolPreviewFields = require('./rules/require-tool-preview-fields');
const requireRunToolReason = require('./rules/require-run-tool-reason');

module.exports = {
  rules: {
    'require-tool-preview-fields': requireToolPreviewFields,
    'require-run-tool-reason': requireRunToolReason,
  },
};
