var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));
var import_strict = __toESM(require("node:assert/strict"));
var import_wrtc = __toESM(require("@roamhq/wrtc"));
var import_codex_peer = require("./codex-peer.ts");
const waitFor = async (test) => {
  const until = Date.now() + 8e3;
  while (!test()) {
    if (Date.now() > until) throw Error("WebRTC did not settle");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
};
async function run() {
  const caller = new import_wrtc.default.RTCPeerConnection({ iceServers: [] });
  const microphone = new import_wrtc.default.nonstandard.RTCAudioSource();
  const track = microphone.createTrack();
  caller.addTrack(track);
  const channel = caller.createDataChannel("oai-events");
  let incomingPcm = 0, outgoingPcm = 0, received = "", returned = "";
  let sink, clock;
  caller.ontrack = (event) => {
    sink = new import_wrtc.default.nonstandard.RTCAudioSink(event.track);
    sink.ondata = (event2) => {
      if (event2.samples.some((value) => Math.abs(value) > 100)) outgoingPcm++;
    };
  };
  channel.onmessage = (event) => {
    returned = String(event.data);
  };
  let answer;
  try {
    await caller.setLocalDescription(await caller.createOffer());
    await waitFor(() => caller.iceGatheringState === "complete");
    answer = await (0, import_codex_peer.answerCodexOffer)(caller.localDescription.sdp, {
      onPcm(pcm2) {
        if ([...pcm2].some((value) => value !== 0)) incomingPcm++;
      },
      onMessage(message) {
        received = message;
      },
      onClose() {
      }
    });
    import_strict.default.match(answer.sdp, /^v=0/);
    await caller.setRemoteDescription({ type: "answer", sdp: answer.sdp });
    await waitFor(() => channel.readyState === "open");
    channel.send("employee reply");
    answer.sendEvent({ type: "session.updated" });
    const pcm = Buffer.alloc(24e3 * 2 / 10);
    for (let index = 0; index < pcm.length / 2; index++) pcm.writeInt16LE(Math.round(Math.sin(index / 12) * 8e3), index * 2);
    clock = setInterval(() => {
      const samples = new Int16Array(480);
      for (let index = 0; index < samples.length; index++) samples[index] = Math.round(Math.sin(index / 12) * 8e3);
      microphone.onData({ samples, sampleRate: 48e3, channelCount: 1, numberOfFrames: 480, bitsPerSample: 16 });
      answer.sendAudio(pcm, 24e3);
    }, 100);
    await waitFor(() => incomingPcm > 0 && outgoingPcm > 0 && received === "employee reply" && returned.includes("session.updated"));
    import_strict.default.ok(incomingPcm > 0);
    import_strict.default.ok(outgoingPcm > 0);
  } finally {
    clearInterval(clock);
    sink?.stop();
    channel.close();
    track.stop();
    answer?.close();
    caller.close();
  }
}
run().then(() => {
  console.log("Bidirectional WebRTC audio and data verified");
  process.exit(0);
}, (error) => {
  console.error(error.message);
  process.exit(1);
});
