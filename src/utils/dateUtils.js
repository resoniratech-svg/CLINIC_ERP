/**
 * Safely converts an ISO date string / Date object into 'YYYY-MM-DD' formatted string
 * based on the user's local timezone (e.g. IST).
 */
export const toLocalDateString = (val) => {
  if (!val) return '';
  const d = new Date(val);
  if (isNaN(d.getTime())) return '';
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
};

/**
 * Returns today's date formatted as 'YYYY-MM-DD' in local timezone.
 */
export const getTodayDateString = () => {
  return toLocalDateString(new Date());
};

/**
 * Returns readable formatted date e.g. "02 Sep 2026"
 */
export const formatDisplayDate = (val) => {
  if (!val) return '—';
  const d = new Date(val);
  if (isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
};

/**
 * Parses a 24-hour time string ('HH:MM:SS' or 'HH:MM') into 12-hour parts.
 */
export const parse24hTo12hParts = (timeStr = '10:00:00') => {
  const parts = String(timeStr || '10:00:00').trim().split(':');
  const rawHour = parseInt(parts[0], 10);
  const rawMin = parseInt(parts[1], 10);
  const h24 = Number.isFinite(rawHour) && rawHour >= 0 && rawHour <= 23 ? rawHour : 10;
  const min = Number.isFinite(rawMin) && rawMin >= 0 && rawMin <= 59 ? rawMin : 0;
  const period = h24 >= 12 ? 'PM' : 'AM';
  const h12Num = h24 % 12 === 0 ? 12 : h24 % 12;
  return {
    hour12: String(h12Num).padStart(2, '0'),
    minute: String(min).padStart(2, '0'),
    period,
  };
};

/**
 * Converts 12-hour parts into a 24-hour PostgreSQL TIME string ('HH:MM:00').
 */
/**
 * Returns 'YYYY-MM-DD' date string equal to today (or baseDate) + N days in local timezone.
 */
export const addDaysToLocalDate = (days, baseDate = new Date()) => {
  const num = parseInt(days, 10);
  if (!Number.isFinite(num) || num <= 0) return '';
  const d = new Date(baseDate.getTime());
  d.setDate(d.getDate() + num);
  return toLocalDateString(d);
};

export const to24hTimeString = (hour12, minute, period) => {
  const h12 = Math.min(12, Math.max(1, parseInt(hour12, 10) || 12));
  const min = Math.min(59, Math.max(0, parseInt(minute, 10) || 0));
  const isPm = String(period).toUpperCase() === 'PM';
  let h24 = h12 % 12;
  if (isPm) h24 += 12;
  return `${String(h24).padStart(2, '0')}:${String(min).padStart(2, '0')}:00`;
};
