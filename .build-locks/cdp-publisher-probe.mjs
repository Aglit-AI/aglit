import WebSocket from 'ws';

const targets = await fetch('http://127.0.0.1:56974/json/list').then(response => response.json());
const target = targets.find(candidate => candidate.title === 'Aglit Desktop Publisher');
if (!target) throw new Error('publisher target unavailable');

const socket = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  socket.once('open', resolve);
  socket.once('error', reject);
});

const expression = String.raw`(async () => {
  if (window.__manualPublisher) {
    window.__manualPublisher.capture?.getTracks().forEach(track => track.stop());
    window.__manualPublisher.peer?.close();
    window.__manualPublisher = null;
  }
  const scope = {
    deviceId: '6274c588cc041450',
    workspaceId: '5c380cb04542b8c3a1d56ae108cd7c7d',
    sessionId: 'aaec2ba5-8a47-4339-8b93-c078082ceba7',
    agentId: 'aglit-agle-agent',
    streamId: 'display-1',
    streamType: 'desktop'
  };
  const identity = await window.persistentDesktopPublisher.getManagedDeviceIdentity();
  const basePath = '/remote-access/api/devices/' + encodeURIComponent(scope.deviceId)
    + '/workspaces/' + encodeURIComponent(scope.workspaceId)
    + '/chats/' + encodeURIComponent(scope.sessionId)
    + '/remote-desktop/realtime';
  const create = await window.persistentDesktopPublisher.invokeManagedDevice({
    body: { agentId: scope.agentId, participantRole: 'publisher', streamId: scope.streamId },
    deviceId: identity.deviceId,
    keyFingerprint: identity.keyFingerprint,
    method: 'POST',
    path: basePath + '/sessions'
  });
  await window.persistentDesktopPublisher.prepareCapture(scope);
  const capture = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
  const peer = new RTCPeerConnection({
    bundlePolicy: 'max-bundle',
    iceServers: [{ urls: 'stun:stun.cloudflare.com:3478' }]
  });
  const track = capture.getVideoTracks()[0];
  const transceiver = peer.addTransceiver(track, { direction: 'sendonly', streams: [capture] });
  const offer = await peer.createOffer();
  await peer.setLocalDescription(offer);
  await new Promise(resolve => setTimeout(resolve, 8200));
  const response = await window.persistentDesktopPublisher.invokeManagedDevice({
    body: {
      agentId: scope.agentId,
      sessionDescription: {
        type: peer.localDescription.type,
        sdp: peer.localDescription.sdp
      },
      tracks: [{ location: 'local', mid: transceiver.mid || '0', trackName: 'aglit-remote-desktop-video-v1' }]
    },
    deviceId: identity.deviceId,
    keyFingerprint: identity.keyFingerprint,
    method: 'POST',
    path: basePath + '/sessions/' + encodeURIComponent(create.sessionId) + '/tracks'
  });
  if (response.sessionDescription) {
    await peer.setRemoteDescription(response.sessionDescription);
  }
  window.__manualPublisher = { capture, peer, response, sessionId: create.sessionId };
  return {
    createKeys: Object.keys(create),
    gatheringState: peer.iceGatheringState,
    response,
    responseKeys: Object.keys(response),
    connectionState: peer.connectionState,
    sessionId: create.sessionId,
    transceiverMid: transceiver.mid
  };
})()`;

socket.send(JSON.stringify({
  id: 1,
  method: 'Runtime.evaluate',
  params: { expression, awaitPromise: true, returnByValue: true }
}));

const result = await new Promise((resolve, reject) => {
  socket.on('message', raw => {
    const message = JSON.parse(String(raw));
    if (message.id !== 1) return;
    if (message.exceptionDetails) reject(new Error(JSON.stringify(message.exceptionDetails)));
    else resolve(message.result?.result?.value);
  });
  socket.once('error', reject);
});
console.log(JSON.stringify(result, null, 2));
socket.close();
