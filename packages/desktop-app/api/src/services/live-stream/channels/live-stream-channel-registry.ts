import { inject, injectable } from 'tsyringe';

import type { LiveStreamEvent } from '@aglit-ai/types/dist/live-stream-types';

import type { LiveStreamChannel, LiveStreamChannelContext } from './live-stream-channel';
import { BrowserLiveStreamChannel } from './browser-live-stream-channel';
import { DesktopLiveStreamChannel } from './desktop-live-stream-channel';
import { AppLiveStreamChannel } from './app-live-stream-channel';
import { AnnotationLiveStreamChannel } from './annotation-live-stream-channel';
import { TerminalLiveStreamChannel } from './terminal-live-stream-channel';
import { AssetLiveStreamChannel } from './asset-live-stream-channel';

@injectable()
export class LiveStreamChannelRegistry {
  private readonly channels: LiveStreamChannel[];

  constructor(
    @inject(BrowserLiveStreamChannel)
    private readonly browserChannel: BrowserLiveStreamChannel,
    @inject(DesktopLiveStreamChannel)
    private readonly desktopChannel: DesktopLiveStreamChannel,
    @inject(AppLiveStreamChannel)
    private readonly appChannel: AppLiveStreamChannel,
    @inject(AnnotationLiveStreamChannel)
    private readonly annotationChannel: AnnotationLiveStreamChannel,
    @inject(TerminalLiveStreamChannel)
    private readonly terminalChannel: TerminalLiveStreamChannel,
    @inject(AssetLiveStreamChannel)
    private readonly assetChannel: AssetLiveStreamChannel
  ) {
    this.channels = [
      this.browserChannel,
      this.desktopChannel,
      this.appChannel,
      this.annotationChannel,
      this.terminalChannel,
      this.assetChannel,
    ];
  }

  register(channel: LiveStreamChannel): void {
    if (!this.channels.includes(channel)) {
      this.channels.push(channel);
    }
  }

  async dispatch(
    eventType: string,
    payload: Record<string, unknown> | null | undefined,
    raw: Record<string, unknown> | null | undefined,
    context: LiveStreamChannelContext
  ): Promise<LiveStreamEvent[]> {
    const results: LiveStreamEvent[] = [];

    for (const channel of this.channels) {
      if (!channel.eventTypes.has(eventType)) {
        continue;
      }

      try {
        const output = await channel.handle(eventType, payload, raw, context);
        if (!output) {
          continue;
        }

        if (Array.isArray(output)) {
          results.push(...output);
        } else {
          results.push(output);
        }
      } catch (error) {
        console.warn(
          `⚠️ [LiveStreamChannelRegistry] Channel "${channel.name}" failed while handling "${eventType}":`,
          error
        );
      }
    }

    return results;
  }
}
