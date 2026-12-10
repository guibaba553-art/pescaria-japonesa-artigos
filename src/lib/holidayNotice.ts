// Return at midnight on December 28 in Sinop (UTC-4), not the visitor's timezone.
export const HOLIDAY_NOTICE_END = Date.parse('2026-12-28T00:00:00-04:00');

export function isHolidayNoticeActive(now: Date = new Date()): boolean {
  return now.getTime() < HOLIDAY_NOTICE_END;
}