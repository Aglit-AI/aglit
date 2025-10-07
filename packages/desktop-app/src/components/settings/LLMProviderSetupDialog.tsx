import { ensureCliProviderLogin } from '@/utils/cliAuth';
import { getAssetPath } from '@/utils/assets';

import { useState } from 'react';

import { Dialog } from '../Dialog';
import { GradientButton } from '../GradientButton';

interface LLMProviderSetupDialogProps {
  isOpen: boolean;
  onProviderSelected: (provider: 'anthropic' | 'openai') => Promise<void>;
}

export function LLMProviderSetupDialog({
  isOpen,
  onProviderSelected,
}: LLMProviderSetupDialogProps) {
  const [selectedProvider, setSelectedProvider] = useState<'anthropic' | 'openai' | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const handleSubmit = async () => {
    if (!selectedProvider) return;

    setIsSubmitting(true);
    try {
      await onProviderSelected(selectedProvider);

      try {
        const result = await ensureCliProviderLogin(selectedProvider);
        if (result.openedTerminal) {
          const providerLabel = selectedProvider === 'anthropic' ? 'Claude Code' : 'Codex';
          window.alert(
            `We opened a terminal so you can finish signing in to ${providerLabel}. ` +
              'After you complete the login flow, the aglit CLI will manage tool usage on your behalf.'
          );
        }
      } catch (loginError) {
        console.error('⚠️ Failed to ensure CLI login status:', loginError);
      }
    } catch (error) {
      console.error('Failed to save provider selection:', error);
      setIsSubmitting(false);
    }
  };

  return (
    <Dialog
      isOpen={isOpen}
      onClose={() => {}} // Cannot be closed without selection
      title="Choose Your AI Provider"
      maxWidth="lg"
    >
      <div className="space-y-6">
        {/* Explanation */}
        <div className="text-sm text-blue-100/70 space-y-1">
          <p>
            Select which AI provider you have a subscription with. This will be used for all LLM
            operations in the app.
          </p>
          <p className="text-xs text-blue-100/60">
            Aglit CLI will manage tool use on your behalf after you complete the provider login.
          </p>
        </div>

        {/* Provider Options */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {/* Anthropic Option */}
          <button
            onClick={() => setSelectedProvider('anthropic')}
            className={`p-6 rounded-lg border-2 transition-all ${
              selectedProvider === 'anthropic'
                ? 'border-cyan-400 bg-cyan-400/10'
                : 'border-blue-400/30 bg-slate-900/50 hover:border-blue-400/50'
            }`}
          >
            <div className="flex flex-col items-center space-y-3">
              <div className="w-16 h-16 rounded-lg bg-white/95 flex items-center justify-center p-2">
                <img
                  src={getAssetPath('anthropic.png')}
                  alt="Anthropic Logo"
                  className="w-full h-full object-contain"
                />
              </div>
              <div className="text-center">
                <h3 className="text-lg font-semibold text-blue-100">Anthropic</h3>
                <p className="text-sm text-blue-200/60 mt-1">Claude AI Models</p>
              </div>
              {selectedProvider === 'anthropic' && (
                <div className="text-cyan-400 text-sm font-medium">✓ Selected</div>
              )}
            </div>
          </button>

          {/* OpenAI Option */}
          <button
            onClick={() => setSelectedProvider('openai')}
            className={`p-6 rounded-lg border-2 transition-all ${
              selectedProvider === 'openai'
                ? 'border-cyan-400 bg-cyan-400/10'
                : 'border-blue-400/30 bg-slate-900/50 hover:border-blue-400/50'
            }`}
          >
            <div className="flex flex-col items-center space-y-3">
              <div className="w-16 h-16 rounded-lg bg-white/95 flex items-center justify-center p-2">
                <img
                  src={getAssetPath('chat-gpt.png')}
                  alt="OpenAI Logo"
                  className="w-full h-full object-contain"
                />
              </div>
              <div className="text-center">
                <h3 className="text-lg font-semibold text-blue-100">OpenAI</h3>
                <p className="text-sm text-blue-200/60 mt-1">GPT & Codex Models</p>
              </div>
              {selectedProvider === 'openai' && (
                <div className="text-cyan-400 text-sm font-medium">✓ Selected</div>
              )}
            </div>
          </button>
        </div>

        {/* Note */}
        <div className="bg-blue-900/20 border border-blue-400/20 rounded-lg p-4">
          <p className="text-xs text-blue-200/70">
            <strong>Note:</strong> You can change this setting later in the Settings page. Terminal
            profiles can override this default on a per-profile basis.
          </p>
        </div>

        {/* Submit Button */}
        <div className="flex justify-end pt-4">
          <GradientButton
            onClick={handleSubmit}
            disabled={!selectedProvider || isSubmitting}
            variant="primary-light"
            className="px-6 py-2"
          >
            {isSubmitting ? 'Saving...' : 'Continue'}
          </GradientButton>
        </div>
      </div>
    </Dialog>
  );
}
