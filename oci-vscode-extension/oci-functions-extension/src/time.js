// Omit locale and timeZone by default to follow the computer's local settings.
function formatLocalTime(value, { locale, timeZone } = {}) {
  if (value === undefined || value === null || value === '') return 'Unknown time';
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return String(value);
  return new Intl.DateTimeFormat(locale, {
    year: 'numeric', month: 'short', day: 'numeric',
    hour: 'numeric', minute: '2-digit', second: '2-digit', timeZoneName: 'short',
    ...(timeZone ? { timeZone } : {})
  }).format(date);
}
module.exports = { formatLocalTime };
