#!/usr/bin/env python3
"""Keep one CoreDevice touch session open for a USB iPhone (iOS 27 or later).

XCTest asks for the iPhone passcode each time its automation session starts.
CoreDevice's own input service, the one Xcode's device screen uses, does not.
This process reads one JSON request per line on stdin and answers on stdout.
Coordinates are fractions (0..1) of the portrait panel.

The phone accepts service connections only from the first discovery handshake on
a developer tunnel, so an unusable tunnel is recreated before any input is sent.
Input is never replayed: `sent` says whether a failed request reached the phone.

iOS discards touches, without an error, unless a screen stream is running. It
ends a stream after 20 seconds without receiver reports, so ScreenStream sends
them and input is refused once the phone's own reports stop arriving.
"""
import asyncio
import contextlib
import json
import socket
import struct
import sys
import threading
import time
import urllib.parse
import urllib.request
import uuid

from pymobiledevice3.cli.developer.core_device import ASCII_TO_HID, KEY_LEFT_SHIFT
from pymobiledevice3.remote.core_device.device_info import DeviceInfoService
from pymobiledevice3.remote.core_device.display_service import DisplayService
from pymobiledevice3.remote.core_device.hid_service import (
    HID_BUTTON_STATE_DOWN,
    HID_BUTTON_STATE_UP,
    IndigoHIDService,
    TOUCHSCREEN_STATE_CONTACT as CONTACT,
    TOUCHSCREEN_STATE_RELEASE as RELEASE,
    UniversalHIDServiceService,
)
from pymobiledevice3.remote.remote_service_discovery import RemoteServiceDiscoveryService

udid, tunnel_port = sys.argv[1], int(sys.argv[2])
CONTROL_KEYS = {'\n': 40, '\x08': 42, '\x7f': 42, '\t': 43}

# Consumer-page usage and how long to hold it.
BUTTONS = {'home': (0x40, 0.08), 'lock': (0x30, 0.5), 'volume-up': (0xE9, 0.05), 'volume-down': (0xEA, 0.05),
           'mute': (0xE2, 0.05), 'siri': (0xCF, 1.0)}


def reply(**value):
    print(json.dumps(value), flush=True)


def tunneld(path, timeout=12):
    with urllib.request.urlopen(f'http://127.0.0.1:{tunnel_port}{path}', timeout=timeout) as response:
        return json.load(response)


def usb_tunnel():
    entries = [entry for entry in tunneld('/').get(udid, [])
               if entry.get('interface') in (f'usbmux-{udid}-USB', f'usbmux-{udid}')]
    return (entries[0]['tunnel-address'], entries[0]['tunnel-port']) if len(entries) == 1 else None


async def renew_tunnel():
    query = urllib.parse.quote(udid)
    await asyncio.to_thread(tunneld, f'/cancel?udid={query}')
    await asyncio.sleep(1)
    await asyncio.to_thread(tunneld, f'/start-tunnel?udid={query}&connection_type=usbmux')


async def discover():
    endpoint = await asyncio.to_thread(usb_tunnel)
    if not endpoint:
        raise RuntimeError('No USB developer tunnel for this iPhone')
    rsd = RemoteServiceDiscoveryService(endpoint)
    # rsd.connect() also needs the lockdown service, which touch does not use.
    await rsd.service.connect()
    await rsd.service.send_device_handshake()
    rsd.peer_info = await rsd.service.receive_response()
    properties = rsd.peer_info['Properties']
    if properties['UniqueDeviceID'] != udid:
        raise RuntimeError('The developer tunnel belongs to another iPhone')
    rsd.udid, rsd.product_type = udid, properties['ProductType']
    rsd.lockdown, rsd.all_values = None, {}
    if int(str(properties['OSVersion']).split('.')[0]) < 27:
        reply(event='unsupported', error='Touch without XCTest needs iOS 27 or later')
        sys.exit(3)
    return rsd


class ScreenStream:
    """Keep the screen stream that lets touches through; its video is discarded."""

    def __init__(self, rsd):
        self.rsd, self.last_heard, self.highest, self.streaming = rsd, 0.0, 0, False

    async def __aenter__(self):
        self.sock = socket.socket(socket.AF_INET6, socket.SOCK_DGRAM)
        self.sock.bind(('::', 0))
        self.sock.setblocking(False)
        self.session_id = uuid.uuid4()
        self.display = DisplayService(self.rsd)
        await self.display.__aenter__()
        self.tasks = []
        try:
            self.phone = self.rsd.service.address[0]
            answer = await asyncio.wait_for(self.display.start_video_stream(
                receiver_ip=self.display.service.local_address[0], receiver_port=self.sock.getsockname()[1],
                sender_ip=self.phone, client_session_id=self.session_id), 10)
            config = answer['connection']['streamConfig']
            # The phone names these from its own side.
            self.ours, self.theirs = int(config['RemoteSSRC']), int(config['LocalSSRC'])
            self.port = int(config['SourcePort'])
            self.tasks = [asyncio.create_task(self.receive()), asyncio.create_task(self.report())]
            async with asyncio.timeout(5):
                while not self.streaming:
                    await asyncio.sleep(0.05)
            await asyncio.sleep(0.3)  # the phone re-matches its touch surfaces to the new stream
        except BaseException:
            await self.__aexit__()
            raise
        return self

    async def receive(self):
        loop = asyncio.get_running_loop()
        while True:
            packet = await loop.sock_recv(self.sock, 65535)
            # A still screen sends no video for seconds; status packets arrive every second.
            self.last_heard = time.monotonic()
            if len(packet) >= 12 and not 64 <= packet[1] & 0x7F <= 95:
                sequence = struct.unpack('!H', packet[2:4])[0]
                step = (sequence - self.highest) & 0xFFFF
                if not self.streaming:
                    self.highest, self.streaming = sequence, True
                elif step < 0x8000:
                    self.highest += step

    async def report(self):
        loop = asyncio.get_running_loop()
        while True:
            receiver_report = struct.pack('!BBHIIIIIII', 0x81, 201, 7, self.ours, self.theirs, 0,
                                          self.highest & 0xFFFFFFFF, 0, 0, 0)
            description = struct.pack('!BBHIBBBB', 0x81, 202, 2, self.ours, 1, 0, 0, 0)
            await loop.sock_sendto(self.sock, receiver_report + description, (self.phone, self.port, 0, 0))
            await asyncio.sleep(1)

    def alive(self):
        return time.monotonic() - self.last_heard < 4 and not any(task.done() for task in self.tasks)

    async def __aexit__(self, *_):
        for task in self.tasks:
            task.cancel()
        # Stop on a new connection. A second request on the one that started the
        # stream crashes the phone's service and leaves its camera and microphone
        # blocked until it restarts.
        with contextlib.suppress(Exception):
            async with DisplayService(self.rsd) as stopper:
                await asyncio.wait_for(stopper.stop_media_stream(self.session_id), 4)
        with contextlib.suppress(BaseException):
            await self.display.__aexit__(None, None, None)
        self.sock.close()


async def display_info(rsd):
    async with DeviceInfoService(rsd) as service:
        return await service.get_display_info()


async def display_size(rsd):
    displays = (await display_info(rsd))['displays']
    primary = next((entry for entry in displays if entry.get('primary')), displays[0])
    width, height = primary.get('nativeSize') or primary['currentMode']['size']
    return {'width': width, 'height': height, 'scale': primary.get('pointScale') or 1}


async def perform(hid, buttons, state, request):
    point = lambda x, y: tuple(max(0, min(65535, round(float(v) * 65535))) for v in (x, y))
    action = request['action']
    if action == 'button':
        usage, hold = BUTTONS[request['button']]
        state['sent'] = True
        try:
            await buttons.send_button(0x0C, usage, HID_BUTTON_STATE_DOWN)
            await asyncio.sleep(hold)
        finally:
            await buttons.send_button(0x0C, usage, HID_BUTTON_STATE_UP)
        return
    if action == 'type':
        text = request['text']
        if any(char not in CONTROL_KEYS and char not in ASCII_TO_HID for char in text):
            raise ValueError('Text contains characters this keyboard cannot type')
        strokes = [(CONTROL_KEYS[char], False) if char in CONTROL_KEYS else ASCII_TO_HID[char] for char in text]
    else:
        strokes = None
    if strokes is not None:
        if state['keyboard'] is None:
            state['keyboard'] = await hid.create_keyboard_service()
            await asyncio.sleep(0.3)
        for usage, shifted in strokes:
            state['sent'] = True
            try:
                # iOS ignores Shift when it arrives in the same report as the key.
                if shifted:
                    await hid.send_keyboard(state['keyboard'], (KEY_LEFT_SHIFT,))
                    await asyncio.sleep(0.03)
                await hid.send_keyboard(state['keyboard'], (KEY_LEFT_SHIFT, usage) if shifted else (usage,))
                await asyncio.sleep(0.03)
            finally:
                await hid.send_keyboard(state['keyboard'], ())
            await asyncio.sleep(0.015)
        return
    start = point(request['x'], request['y'])
    end = point(request.get('endX', request['x']), request.get('endY', request['y']))
    duration = max(0.05, min(10.0, float(request.get('duration', 0.06))))
    steps = max(1, round(duration / 0.012))
    state['sent'] = True
    try:
        for step in range(steps + 1):
            position = [round(a + (b - a) * step / steps) for a, b in zip(start, end)]
            await hid.send_touchscreen(CONTACT, *position)
            await asyncio.sleep(duration / steps)
    finally:
        await hid.send_touchscreen(RELEASE, *end)


async def serve(rsd, lines):
    size = await display_size(rsd)
    async with ScreenStream(rsd) as stream, UniversalHIDServiceService(rsd) as hid, IndigoHIDService(rsd) as buttons:
        state = {'keyboard': None, 'sent': False}
        reply(event='ready', display=size)
        while (line := await lines.get()) is not None:
            request, state['sent'] = json.loads(line), False
            try:
                if request['action'] == 'backlight':
                    info = await asyncio.wait_for(display_info(rsd), 5)
                    reply(id=request['id'], ok=True, backlightState=info.get('backlightState'))
                    continue
                if request['action'] != 'button' and not stream.alive():
                    raise RuntimeError('The iPhone screen stream stopped; touch would be ignored')
                await asyncio.wait_for(perform(hid, buttons, state, request), 20)
                reply(id=request['id'], ok=True)
            except (KeyError, ValueError) as error:
                reply(id=request.get('id'), ok=False, sent=state['sent'], error=str(error))
            except Exception as error:
                reply(id=request.get('id'), ok=False, sent=state['sent'], error=str(error) or type(error).__name__)
                raise


async def main():
    lines, loop = asyncio.Queue(), asyncio.get_running_loop()

    def read():
        for line in sys.stdin:
            loop.call_soon_threadsafe(lines.put_nowait, line)
        loop.call_soon_threadsafe(lines.put_nowait, None)

    try:
        rsd = await asyncio.wait_for(discover(), 6)
        reader = await asyncio.wait_for(rsd.create_service_connection(
            rsd.get_service_port('com.apple.coredevice.displayservice')), 4)
        await reader.close()
    except (OSError, RuntimeError, asyncio.TimeoutError):
        await renew_tunnel()
        rsd = await asyncio.wait_for(discover(), 6)
    threading.Thread(target=read, daemon=True).start()
    await serve(rsd, lines)


try:
    asyncio.run(main())
except Exception as error:
    reply(event='failed', error=str(error) or type(error).__name__)
    raise SystemExit(1)
