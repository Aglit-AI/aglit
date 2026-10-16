'use strict';

// Only closed backend classifications may enter a Pipeline outcome. Never echo
// arbitrary command output, request bodies, paths, environment, or credentials.
function classifyPipelineCommandFailure(diagnostic) {
  if (typeof diagnostic !== 'string') return null;
  const bounded = diagnostic.slice(-8000);
  const listener=bounded.match(/\bAGLIT_PIPELINE_LISTENER_FAILURE=(listener_owner_busy|listener_source_unavailable|listener_profile_changed|listener_handoff_uncertain)\b/)?.[1];
  if(listener)return{code:listener,message:{listener_owner_busy:'Original command listener owns native work; preserved without handoff.',listener_source_unavailable:'Reviewed listener source or existing dependencies unavailable; original custody preserved.',listener_profile_changed:'Original listener profile or device binding changed; handoff blocked.',listener_handoff_uncertain:'Original listener handoff outcome unconfirmed; inspect its persisted plan without replay.'}[listener]};
  if (/\breason=runtime-generation-capacity\b|\bruntime_generation_capacity\b/.test(bounded)) {
    return {
      code: 'runtime_generation_capacity',
      message: 'Live runtime capacity blocked promotion; existing generations were preserved.',
    };
  }
  return null;
}

module.exports = { classifyPipelineCommandFailure };
