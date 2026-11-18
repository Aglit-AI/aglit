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
  { id: 'proof', title: 'Checkout proof is ready', description: 'Maya attached a preview and checklist.', time: 'Now' },
  { id: 'approval', title: 'Approval requested', description: 'Maya wants to open the release preview.', time: '2 min ago' },
] as const;
