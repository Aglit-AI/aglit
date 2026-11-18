import type { ComponentProps } from 'react';
import type { AssignedDevicePicker } from '@aglit-ai/runtime-ui/homepage-demo';

type Devices = ComponentProps<typeof AssignedDevicePicker>['devices'];

export const tourEmployees = [
  { id: 'demo-maya', name: 'Maya', devices: [
    { deviceId: 'maya-mac', displayName: 'MacBook Pro', kind: 'laptop', availability: 'online', capabilities: ['screen_view'] },
    { deviceId: 'maya-iphone', displayName: 'iPhone 17', kind: 'phone', availability: 'online', capabilities: ['screen_view'] },
  ] },
  { id: 'demo-jules', name: 'Jules', devices: [
    { deviceId: 'jules-studio', displayName: 'Mac Studio', kind: 'laptop', availability: 'online', capabilities: ['screen_view'] },
    { deviceId: 'jules-windows', displayName: 'Windows PC', kind: 'laptop', availability: 'online', capabilities: ['screen_view'] },
    { deviceId: 'jules-pixel', displayName: 'Pixel 9', kind: 'phone', availability: 'online', capabilities: ['screen_view'] },
  ] },
] satisfies { id: string; name: string; devices: Devices }[];

export const tourTask = {
  title: 'Review checkout on desktop and mobile',
  description: 'Check the checkout flow on two devices and attach proof for the release review.',
  steps: ['Run desktop checkout', 'Verify mobile checkout', 'Attach checkout proof'],
};

export const tourNotifications = [
  { id: 'proof', title: '✅ Maya finished todo (QA-42)', description: 'Verify the release preview: Screenshot attached.', time: 'now' },
  { id: 'approval', title: '⚠️ Maya needs approval (QA-42)', description: 'Open the release preview.\nnorthline.example/checkout', time: '2m ago' },
] as const;
