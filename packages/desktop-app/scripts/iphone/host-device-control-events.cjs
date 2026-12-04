// Shared desktop-event to native-action mapping. Also serialized into the localhost viewer.
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.dispatchDeviceControlEvent = dispatchDeviceControlEvent;
async function dispatchDeviceControlEvent(event, platform, dispatch, frame) {
    switch (event.type) {
        case 'focus':
        case 'move':
        case 'mouseDrag': return;
        case 'click': {
            if (event.clickType === 'right')
                throw Error('This device does not support right-click');
            const result = await dispatch('tap', { x: event.x, y: event.y });
            if (event.clickType === 'double')
                await dispatch('tap', { x: event.x, y: event.y });
            return result;
        }
        case 'drag': return dispatch('swipe', { startX: event.fromX, startY: event.fromY, endX: event.toX, endY: event.toY });
        case 'scroll': {
            if (typeof event.x !== 'number' || typeof event.y !== 'number')
                throw Error('Device scrolling requires a position in the captured frame');
            const clamp = (n, max) => max ? Math.max(0, Math.min(max - 1, n)) : n;
            return dispatch('swipe', { startX: event.x, startY: event.y,
                endX: clamp(event.x - (event.deltaX ?? 0), frame?.width), endY: clamp(event.y - (event.deltaY ?? 0), frame?.height) });
        }
        case 'type': return dispatch('type', { text: event.text });
        case 'gesture':
            if (event.gestureType !== 'show_desktop')
                throw Error('Unsupported device gesture');
            return dispatch('press', { button: 'home' });
        case 'key': {
            if (event.keyEvent === 'up')
                return;
            if (Object.values(event.modifiers ?? {}).some(Boolean))
                throw Error('This device does not support that modifier chord');
            const key = event.key.toLowerCase().replace(/_/g, '-'), compact = key.replace(/-/g, '');
            if (compact === 'wake') return dispatch('wake', {});
            if (key === 'home' || key === 'escape')
                return dispatch('press', { button: key === 'escape' && platform === 'android' ? 'back' : 'home' });
            if (compact === 'lock' || compact === 'power')
                return dispatch('press', { button: platform === 'android' ? 'power' : 'lock' });
            if (compact === 'volumeup' || compact === 'volumedown')
                return dispatch('press', { button: compact === 'volumeup' ? 'volume-up' : 'volume-down' });
            if (key === 'enter' || key === 'return')
                return dispatch('type', { text: '\n' });
            if (key === 'backspace') {
                const repeat = Number.isInteger(event.repeat) ? Math.min(32, Math.max(1, event.repeat)) : 1;
                return platform === 'android'
                    ? dispatch('press', { button: '67', repeat })
                    : dispatch('type', { text: '\uE003'.repeat(repeat) });
            }
            if (key === 'tab' || event.key.length === 1)
                return dispatch('type', { text: key === 'tab' ? '\t' : event.key });
            throw Error('Unsupported device key');
        }
        default: throw Error('Unsupported device input event');
    }
}
