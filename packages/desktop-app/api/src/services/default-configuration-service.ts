import { MANAGED_AGENT_PROFILES } from '@aglit-ai/types';
import { MANAGED_BROWSER_PROFILES } from '@aglit-ai/types';
import { MANAGED_CONTAINER_PROFILES } from '@aglit-ai/types';

// Add other default imports here

export class DefaultConfigurationService {
  static getDefaults(type: 'agents' | 'browsers' | 'containers' | 'tools'): any[] {
    switch (type) {
      case 'agents':
        return MANAGED_AGENT_PROFILES;
      case 'browsers':
        return MANAGED_BROWSER_PROFILES;
      case 'containers':
        return MANAGED_CONTAINER_PROFILES;
      // Add other default types here
      default:
        return [];
    }
  }

  static getDefaultById(
    type: 'agents' | 'browsers' | 'containers' | 'tools',
    id: string
  ): any | null {
    const defaults = this.getDefaults(type);
    return defaults.find((item: any) => item.id === id) ?? null;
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
