import type { RemoteAccessResult } from '../../../../../hooks/useDomainSetup';
import { AgentConfig } from '../../../../../shared/types/agent-types';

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
  tunnelUrl?: string | null;
  copyToClipboard: (text: string) => void;
  truncateUrl: (url: string, maxLength: number) => string;
}
