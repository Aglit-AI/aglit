import { AgentSyncService, type DefaultAssetType } from './default/agent-sync-service';

export class DefaultConfigurationService {
  static getDefaults(type: 'agents' | 'browsers' | 'containers' | 'tools'): any[] {
    return AgentSyncService.getManagedDefaults(type as DefaultAssetType);
  }

  static getDefaultById(
    type: 'agents' | 'browsers' | 'containers' | 'tools',
    id: string
  ): any | null {
    return AgentSyncService.getManagedDefaultById(type as DefaultAssetType, id);
  }

  static initializeDefaults() {
    const defaultAgents = this.getDefaults('agents');
    console.log('Default agents:', defaultAgents);

    const defaultBrowsers = this.getDefaults('browsers');
    console.log('Default browsers:', defaultBrowsers);

    const defaultContainers = this.getDefaults('containers');
    console.log('Default containers:', defaultContainers);
  }
}
