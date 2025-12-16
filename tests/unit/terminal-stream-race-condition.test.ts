/**
 * Tests for terminal stream race conditions.
 *
 * These tests verify that terminal backlog (replay) and live output
 * are properly merged without losing content.
 *
 * The bug was:
 * 1. Connection starts with isFirstMessageRef = true
 * 2. Replay event arrives with terminal backlog
 * 3. contentRef.current is set to backlog
 * 4. BUT isFirstMessageRef is NOT set to false
 * 5. First live output arrives
 * 6. Since isFirstMessageRef is true, it REPLACES content instead of appending
 * 7. All backlog content is lost!
 *
 * The fix: Set isFirstMessageRef.current = false after receiving replay,
 * so subsequent live output appends instead of replacing.
 */

describe('Terminal Stream Race Condition Prevention', () => {
  /**
   * Simulates the terminal stream state management from useTerminalStream.ts
   * This extracts the core state logic for testing without React dependencies.
   */
  class MockTerminalStreamState {
    content: string = '';
    contentRef: string = '';
    isFirstMessage: boolean = true;
    lastChunk: string | null = null;
    status: 'connecting' | 'live' | 'replay' | 'ended' | 'error' = 'connecting';

    /**
     * Process a replay event (terminal backlog)
     */
    processReplayEvent(replayContent: string): void {
      this.content = replayContent;
      this.contentRef = replayContent;
      this.lastChunk = null;
      // THE FIX: Mark as no longer first message so subsequent output appends
      this.isFirstMessage = false;
    }

    /**
     * Process an output event (live terminal data)
     */
    processOutputEvent(chunk: string): void {
      if (chunk.length === 0) {
        return;
      }

      if (this.isFirstMessage) {
        // First message replaces content
        this.contentRef = chunk;
        this.content = chunk;
        this.isFirstMessage = false;
      } else {
        // Subsequent messages append
        this.contentRef += chunk;
        this.content = this.contentRef;
      }
      this.lastChunk = chunk;
      this.status = 'live';
    }

    /**
     * Simulate connection reset (e.g., reconnect)
     */
    resetConnection(): void {
      this.isFirstMessage = true;
      this.status = 'connecting';
      // Note: We don't clear content on reconnect - we want to preserve
      // what we have and let replay/output update it
    }
  }

  describe('Replay Followed by Live Output', () => {
    it('should preserve backlog when live output arrives after replay', () => {
      const state = new MockTerminalStreamState();
      const backlog = 'Previous terminal content\n$ ls\nfile1.txt file2.txt\n';
      const liveOutput = '$ pwd\n';

      // Replay arrives with backlog
      state.processReplayEvent(backlog);

      // Verify backlog is set
      expect(state.content).toBe(backlog);
      expect(state.isFirstMessage).toBe(false); // THE FIX

      // Live output arrives
      state.processOutputEvent(liveOutput);

      // Backlog should be preserved with live output appended
      expect(state.content).toBe(backlog + liveOutput);
      expect(state.contentRef).toBe(backlog + liveOutput);
    });

    it('should handle multiple live outputs after replay', () => {
      const state = new MockTerminalStreamState();
      const backlog = '$ cd /home\n';
      const output1 = '$ ls\n';
      const output2 = 'docs/  projects/  downloads/\n';
      const output3 = '$ ';

      // Replay arrives
      state.processReplayEvent(backlog);

      // Multiple live outputs
      state.processOutputEvent(output1);
      state.processOutputEvent(output2);
      state.processOutputEvent(output3);

      expect(state.content).toBe(backlog + output1 + output2 + output3);
    });

    it('should handle empty replay followed by live output', () => {
      const state = new MockTerminalStreamState();
      const liveOutput = '$ echo "hello"\nhello\n';

      // Empty replay (new terminal with no history)
      state.processReplayEvent('');

      expect(state.content).toBe('');
      expect(state.isFirstMessage).toBe(false); // Still set to false!

      // Live output arrives
      state.processOutputEvent(liveOutput);

      expect(state.content).toBe(liveOutput);
    });
  });

  describe('Fresh Terminal (No Replay)', () => {
    it('should handle first output correctly when no replay', () => {
      const state = new MockTerminalStreamState();
      const firstOutput = '$ whoami\n';
      const secondOutput = 'user\n';

      // No replay, just live output
      state.processOutputEvent(firstOutput);

      expect(state.content).toBe(firstOutput);
      expect(state.isFirstMessage).toBe(false);

      // Second output should append
      state.processOutputEvent(secondOutput);

      expect(state.content).toBe(firstOutput + secondOutput);
    });
  });

  describe('Reconnection Scenarios', () => {
    it('should handle replay after reconnection', () => {
      const state = new MockTerminalStreamState();
      const initialBacklog = '$ ls\n';
      const reconnectBacklog = '$ ls\nfile.txt\n$ pwd\n/home/user\n';

      // Initial connection with replay
      state.processReplayEvent(initialBacklog);
      expect(state.content).toBe(initialBacklog);

      // Connection lost, reconnecting
      state.resetConnection();
      expect(state.isFirstMessage).toBe(true);

      // Reconnect receives full backlog
      state.processReplayEvent(reconnectBacklog);
      expect(state.content).toBe(reconnectBacklog);
      expect(state.isFirstMessage).toBe(false);

      // Live output after reconnect
      state.processOutputEvent('$ ');
      expect(state.content).toBe(reconnectBacklog + '$ ');
    });
  });

  describe('Edge Cases', () => {
    it('should handle empty chunks gracefully', () => {
      const state = new MockTerminalStreamState();
      const backlog = 'content\n';

      state.processReplayEvent(backlog);
      state.processOutputEvent(''); // Empty chunk
      state.processOutputEvent(''); // Another empty chunk

      expect(state.content).toBe(backlog);
      expect(state.lastChunk).toBeNull(); // Empty chunks don't update lastChunk
    });

    it('should handle rapid fire events', () => {
      const state = new MockTerminalStreamState();
      const chunks = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j'];

      state.processReplayEvent('initial:');

      for (const chunk of chunks) {
        state.processOutputEvent(chunk);
      }

      expect(state.content).toBe('initial:' + chunks.join(''));
    });

    it('should handle large backlog', () => {
      const state = new MockTerminalStreamState();
      // Simulate 200KB backlog (max terminal backlog size)
      const largeBacklog = 'x'.repeat(200000);

      state.processReplayEvent(largeBacklog);
      expect(state.content.length).toBe(200000);
      expect(state.isFirstMessage).toBe(false);

      // Live output should still append
      state.processOutputEvent('y');
      expect(state.content.length).toBe(200001);
      expect(state.content.endsWith('y')).toBe(true);
    });
  });

  describe('Bug Reproduction: Without Fix', () => {
    /**
     * This test demonstrates what would happen WITHOUT the fix.
     * The MockTerminalStreamStateBuggy class simulates the old behavior.
     */
    class MockTerminalStreamStateBuggy {
      content: string = '';
      contentRef: string = '';
      isFirstMessage: boolean = true;

      processReplayEvent(replayContent: string): void {
        this.content = replayContent;
        this.contentRef = replayContent;
        // BUG: isFirstMessage is NOT set to false
        // This causes the next output to REPLACE instead of append
      }

      processOutputEvent(chunk: string): void {
        if (chunk.length === 0) return;

        if (this.isFirstMessage) {
          // BUG: This replaces the replay content!
          this.contentRef = chunk;
          this.content = chunk;
          this.isFirstMessage = false;
        } else {
          this.contentRef += chunk;
          this.content = this.contentRef;
        }
      }
    }

    it('should demonstrate the bug without the fix', () => {
      const buggyState = new MockTerminalStreamStateBuggy();
      const backlog = 'Important terminal history\n$ npm install\ninstalled packages...\n';
      const liveOutput = '$ ';

      // Replay arrives
      buggyState.processReplayEvent(backlog);
      expect(buggyState.content).toBe(backlog);
      // BUG: isFirstMessage is still true!
      expect(buggyState.isFirstMessage).toBe(true);

      // Live output arrives - BUG: this REPLACES the backlog!
      buggyState.processOutputEvent(liveOutput);

      // With the bug, all backlog is lost
      expect(buggyState.content).toBe(liveOutput); // Only the live output!
      expect(buggyState.content).not.toContain('Important terminal history');
    });

    it('should NOT lose backlog with the fix', () => {
      const fixedState = new MockTerminalStreamState();
      const backlog = 'Important terminal history\n$ npm install\ninstalled packages...\n';
      const liveOutput = '$ ';

      fixedState.processReplayEvent(backlog);
      expect(fixedState.isFirstMessage).toBe(false); // FIX: isFirstMessage is false

      fixedState.processOutputEvent(liveOutput);

      // With the fix, backlog is preserved
      expect(fixedState.content).toBe(backlog + liveOutput);
      expect(fixedState.content).toContain('Important terminal history');
    });
  });

  describe('Real-World Scenarios', () => {
    it('should handle npm install output correctly', () => {
      const state = new MockTerminalStreamState();

      // User reconnects to terminal that was running npm install
      const backlog = `$ npm install
npm WARN deprecated lodash@4.17.20: Use lodash@4.17.21
added 150 packages in 5s
$ `;

      state.processReplayEvent(backlog);

      // User types a new command
      state.processOutputEvent('n');
      state.processOutputEvent('p');
      state.processOutputEvent('m');
      state.processOutputEvent(' ');
      state.processOutputEvent('r');
      state.processOutputEvent('u');
      state.processOutputEvent('n');

      expect(state.content).toBe(backlog + 'npm run');
    });

    it('should handle build output reconnection', () => {
      const state = new MockTerminalStreamState();

      // Build was running, user reconnects
      const backlog = `$ pnpm run build
Building packages...
[1/5] Building @aglit-ai/types
[2/5] Building @aglit-ai/crypto
`;

      state.processReplayEvent(backlog);

      // Build continues
      state.processOutputEvent('[3/5] Building @aglit-ai/desktop-app\n');
      state.processOutputEvent('[4/5] Building @aglit-ai/web-app\n');
      state.processOutputEvent('[5/5] Building @aglit-ai/mobile-app\n');
      state.processOutputEvent('Build complete!\n');

      expect(state.content).toContain('Building @aglit-ai/types');
      expect(state.content).toContain('Building @aglit-ai/mobile-app');
      expect(state.content).toContain('Build complete!');
    });
  });
});
