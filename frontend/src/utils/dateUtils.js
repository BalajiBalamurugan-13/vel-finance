/**
 * Return current date as YYYY-MM-DD in Asia/Kolkata (IST, UTC+5:30).
 * Ensures accurate midnight rollover between 00:00 and 05:29 IST.
 */
export function getIstTodayStr(date = new Date()) {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Kolkata",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(date);
  } catch {
    const istMs = date.getTime() + 5.5 * 60 * 60 * 1000;
    return new Date(istMs).toISOString().slice(0, 10);
  }
}

/**
 * Shift an ISO YYYY-MM-DD date string by `offsetDays` calendar days.
 */
export function addDaysToIstDate(isoDateStr, offsetDays) {
  const [y, m, d] = (isoDateStr || getIstTodayStr()).split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + offsetDays));
  return dt.toISOString().slice(0, 10);
}
