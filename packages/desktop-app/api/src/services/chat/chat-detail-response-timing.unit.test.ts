/// <reference types="jest" />
/** @jest-environment node */

import { EventEmitter } from 'events';
import type { Response } from 'express';
import { sendTimedChatDetailResponse } from './chat-detail-response-timing';

describe('sendTimedChatDetailResponse', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('preserves the response and reports a slow finished body once', () => {
    const events = new EventEmitter();
    let now = 1000;
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    const log = jest.spyOn(console, 'log').mockImplementation(() => undefined);
    let writableFinished = false;
    const response = Object.assign(events, {
      statusCode: 200,
      getHeader: () => '213000',
      json: jest.fn(() => response),
    }) as unknown as Response;
    Object.defineProperty(response, 'writableFinished', { get: () => writableFinished });

    expect(sendTimedChatDetailResponse(response, 'abcdefgh-session', 900, { id: 'chat' })).toBe(
      response
    );
    expect(response.json).toHaveBeenCalledWith({ success: true, conversation: { id: 'chat' } });
    now = 1600;
    writableFinished = true;
    events.emit('finish');
    events.emit('close');
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0][0]).toContain('trace=abcdefgh-900 event=finish');
    expect(log.mock.calls[0][0]).toContain('finishMs=600');
  });

  it('reports a closed response without claiming completion', () => {
    jest.spyOn(Date, 'now').mockReturnValue(1000);
    const log = jest.spyOn(console, 'log').mockImplementation(() => undefined);
    const events = new EventEmitter();
    const response = Object.assign(events, {
      statusCode: 200,
      writableFinished: false,
      getHeader: () => undefined,
      json: jest.fn(() => response),
    }) as unknown as Response;

    sendTimedChatDetailResponse(response, 'abcdefgh-session', 900, null);
    events.emit('close');
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0][0]).toContain('event=close');
  });
});
