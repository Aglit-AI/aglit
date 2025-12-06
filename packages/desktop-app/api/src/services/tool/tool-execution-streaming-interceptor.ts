import { CallToolResult } from '@aglit-ai/types';
import { container, singleton } from 'tsyringe';

import { DesktopService } from '../core/desktop-automation-service';
import { LiveStreamStreamIdService } from '../live-stream/stream-id-service';
import { LiveStreamControllerService } from '../live-stream/live-stream-controller-service';
import { WindowManagementService } from '../core/window';
import { ToolExecutionContext } from './tool-provider-types';
import { AgentManagementService } from '../agent/agent-management-service';
import { DesktopAppProfileService } from '../profile/desktop-app-profile-service';

/**
 * Metadata extracted from tool execution result that indicates a window/app
 * should have live streaming started.
 */
interface StreamingTarget {
  type: 'browser' | 'app' | 'desktop';
  browserId?: string;
  appId?: string;
  bundleId?: string;
  windowId?: string;
  displayId?: string | number;
}

/**
 * Global interceptor that automatically starts window/app streaming
 * based on tool execution results.
 *
 * This centralizes all streaming logic so individual tool providers
 * don't need to manually manage their own capture loops.
 */
@singleton()
export class ToolExecutionStreamingInterceptor {
  private activeStreamKeys = new Set<string>();
  private agentDesktopAccessCache = new Map<string, boolean>();

  private get desktopService(): DesktopService {
    return container.resolve(DesktopService);
  }

  private get windowManager(): WindowManagementService {
    return container.resolve(WindowManagementService);
  }

  private get liveStreamController(): LiveStreamControllerService {
    return container.resolve(LiveStreamControllerService);
  }

  private get agentManagementService(): AgentManagementService {
    return container.resolve(AgentManagementService);
  }

  private get desktopAppProfileService(): DesktopAppProfileService {
    return container.resolve(DesktopAppProfileService);
  }

  /**
   * Called BEFORE tool execution to pre-initialize streams.
   * This ensures the stream exists before the tool runs, so annotations
   * can be attached during execution.
   */
  async onBeforeToolExecution(
    toolId: string,
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<void> {
    if (!context?.sessionId || !context?.agentId) {
      return;
    }

    // Extract streaming target from tool args and context (not result, since we haven't executed yet)
    const target = this.extractStreamingTargetFromArgs(toolId, args, context);
    if (!target) {
      return;
    }

    // Check desktop access before starting desktop stream
    if (target.type === 'desktop') {
      const hasAccess = await this.checkDesktopAccess(context.agentId);
      if (!hasAccess) {
        console.log(
          `[ToolExecutionStreamingInterceptor] Skipping desktop stream - agent ${context.agentId} has no desktop access`
        );
        return;
      }
    }

    // Start streaming before tool execution
    try {
      await this.ensureStreamingStarted(target, context);
    } catch (error) {
      console.warn(
        `[ToolExecutionStreamingInterceptor] Failed to pre-start streaming for ${target.type}:`,
        error
      );
    }
  }

  /**
   * Called after every tool execution to:
   * 1. Start streaming if a window/app is identified in the result (fallback if not pre-started)
   * 2. Augment the result with the latest frame from the live stream
   *
   * Returns the augmented result with the latest frame added to _meta.
   */
  async onToolExecutionComplete(
    toolId: string,
    result: CallToolResult,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    if (!context?.sessionId || !context?.agentId) {
      return result;
    }

    const target = this.extractStreamingTarget(toolId, result, context);
    if (!target) {
      return result;
    }

    // Check desktop access before starting desktop stream
    if (target.type === 'desktop') {
      const hasAccess = await this.checkDesktopAccess(context.agentId);
      if (!hasAccess) {
        console.log(
          `[ToolExecutionStreamingInterceptor] Skipping desktop stream - agent ${context.agentId} has no desktop access`
        );
        return result;
      }
    }

    // Start streaming if not already (fallback for streams not pre-started)
    try {
      await this.ensureStreamingStarted(target, context);
    } catch (error) {
      console.warn(
        `[ToolExecutionStreamingInterceptor] Failed to start streaming for ${target.type}:`,
        error
      );
    }

    // Augment result with latest frame
    return this.augmentResultWithLatestFrame(result, target, context);
  }

  /**
   * Check if an agent has desktop access based on its profile settings.
   * Results are cached per agent to avoid repeated lookups.
   */
  private async checkDesktopAccess(agentId: string): Promise<boolean> {
    // Check cache first
    const cached = this.agentDesktopAccessCache.get(agentId);
    if (cached !== undefined) {
      return cached;
    }

    try {
      const agentConfig = await this.agentManagementService.getAgent(agentId);
      const desktopAppProfileId = agentConfig?.securityConfig?.desktopAppProfileId;
      const allowedAppIds =
        await this.desktopAppProfileService.getAllowedAppIds(desktopAppProfileId);

      // Agent has desktop access if allowedAppIds includes '*' or 'desktop'
      const hasDesktopAccess =
        allowedAppIds.includes('*') || allowedAppIds.some(id => id.toLowerCase() === 'desktop');

      // Cache the result
      this.agentDesktopAccessCache.set(agentId, hasDesktopAccess);
      return hasDesktopAccess;
    } catch (error) {
      // If we can't check access, proceed with starting stream (fail open)
      console.warn(
        `[ToolExecutionStreamingInterceptor] Failed to check desktop access for ${agentId}, proceeding:`,
        error
      );
      return true;
    }
  }

  /**
   * Extract streaming target from tool args and context (before execution).
   */
  private extractStreamingTargetFromArgs(
    toolId: string,
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): StreamingTarget | null {
    // Check for browser target from args or context
    const browserId = (args?.browserId as string) ?? context?.browserId;

    if (browserId) {
      return {
        type: 'browser',
        browserId,
        windowId: args?.windowId as string,
      };
    }

    // Check for app target from args or context
    const appId = (args?.appId as string) ?? (args?.bundleId as string);

    if (appId) {
      return {
        type: 'app',
        appId,
        bundleId: appId,
        windowId: args?.windowId as string,
      };
    }

    // Check for desktop/display target
    const displayId = args?.displayId as string | number;
    if (displayId !== undefined) {
      return {
        type: 'desktop',
        displayId,
      };
    }

    return null;
  }

  /**
   * Augment the tool result with the latest frame from the live stream.
   */
  private augmentResultWithLatestFrame(
    result: CallToolResult,
    target: StreamingTarget,
    context: ToolExecutionContext
  ): CallToolResult {
    const { sessionId, agentId } = context;
    if (!sessionId || !agentId) {
      return result;
    }

    try {
      // Derive the stream ID based on target type
      let streamId: string;
      if (target.type === 'browser' && target.browserId) {
        streamId = LiveStreamStreamIdService.deriveBrowserStreamId(sessionId, {
          browserId: target.browserId,
        });
      } else if (target.type === 'app' && target.appId) {
        streamId = LiveStreamStreamIdService.deriveDesktopStreamId(sessionId, {
          bundleId: target.bundleId,
          windowId: target.windowId,
        });
      } else {
        return result;
      }

      // Get stream state and find latest frame
      const streamState = this.liveStreamController.getStreamState(agentId, sessionId);
      const stream = streamState?.[streamId];

      if (!stream || !Array.isArray(stream.frames) || stream.frames.length === 0) {
        return result;
      }

      // Get the latest frame (last in array)
      const latestFrame = stream.frames[stream.frames.length - 1];
      if (!latestFrame || latestFrame.type !== 'visual' || !latestFrame.path) {
        return result;
      }

      // Augment the result with the latest frame in _meta
      const existingMeta = (result as any)._meta ?? {};
      return {
        ...result,
        _meta: {
          ...existingMeta,
          latestFrame: {
            path: latestFrame.path,
            timestamp: latestFrame.timestamp,
            streamId,
          },
        },
      };
    } catch (error) {
      // Don't fail the tool execution if frame augmentation fails
      console.warn(
        '[ToolExecutionStreamingInterceptor] Failed to augment result with latest frame:',
        error
      );
      return result;
    }
  }

  /**
   * Extract streaming target information from tool result metadata.
   */
  private extractStreamingTarget(
    toolId: string,
    result: CallToolResult,
    context?: ToolExecutionContext
  ): StreamingTarget | null {
    const meta = (result as any)?._meta as Record<string, unknown> | undefined;
    const metadata = (result as any)?.metadata as Record<string, unknown> | undefined;

    // Check for browser target
    const browserId =
      (meta?.browserId as string) ?? (metadata?.browserId as string) ?? context?.browserId;

    if (browserId) {
      return {
        type: 'browser',
        browserId,
        windowId: (meta?.windowId as string) ?? (metadata?.windowId as string),
      };
    }

    // Check for app target
    const appId =
      (meta?.appId as string) ??
      (metadata?.appId as string) ??
      (meta?.bundleId as string) ??
      (metadata?.bundleId as string);

    if (appId) {
      return {
        type: 'app',
        appId,
        bundleId: appId,
        windowId: (meta?.windowId as string) ?? (metadata?.windowId as string),
      };
    }

    // Check for desktop/display target
    const displayId =
      (meta?.displayId as string | number) ?? (metadata?.displayId as string | number);
    if (displayId !== undefined) {
      return {
        type: 'desktop',
        displayId,
      };
    }

    return null;
  }

  /**
   * Ensure streaming is started for the given target.
   */
  private async ensureStreamingStarted(
    target: StreamingTarget,
    context: ToolExecutionContext
  ): Promise<void> {
    const { sessionId, agentId } = context;
    if (!sessionId || !agentId) {
      return;
    }

    const streamKey = this.deriveStreamKey(target, sessionId);
    if (this.activeStreamKeys.has(streamKey)) {
      // Already streaming this target
      return;
    }

    switch (target.type) {
      case 'browser':
        await this.startBrowserStreaming(target, sessionId, agentId);
        break;
      case 'app':
        await this.startAppStreaming(target, sessionId, agentId);
        break;
      case 'desktop':
        // Desktop streaming is handled by ensureDefaultDesktopStream
        // No action needed here
        break;
    }

    this.activeStreamKeys.add(streamKey);
  }

  private deriveStreamKey(target: StreamingTarget, sessionId: string): string {
    if (target.type === 'browser' && target.browserId) {
      return `${sessionId}:browser:${target.browserId}`;
    }
    if (target.type === 'app' && target.appId) {
      return `${sessionId}:app:${target.appId}`;
    }
    if (target.type === 'desktop') {
      return `${sessionId}:desktop:${target.displayId ?? 1}`;
    }
    return `${sessionId}:unknown`;
  }

  /**
   * Start streaming for a browser window.
   */
  private async startBrowserStreaming(
    target: StreamingTarget,
    sessionId: string,
    agentId: string
  ): Promise<void> {
    if (!target.browserId) {
      return;
    }

    const streamId = LiveStreamStreamIdService.deriveBrowserStreamId(sessionId, {
      browserId: target.browserId,
    });

    // Try to find the browser window info
    const windowInfo = await this.resolveBrowserWindowInfo(target);
    if (!windowInfo) {
      console.log(
        `[ToolExecutionStreamingInterceptor] Could not resolve browser window for ${target.browserId}`
      );
      return;
    }

    // Start the capture via DesktopService - browsers are captured as 'app' type
    await this.desktopService.ensureDesktopStreamStarted({
      agentId,
      sessionId,
      streamId,
      streamType: 'app',
      label: 'Browser',
      captureTarget: {
        type: 'app',
        bundleId: windowInfo.bundleId,
        windowId: windowInfo.windowId,
        appName: windowInfo.appName,
      },
    });

    console.log(`[ToolExecutionStreamingInterceptor] Started browser streaming: ${streamId}`);
  }

  /**
   * Start streaming for an app window.
   */
  private async startAppStreaming(
    target: StreamingTarget,
    sessionId: string,
    agentId: string
  ): Promise<void> {
    if (!target.appId) {
      return;
    }

    // windowId is required for app capture target
    if (!target.windowId) {
      console.log(
        `[ToolExecutionStreamingInterceptor] No windowId for app ${target.appId}, skipping stream`
      );
      return;
    }

    const streamId = LiveStreamStreamIdService.deriveDesktopStreamId(sessionId, {
      bundleId: target.bundleId,
      windowId: target.windowId,
    });

    // Start the capture via DesktopService
    await this.desktopService.ensureDesktopStreamStarted({
      agentId,
      sessionId,
      streamId,
      streamType: 'app',
      label: target.appId,
      captureTarget: {
        type: 'app',
        bundleId: target.bundleId ?? target.appId,
        windowId: target.windowId,
      },
    });

    console.log(`[ToolExecutionStreamingInterceptor] Started app streaming: ${streamId}`);
  }

  /**
   * Try to resolve browser window info for streaming.
   * Uses resolveWindow which handles AppleScript ID to CGWindowNumber translation.
   */
  private async resolveBrowserWindowInfo(
    target: StreamingTarget
  ): Promise<{ bundleId: string; windowId: string | number; appName?: string } | null> {
    if (!target.browserId && !target.bundleId) {
      return null;
    }

    try {
      // Use resolveWindow which falls back to bundleId enumeration if direct lookup fails
      const bundleId = target.bundleId ?? 'com.google.Chrome';
      const window = await this.windowManager.resolveWindow(target.browserId, bundleId);
      if (window) {
        return {
          bundleId: window.bundleId,
          windowId: window.id,
          appName: window.appName,
        };
      }
      console.warn(
        `[ToolExecutionStreamingInterceptor] Could not resolve window for browserId=${target.browserId}, bundleId=${bundleId}`
      );
    } catch (error) {
      console.warn('[ToolExecutionStreamingInterceptor] Failed to resolve browser window:', error);
    }

    return null;
  }

  /**
   * Stop streaming for a session (called when session ends).
   */
  async stopStreamingForSession(sessionId: string): Promise<void> {
    const keysToRemove: string[] = [];
    for (const key of this.activeStreamKeys) {
      if (key.startsWith(sessionId + ':')) {
        keysToRemove.push(key);
      }
    }
    for (const key of keysToRemove) {
      this.activeStreamKeys.delete(key);
    }
  }
}
