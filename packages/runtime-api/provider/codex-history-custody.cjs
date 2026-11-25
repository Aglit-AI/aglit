"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.registerColdCodexHistoryCloser = registerColdCodexHistoryCloser;
exports.withColdCodexHistoryHome = withColdCodexHistoryHome;
exports.reserveCodexHistoryHomeForLaunch = reserveCodexHistoryHomeForLaunch;
exports.holdClosingCodexHistoryHome = holdClosingCodexHistoryHome;
exports.releaseCodexHistoryHomeLaunch = releaseCodexHistoryHomeLaunch;
const lanes = new Map();
/** True while a reader or a launch holds the home. */
exports.isCodexHistoryHomeBusy = (home) => lanes.has(home);
/** Resolves once no reader or launch holds the home. It does not join the lane. */
exports.whenCodexHistoryHomeIdle = async (home) => {
    for (let lane = lanes.get(home); lane; lane = lanes.get(home)) {
        await lane.launching;
        await lane.cold;
        await new Promise(resolve => setImmediate(resolve));
    }
};
const coldClosers = new Map();
const memoryClosers = new Map();
exports.registerCodexMemoryMaintenanceCloser = (home, close) => {
    memoryClosers.set(home, close);
    return () => { if (memoryClosers.get(home) === close) memoryClosers.delete(home); };
};
function registerColdCodexHistoryCloser(home, close) {
    coldClosers.set(home, close);
    return () => { if (coldClosers.get(home) === close)
        coldClosers.delete(home); };
}
const laneFor = (home) => {
    let lane = lanes.get(home);
    if (!lane) {
        lane = { cold: Promise.resolve(), readers: 0 };
        lanes.set(home, lane);
    }
    return lane;
};
/** Cold readers serialize on the original home and wait for an admitted launch. */
async function withColdCodexHistoryHome(home, operation) {
    const lane = laneFor(home);
    lane.readers++;
    const launched = lane.launching ?? Promise.resolve();
    const previous = lane.cold;
    let release;
    const held = new Promise(resolve => { release = resolve; });
    const tail = previous.then(() => held);
    lane.cold = tail;
    try {
        await previous;
        await launched;
        return await operation();
    }
    finally {
        release();
        lane.readers--;
        if (!lane.readers && !lane.launching && lanes.get(home) === lane)
            lanes.delete(home);
    }
}
/** Reserve synchronously before awaiting readers, so later readers cannot race spawn. */
async function reserveCodexHistoryHomeForLaunch(home) {
    // Cancel maintenance BEFORE waiting on the cold lane it owns.
    await memoryClosers.get(home)?.();
    const lane = laneFor(home);
    if (lane.launching) {
        await lane.launching;
        return reserveCodexHistoryHomeForLaunch(home);
    }
    const readers = lane.cold;
    const launching = new Promise(resolve => { lane.ready = resolve; });
    lane.launching = launching;
    await readers;
    try {
        await coldClosers.get(home)?.();
    }
    catch (error) {
        releaseCodexHistoryHomeLaunch(home);
        throw error;
    }
    return () => {
        if (lane.launching !== launching)
            return;
        lane.ready?.();
        delete lane.launching;
        delete lane.ready;
        if (!lane.readers && lanes.get(home) === lane)
            lanes.delete(home);
    };
}
function holdClosingCodexHistoryHome(home) {
    if (!home)
        return;
    const lane = laneFor(home);
    if (!lane.launching)
        lane.launching = new Promise(resolve => { lane.ready = resolve; });
}
/** The original native owner calls this after registering readiness or closing. */
function releaseCodexHistoryHomeLaunch(home) {
    if (!home)
        return;
    const lane = lanes.get(home);
    lane?.ready?.();
    if (lane) {
        delete lane.launching;
        delete lane.ready;
        if (!lane.readers)
            lanes.delete(home);
    }
}
