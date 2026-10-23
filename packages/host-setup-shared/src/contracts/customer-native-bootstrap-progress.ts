export function customerNativeBootstrapPhaseLabel(phase: string): string {
  switch (phase) {
    case 'vendor-policy': return 'Setting up app security…';
    case 'chrome': return 'Setting up your browser…';
    case 'codex': return 'Setting up your AI…';
    case 'computer-tools': return 'Setting up computer tools…';
    case 'microphone': return 'Setting up audio…';
    default: return 'Setting up your mini computer…';
  }
}
