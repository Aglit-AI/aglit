import { AgentConfig } from '../../../../../shared/types/agent-types';
import type { RemoteAccessResult } from '../../../../../hooks/useDomainSetup';

export type ImplementationType = 'website' | 'sdk';

export interface RemoteTabProps {
  agent: AgentConfig;
  displayUrl: string | null;
  isTemporary: boolean;
  activeImplementation: ImplementationType;
  subscription: {
    tier: string;
  };
  remoteAccessResult?: RemoteAccessResult | null;
  remoteAccessDomain?: string | null;
  trycloudflareUrl?: string | null;
  copyToClipboard: (text: string) => void;
  truncateUrl: (url: string, maxLength: number) => string;
}