'use strict';

// Only closed backend classifications may enter a Pipeline outcome. Never echo
// arbitrary command output, request bodies, paths, environment, or credentials.
function classifyPipelineCommandFailure(diagnostic) {
  if (typeof diagnostic !== 'string') return null;
  const bounded = diagnostic.slice(-8000);
  const installer=bounded.match(/\bAGLIT_WINDOWS_HOST_INSTALL_FAILURE=(input|capacity|detach|prepare|backup|installer-custody|launch|wait|installer-exit|verify);win32=([0-9]{1,5});hresult=([0-9]{1,5});installerExit=(none|-?[0-9]{1,10})\b/);
  if(installer&&Number(installer[2])<=65535&&Number(installer[3])<=65535&&(installer[4]==='none'||Number(installer[4])>=-2147483648&&Number(installer[4])<=2147483647))return{code:'windows_host_install_failure',message:`Windows host installer stopped at ${installer[1]} (Win32 ${installer[2]}, HRESULT ${installer[3]}, installer exit ${installer[4]}); inspect the original attempt before retry.`};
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
