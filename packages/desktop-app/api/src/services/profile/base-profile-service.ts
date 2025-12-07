/**
 * Base Profile Service
 *
 * Abstract base class for profile services that tracks active resources (browsers, terminals, apps).
 * Extended by BrowserProfileService, TerminalProfileService, and DesktopAppProfileService.
 *
 * Provides:
 * - Registration/unregistration of resources
 * - Lazy validation to filter stale entries
 * - Querying resources by profile, session, or agent
 */

/**
 * Base resource information tracked for all resource types.
 */
export interface ProfileResource {
  /** The conversation/chat session ID */
  sessionId: string;
  /** The unique resource identifier (windowId, windowId, windowId, etc.) */
  resourceId: string;
  /** The agent that owns this resource */
  agentId: string;
  /** Live stream ID for UI display */
  streamId?: string;
  /** When this resource was registered */
  registeredAt: number;
  /** Additional type-specific metadata */
  metadata?: Record<string, unknown>;
}

/**
 * Callback type for checking if a resource is still active.
 * This allows lazy validation without tight coupling to automation services.
 */
export type ResourceValidator<T extends ProfileResource> = (resource: T) => boolean;

/**
 * Events emitted by the resource tracker.
 */
export interface ResourceTrackerEvent<T extends ProfileResource> {
  type: 'resource_registered' | 'resource_unregistered' | 'resource_updated';
  profileId: string;
  resource?: T;
  resourceId?: string;
}

/**
 * Abstract base class for profile services with resource tracking.
 * Subclasses should define their specific resource type.
 */
export abstract class BaseProfileService<T extends ProfileResource> {
  /**
   * Active resources tracked per profile.
   * Maps profileId → Map<resourceId, Resource>
   */
  protected activeResources: Map<string, Map<string, T>> = new Map();

  /**
   * Optional validator to check if a resource is still active.
   * Set via setResourceValidator() to enable lazy validation.
   */
  protected resourceValidator: ResourceValidator<T> | null = null;

  /**
   * Listeners for resource events.
   */
  protected resourceListeners: ((event: ResourceTrackerEvent<T>) => void)[] = [];

  /**
   * Human-readable name for logging (e.g., "Browser", "Terminal", "App").
   */
  protected abstract readonly resourceTypeName: string;

  /**
   * Set the resource validator callback.
   * This should be called by the corresponding automation service during initialization.
   */
  public setResourceValidator(validator: ResourceValidator<T>): void {
    this.resourceValidator = validator;
  }

  /**
   * Add a listener for resource events.
   */
  public onResourceEvent(listener: (event: ResourceTrackerEvent<T>) => void): void {
    this.resourceListeners.push(listener);
  }

  /**
   * Remove a resource event listener.
   */
  public removeResourceEventListener(listener: (event: ResourceTrackerEvent<T>) => void): void {
    const index = this.resourceListeners.indexOf(listener);
    if (index > -1) {
      this.resourceListeners.splice(index, 1);
    }
  }

  /**
   * Notify all listeners of a resource event.
   */
  protected notifyResourceListeners(event: ResourceTrackerEvent<T>): void {
    for (const listener of this.resourceListeners) {
      try {
        listener(event);
      } catch (error) {
        console.error(`[${this.resourceTypeName}ProfileService] Resource event listener error:`, error);
      }
    }
  }

  /**
   * Register an active resource for a profile.
   * Called by tools when a resource is created.
   */
  public registerResource(profileId: string, resource: Omit<T, 'registeredAt'>): void {
    if (!profileId) {
      console.warn(
        `⚠️ [${this.resourceTypeName}ProfileService] Cannot register resource without profileId`
      );
      return;
    }

    let profileResources = this.activeResources.get(profileId);
    if (!profileResources) {
      profileResources = new Map();
      this.activeResources.set(profileId, profileResources);
    }

    const fullResource = {
      ...resource,
      registeredAt: Date.now(),
    } as T;

    profileResources.set(resource.resourceId, fullResource);

    console.log(
      `🔧 [${this.resourceTypeName}ProfileService] Registered ${this.resourceTypeName.toLowerCase()} ${resource.resourceId} for profile ${profileId} (session: ${resource.sessionId})`
    );

    this.notifyResourceListeners({
      type: 'resource_registered',
      profileId,
      resource: fullResource,
    });
  }

  /**
   * Unregister a resource when it's closed.
   * Called by tools when a resource is closed.
   */
  public unregisterResource(profileId: string, resourceId: string): void {
    const profileResources = this.activeResources.get(profileId);
    if (!profileResources) {
      return;
    }

    const removed = profileResources.delete(resourceId);
    if (removed) {
      console.log(
        `🔧 [${this.resourceTypeName}ProfileService] Unregistered ${this.resourceTypeName.toLowerCase()} ${resourceId} from profile ${profileId}`
      );

      this.notifyResourceListeners({
        type: 'resource_unregistered',
        profileId,
        resourceId,
      });
    }

    // Clean up empty maps
    if (profileResources.size === 0) {
      this.activeResources.delete(profileId);
    }
  }

  /**
   * Get all active resources for a profile.
   * Uses lazy validation to filter out stale entries.
   */
  public getActiveResources(profileId: string): T[] {
    const profileResources = this.activeResources.get(profileId);
    if (!profileResources || profileResources.size === 0) {
      return [];
    }

    // If no validator is set, return all registered resources
    if (!this.resourceValidator) {
      return Array.from(profileResources.values());
    }

    // Lazily validate each resource
    const activeResources: T[] = [];
    const staleIds: string[] = [];

    for (const [resourceId, resource] of profileResources) {
      if (this.resourceValidator(resource)) {
        activeResources.push(resource);
      } else {
        staleIds.push(resourceId);
      }
    }

    // Clean up stale entries
    for (const resourceId of staleIds) {
      profileResources.delete(resourceId);
      console.log(
        `🧹 [${this.resourceTypeName}ProfileService] Cleaned up stale ${this.resourceTypeName.toLowerCase()} ${resourceId} from profile ${profileId}`
      );
    }

    if (profileResources.size === 0) {
      this.activeResources.delete(profileId);
    }

    return activeResources;
  }

  /**
   * Get all active resources across all profiles.
   * Useful for getting a complete picture of all resources.
   */
  public getAllActiveResources(): Map<string, T[]> {
    const result = new Map<string, T[]>();

    for (const profileId of this.activeResources.keys()) {
      const resources = this.getActiveResources(profileId);
      if (resources.length > 0) {
        result.set(profileId, resources);
      }
    }

    return result;
  }

  /**
   * Get active resources for a specific session across all profiles.
   * Useful for the "close resources" button which operates on a chat session.
   */
  public getResourcesForSession(sessionId: string): T[] {
    const results: T[] = [];

    for (const profileId of this.activeResources.keys()) {
      const resources = this.getActiveResources(profileId);
      for (const resource of resources) {
        if (resource.sessionId === sessionId) {
          results.push(resource);
        }
      }
    }

    return results;
  }

  /**
   * Get active resources for a specific agent across all profiles.
   */
  public getResourcesForAgent(agentId: string): T[] {
    const results: T[] = [];

    for (const profileId of this.activeResources.keys()) {
      const resources = this.getActiveResources(profileId);
      for (const resource of resources) {
        if (resource.agentId === agentId) {
          results.push(resource);
        }
      }
    }

    return results;
  }

  /**
   * Update a resource's metadata.
   */
  public updateResource(
    profileId: string,
    resourceId: string,
    updates: Partial<Omit<T, 'resourceId' | 'sessionId' | 'agentId' | 'registeredAt'>>
  ): void {
    const profileResources = this.activeResources.get(profileId);
    if (!profileResources) {
      return;
    }

    const resource = profileResources.get(resourceId);
    if (!resource) {
      return;
    }

    // Apply updates
    Object.assign(resource, updates);

    this.notifyResourceListeners({
      type: 'resource_updated',
      profileId,
      resource,
    });
  }

  /**
   * Get the count of active resources for a profile.
   */
  public getActiveResourceCount(profileId: string): number {
    return this.getActiveResources(profileId).length;
  }

  /**
   * Get the total count of active resources across all profiles.
   */
  public getTotalActiveResourceCount(): number {
    let count = 0;
    for (const profileId of this.activeResources.keys()) {
      count += this.getActiveResources(profileId).length;
    }
    return count;
  }

  /**
   * Clear all resources for a profile.
   * Useful when a profile is deleted or reset.
   */
  public clearProfileResources(profileId: string): void {
    const profileResources = this.activeResources.get(profileId);
    if (!profileResources) {
      return;
    }

    const resourceIds = Array.from(profileResources.keys());
    this.activeResources.delete(profileId);

    for (const resourceId of resourceIds) {
      this.notifyResourceListeners({
        type: 'resource_unregistered',
        profileId,
        resourceId,
      });
    }

    console.log(
      `🧹 [${this.resourceTypeName}ProfileService] Cleared ${resourceIds.length} resources from profile ${profileId}`
    );
  }

  /**
   * Clear all resources across all profiles.
   */
  public clearAllResources(): void {
    const profileIds = Array.from(this.activeResources.keys());
    for (const profileId of profileIds) {
      this.clearProfileResources(profileId);
    }
  }
}
