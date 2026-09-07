import { act } from 'react';
import { createRoot } from 'react-dom/client';

import { TimelinePreview } from './TimelinePreview';

it('keeps the request for an empty response, replaces it with proof, and restores it if removed', async () => {
  const host = document.createElement('div');
  const root = createRoot(host);
  const EmptyResponse = () => null;
  try {
    await act(async () =>
      root.render(<TimelinePreview request={<img alt="request" />} response={null} />)
    );
    expect(host.querySelectorAll('img')).toHaveLength(1);
    expect(host.querySelector('img')?.alt).toBe('request');
    await act(async () =>
      root.render(<TimelinePreview request={<img alt="request" />} response={<EmptyResponse />} />)
    );
    expect(host.querySelector('img')?.alt).toBe('request');
    await act(async () =>
      root.render(
        <TimelinePreview request={<img alt="request" />} response={<img alt="response proof" />} />
      )
    );
    expect(host.querySelectorAll('img')).toHaveLength(1);
    expect(host.querySelector('img')?.alt).toBe('response proof');
    await act(async () =>
      root.render(<TimelinePreview request={<img alt="request" />} response={<EmptyResponse />} />)
    );
    expect(host.querySelectorAll('img')).toHaveLength(1);
    expect(host.querySelector('img')?.alt).toBe('request');
  } finally {
    await act(async () => root.unmount());
  }
});
