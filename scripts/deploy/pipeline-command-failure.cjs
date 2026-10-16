'use strict';

// Only closed backend classifications may enter a Pipeline outcome. Never echo
// arbitrary command output, request bodies, paths, environment, or credentials.
function classifyPipelineCommandFailure(diagnostic) {
  if (typeof diagnostic !== 'string') return null;
  const bounded = diagnostic.slice(-8000);
  if (/\breason=runtime-generation-capacity\b|\bruntime_generation_capacity\b/.test(bounded)) {
    return {
      code: 'runtime_generation_capacity',
      message: 'Live runtime capacity blocked promotion; existing generations were preserved.',
    };
  }
  return null;
}

module.exports = { classifyPipelineCommandFailure };
