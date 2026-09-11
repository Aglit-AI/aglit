const { parentPort, workerData } = require('worker_threads');
const { startManagedDeviceHealthSampler } = require('./deploy.js');

(async () => {
  const sampler = await startManagedDeviceHealthSampler({ ...workerData, runInWorker: false });
  parentPort.postMessage(sampler ? { outputPath: sampler.outputPath } : { skipped: true });
  if (!sampler) return;
  parentPort.once('message', async options => {
    try {
      parentPort.postMessage({ result: await sampler.stop(options) });
    } catch (error) {
      parentPort.postMessage({ error: error.message });
    } finally {
      parentPort.close();
    }
  });
})().catch(error => {
  parentPort.postMessage({ error: error.message });
  parentPort.close();
});
