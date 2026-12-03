async function waitUntilReady({ readFunction, readWorkRequest, lookupFunction, functionId,
  workRequestId, timeoutMs = 300000, intervalMs = 2000, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)), now = Date.now }) {
  const deadline = now() + timeoutMs;
  while (now() < deadline) {
    let workReady = !workRequestId;
    if (workRequestId) {
      const work = await readWorkRequest(workRequestId);
      if (['FAILED', 'CANCELED', 'CANCELLED'].includes(work.status)) throw new Error(`Deployment work request ${work.status}. Check OCI work-request errors and the application's archive-read policy.`);
      workReady = work.status === 'SUCCEEDED';
      if (!functionId) functionId = work.resources?.find(item => /fnfunc|function/i.test(item['entity-type'] || item['resource-type'] || '') && item.identifier)?.identifier;
    }
    if (workReady) {
      if (!functionId && lookupFunction) functionId = await lookupFunction();
      if (functionId) {
        const details = await readFunction(functionId);
        const state = details['lifecycle-state'];
        if (state === 'ACTIVE') return { functionId, details };
        if (['FAILED', 'DELETING', 'DELETED', 'INACTIVE'].includes(state)) throw new Error(`Function is ${state}; it was not invoked.`);
      }
    }
    await sleep(intervalMs);
  }
  throw new Error('Timed out waiting for the deployment to become ready. No test was invoked. Check OCI work requests before retrying.');
}
module.exports = { waitUntilReady };
