/**
 * Tests for session events notification timing.
 *
 * These tests verify that critical events like `paused_action_created` are
 * notified immediately to listeners, while other events can be throttled.
 *
 * The bug was:
 * 1. All events (including paused_action_created) went through 100ms throttle
 * 2. When Cloudflare proxy introduced latency, the throttle could delay
 *    or batch critical approval events with other events
 * 3. The UI wouldn't show the approval dialog until the throttle timer fired
 * 4. In some cases, rapid events would reset the throttle, further delaying
 *    the critical event notification
 *
 * The fix: paused_action_created and paused_action_resolved events now bypass
 * the throttle and notify listeners immediately.
 */

describe('Session Events Notification Timing', () => {
  /**
   * Simulates the notification logic from sessionEventsManager.ts
   * This extracts the core decision logic for testing without browser dependencies.
   */
  const THROTTLE_MS = 100;
  const CRITICAL_EVENT_TYPES = new Set([
    'paused_action_created',
    'paused_action_resolved',
    'session_stop',
    'stopped',
  ]);

  interface NotificationCall {
    sessionId: string;
    immediate: boolean;
    timestamp: number;
  }

  function shouldNotifyImmediately(eventType: string): boolean {
    return CRITICAL_EVENT_TYPES.has(eventType);
  }

  describe('Event Classification', () => {
    it('should classify paused_action_created as immediate', () => {
      expect(shouldNotifyImmediately('paused_action_created')).toBe(true);
    });

    it('should classify paused_action_resolved as immediate', () => {
      expect(shouldNotifyImmediately('paused_action_resolved')).toBe(true);
    });

    it('should classify session_stop as immediate', () => {
      expect(shouldNotifyImmediately('session_stop')).toBe(true);
    });

    it('should classify stopped as immediate', () => {
      expect(shouldNotifyImmediately('stopped')).toBe(true);
    });

    it('should NOT classify message_added as immediate', () => {
      expect(shouldNotifyImmediately('message_added')).toBe(false);
    });

    it('should NOT classify tool_complete as immediate', () => {
      expect(shouldNotifyImmediately('tool_complete')).toBe(false);
    });

    it('should NOT classify live_stream_frame as immediate', () => {
      expect(shouldNotifyImmediately('live_stream_frame')).toBe(false);
    });

    it('should NOT classify terminal_output as immediate', () => {
      expect(shouldNotifyImmediately('terminal_output')).toBe(false);
    });
  });

  describe('Notification Timing Simulation', () => {
    /**
     * Simulates the notification manager with throttling logic.
     * Mirrors the behavior in sessionEventsManager.ts
     */
    class MockNotificationManager {
      private notifications: NotificationCall[] = [];
      private throttleTimers: Map<string, NodeJS.Timeout> = new Map();
      private currentTime = 0;

      /**
       * Simulate notifying listeners (throttled for non-critical events)
       */
      notifyListeners(sessionId: string, eventType: string): void {
        if (shouldNotifyImmediately(eventType)) {
          // Cancel any pending throttled notification
          const existingTimer = this.throttleTimers.get(sessionId);
          if (existingTimer) {
            clearTimeout(existingTimer);
            this.throttleTimers.delete(sessionId);
          }
          // Notify immediately
          this.notifications.push({
            sessionId,
            immediate: true,
            timestamp: this.currentTime,
          });
        } else {
          // Throttle non-critical events
          const existingTimer = this.throttleTimers.get(sessionId);
          if (existingTimer) {
            clearTimeout(existingTimer);
          }
          const timer = setTimeout(() => {
            this.throttleTimers.delete(sessionId);
            this.notifications.push({
              sessionId,
              immediate: false,
              timestamp: this.currentTime,
            });
          }, THROTTLE_MS);
          this.throttleTimers.set(sessionId, timer);
        }
      }

      advanceTime(ms: number): Promise<void> {
        this.currentTime += ms;
        return new Promise(resolve => setTimeout(resolve, ms));
      }

      getNotifications(): NotificationCall[] {
        return [...this.notifications];
      }

      clearPendingTimers(): void {
        for (const timer of this.throttleTimers.values()) {
          clearTimeout(timer);
        }
        this.throttleTimers.clear();
      }
    }

    it('should notify immediately for paused_action_created', async () => {
      const manager = new MockNotificationManager();
      const sessionId = 'test-session';

      manager.notifyListeners(sessionId, 'paused_action_created');

      const notifications = manager.getNotifications();
      expect(notifications.length).toBe(1);
      expect(notifications[0].immediate).toBe(true);
      expect(notifications[0].sessionId).toBe(sessionId);

      manager.clearPendingTimers();
    });

    it('should notify immediately for paused_action_resolved', async () => {
      const manager = new MockNotificationManager();
      const sessionId = 'test-session';

      manager.notifyListeners(sessionId, 'paused_action_resolved');

      const notifications = manager.getNotifications();
      expect(notifications.length).toBe(1);
      expect(notifications[0].immediate).toBe(true);

      manager.clearPendingTimers();
    });

    it('should throttle message_added events', async () => {
      const manager = new MockNotificationManager();
      const sessionId = 'test-session';

      manager.notifyListeners(sessionId, 'message_added');

      // No immediate notification
      let notifications = manager.getNotifications();
      expect(notifications.length).toBe(0);

      // Wait for throttle
      await manager.advanceTime(THROTTLE_MS + 10);

      notifications = manager.getNotifications();
      expect(notifications.length).toBe(1);
      expect(notifications[0].immediate).toBe(false);

      manager.clearPendingTimers();
    });

    it('should prioritize paused_action_created over pending throttled events', async () => {
      const manager = new MockNotificationManager();
      const sessionId = 'test-session';

      // Fire some regular events that would be throttled
      manager.notifyListeners(sessionId, 'message_added');
      manager.notifyListeners(sessionId, 'live_stream_frame');

      // No immediate notifications yet
      expect(manager.getNotifications().length).toBe(0);

      // Critical event arrives
      manager.notifyListeners(sessionId, 'paused_action_created');

      // Critical event should be immediately notified
      const notifications = manager.getNotifications();
      expect(notifications.length).toBe(1);
      expect(notifications[0].immediate).toBe(true);

      manager.clearPendingTimers();
    });

    it('should handle noisy events interspersed with critical events', async () => {
      const manager = new MockNotificationManager();
      const sessionId = 'test-session';

      // Simulate noisy Cloudflare proxy scenario:
      // Multiple events arriving in rapid succession
      manager.notifyListeners(sessionId, 'live_stream_frame');
      manager.notifyListeners(sessionId, 'terminal_output');
      manager.notifyListeners(sessionId, 'message_added');

      // Critical event arrives amidst the noise
      manager.notifyListeners(sessionId, 'paused_action_created');

      // More noise after critical event
      manager.notifyListeners(sessionId, 'live_stream_frame');
      manager.notifyListeners(sessionId, 'tool_start');

      // Only the critical event should have been immediately notified
      const immediateNotifications = manager.getNotifications().filter(n => n.immediate);
      expect(immediateNotifications.length).toBe(1);

      manager.clearPendingTimers();
    });

    it('should handle multiple critical events correctly', async () => {
      const manager = new MockNotificationManager();
      const sessionId = 'test-session';

      // Multiple approval requests in sequence
      manager.notifyListeners(sessionId, 'paused_action_created');
      manager.notifyListeners(sessionId, 'paused_action_resolved');
      manager.notifyListeners(sessionId, 'paused_action_created');

      const notifications = manager.getNotifications();
      expect(notifications.length).toBe(3);
      expect(notifications.every(n => n.immediate)).toBe(true);

      manager.clearPendingTimers();
    });
  });

  describe('Race Condition Prevention', () => {
    it('should ensure approval dialog appears before throttle window', () => {
      // This test documents the expected behavior:
      // When paused_action_created arrives, the listener should be
      // notified within the same event loop tick, not after 100ms.
      //
      // In the real implementation, this is achieved by calling
      // notifyListenersImmediate() instead of the throttled notifyListeners().
      //
      // The UI will receive the event and can show the approval dialog
      // without waiting for other events to settle.

      const CRITICAL_EVENT = 'paused_action_created';
      const shouldBypassThrottle = shouldNotifyImmediately(CRITICAL_EVENT);
      expect(shouldBypassThrottle).toBe(true);
    });

    it('should prevent approval dialog from being delayed by streaming events', () => {
      // Scenario: Browser stream sending 60fps frames while tool requests approval
      // Without the fix: paused_action_created would be queued with frames
      // With the fix: paused_action_created notifies immediately

      const events = [
        'live_stream_frame', // Throttled
        'live_stream_frame', // Throttled (resets timer)
        'live_stream_frame', // Throttled (resets timer)
        'paused_action_created', // IMMEDIATE
        'live_stream_frame', // Throttled
        'live_stream_frame', // Throttled
      ];

      const immediateEvents = events.filter(e => shouldNotifyImmediately(e));
      const throttledEvents = events.filter(e => !shouldNotifyImmediately(e));

      expect(immediateEvents).toEqual(['paused_action_created']);
      expect(throttledEvents.length).toBe(5);
    });
  });

  describe('Edge Cases', () => {
    it('should handle empty event type gracefully', () => {
      expect(shouldNotifyImmediately('')).toBe(false);
    });

    it('should handle undefined-like event types gracefully', () => {
      expect(shouldNotifyImmediately('undefined')).toBe(false);
      expect(shouldNotifyImmediately('null')).toBe(false);
    });

    it('should be case-sensitive for event types', () => {
      // Event types are expected to be lowercase
      expect(shouldNotifyImmediately('PAUSED_ACTION_CREATED')).toBe(false);
      expect(shouldNotifyImmediately('Paused_Action_Created')).toBe(false);
      expect(shouldNotifyImmediately('paused_action_created')).toBe(true);
    });
  });
});
