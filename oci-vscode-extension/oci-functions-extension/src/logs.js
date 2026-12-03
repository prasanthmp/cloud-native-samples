const { formatLocalTime } = require('./time');
function logsArgs(compartmentId, functionId, now = new Date(), hours = 24) {
  // These values enter the Logging query language, not just CLI arguments.
  if (!/^ocid1\.(compartment|tenancy)\.[A-Za-z0-9._-]+$/.test(compartmentId || '') ||
      !/^ocid1\.fnfunc\.[A-Za-z0-9._-]+$/.test(functionId || '')) {
    throw new Error('A valid function OCID and compartment OCID are required to view logs.');
  }
  if (!Number.isInteger(hours) || hours < 1 || hours > 24) throw new Error('Log lookback must be between 1 and 24 hours.');
  return ['logging-search', 'search-logs', '--search-query',
    // Compartment-wide searches can miss mixed-case structured fields. Search
    // the original event, constrain its type, then verify the raw function ID.
    `search "${compartmentId}" | where type = 'com.oraclecloud.functions.application.functioninvoke' and logContent = '${functionId}' | sort by datetime desc`,
    '--time-start', new Date(now.getTime() - hours * 60 * 60 * 1000).toISOString(), '--time-end', now.toISOString(),
    '--limit', '100', '--output', 'json'];
}
function formatLogs(stdout, hours = 24, functionId) {
  let result;
  try { result = JSON.parse(stdout); } catch { throw new Error('OCI Logging returned invalid JSON.'); }
  let entries = result?.data?.results;
  if (!Array.isArray(entries)) throw new Error('OCI Logging did not return a log results list.');
  if (functionId) entries = entries.filter(entry => {
    const data = entry.data?.logContent?.data;
    return (data?.functionId ?? data?.functionid) === functionId;
  });
  if (!entries.length) return `No matching log entries found in the last ${hours} hours. If logs are visible in OCI Console, compare the function OCID, region, log compartment, and time range with the details above. Set ociFunctions.logCompartmentId if the logs are in another compartment. Otherwise, check application invocation logging and Logging read permissions, invoke the function, and allow time for ingestion. Run View Function Logs again to refresh.`;
  return `Showing ${entries.length} log entries · Newest first\n` + entries.map(entry => {
    const log = entry.data?.logContent;
    return log ? `[${formatLocalTime(log.time ?? entry.data.datetime)}] ${log.data?.message ?? JSON.stringify(log)}` : JSON.stringify(entry, null, 2);
  }).join('\n');
}
module.exports = { logsArgs, formatLogs };
