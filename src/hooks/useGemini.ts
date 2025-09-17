import { useState } from 'react';

import { getApiUrl } from '../config/api';

interface GeminiStartResult {
  success: boolean;
  message?: string;
  error?: string;
  command?: string;
  agentId?: string;
  platform?: string;
  setupRequired?: boolean;
  fallbackInstructions?: {
    message: string;
    installCommands?: string[];
    command: string;
    steps: string[];
  };
}

interface GeminiInstructionsResult {
  success: boolean;
  agentId?: string;
  instructions?: {
    title: string;
    description: string;
    setupRequired?: boolean;
    installCommands?: string[];
    prerequisites: string[];
    command: string;
    steps: string[];
    platform: string;
    troubleshooting: string[];
  };
  error?: string;
}

export function useGemini() {
  const [configStatus, setConfigStatus] = useState<'idle' | 'configuring' | 'success' | 'error'>(
    'idle'
  );
  const [instructions, setInstructions] = useState('');

  const startGeminiCLI = async (agentId: string): Promise<GeminiStartResult> => {
    setConfigStatus('configuring');

    try {
      const response = await fetch(getApiUrl(`/gemini/start-gemini/${agentId}`), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
      });

      const result: GeminiStartResult = await response.json();

      if (result.success) {
        setConfigStatus('success');
        setInstructions(result.command || 'Gemini CLI launched successfully');
        setTimeout(() => setConfigStatus('idle'), 8000);
      } else if (result.fallbackInstructions) {
        // Treat "failed terminal launch with fallback instructions" as success
        // This will show the instructions UI instead of just an error
        setConfigStatus('success');

        // Format instructions including installation commands if needed
        let formattedInstructions = result.fallbackInstructions.message + '\n\n';
        if (result.fallbackInstructions.installCommands) {
          formattedInstructions += result.fallbackInstructions.installCommands.join('\n') + '\n\n';
        }
        formattedInstructions += 'Command to run:\n' + result.fallbackInstructions.command + '\n\n';
        formattedInstructions += 'Steps:\n' + result.fallbackInstructions.steps.join('\n');

        setInstructions(formattedInstructions);
        setTimeout(() => setConfigStatus('idle'), 8000);
      } else {
        // Only set error status if no fallback instructions are available
        setConfigStatus('error');
        setInstructions('Failed to get setup instructions');
        setTimeout(() => setConfigStatus('idle'), 8000);
      }

      return result;
    } catch (error) {
      console.error('Failed to start Gemini CLI:', error);
      setConfigStatus('error');

      // Fetch manual instructions as fallback
      try {
        const instructionsResult = await getGeminiInstructions(agentId);
        if (instructionsResult.success && instructionsResult.instructions) {
          let formattedInstructions = instructionsResult.instructions.description + '\n\n';
          if (instructionsResult.instructions.installCommands) {
            formattedInstructions +=
              'Installation Commands:\n' +
              instructionsResult.instructions.installCommands.join('\n') +
              '\n\n';
          }
          formattedInstructions +=
            'Command to run:\n' + instructionsResult.instructions.command + '\n\n';
          formattedInstructions += 'Steps:\n' + instructionsResult.instructions.steps.join('\n');
          setInstructions(formattedInstructions);
        } else {
          setInstructions('Manual setup required');
        }
      } catch (instructionsError) {
        console.error('Failed to fetch fallback instructions:', instructionsError);
        setInstructions('Failed to get setup instructions');
      }

      setTimeout(() => setConfigStatus('idle'), 8000);

      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error occurred',
        agentId,
      };
    }
  };

  const getGeminiInstructions = async (agentId: string): Promise<GeminiInstructionsResult> => {
    try {
      const response = await fetch(getApiUrl(`/gemini/instructions/${agentId}`), {
        method: 'GET',
        headers: {
          'Content-Type': 'application/json',
        },
      });

      const result: GeminiInstructionsResult = await response.json();
      return result;
    } catch (error) {
      console.error('Failed to get Gemini instructions:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error occurred',
        agentId,
      };
    }
  };

  const resetState = () => {
    setConfigStatus('idle');
    setInstructions('');
  };

  return {
    configStatus,
    instructions,
    startGeminiCLI,
    getGeminiInstructions,
    resetState,
  };
}
