const seoulDateFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Seoul',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

const SEOUL_OFFSET_MS = 9 * 60 * 60 * 1000; // 한국은 서머타임 없음
const WEEKDAY_KO = ['일', '월', '화', '수', '목', '금', '토'] as const;

/** 예약 전송 허용 범위 (지정 시각부터 N분 안에만 전송) */
export const SEND_WINDOW_MINUTES = 5;

/** Asia/Seoul 기준 자정부터 지난 분 (0~1439) */
export function seoulMinutesOfDay(date: Date = new Date()): number {
  const seoul = new Date(date.getTime() + SEOUL_OFFSET_MS);
  return seoul.getUTCHours() * 60 + seoul.getUTCMinutes();
}

/** Asia/Seoul 기준 날짜 문자열 (YYYY-MM-DD) */
export function seoulDateString(date: Date = new Date()): string {
  return seoulDateFormatter.format(date);
}

/** "HH:MM" → 분 */
export function timeToMinutes(time: string): number {
  const [h, m] = time.split(':').map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
}

/**
 * 지정 시각 이후 SEND_WINDOW_MINUTES 안이면 "그 시각이 속한 날짜(YYYY-MM-DD)", 아니면 null
 * 자정을 넘는 경우(23:58 지정, 00:01 확인)도 원래 날짜로 계산
 */
export function dueDate(time: string, now: Date): string | null {
  const elapsed = (seoulMinutesOfDay(now) - timeToMinutes(time) + 1440) % 1440;
  if (elapsed >= SEND_WINDOW_MINUTES) return null;
  return seoulDateString(new Date(now.getTime() - elapsed * 60_000));
}

function parseDate(date: string): [number, number, number] {
  const [y, m, d] = date.split('-').map(Number);
  return [y ?? 1970, m ?? 1, d ?? 1];
}

/** YYYY-MM-DD의 요일 (0=일 ~ 6=토) */
export function weekdayOf(date: string): number {
  const [y, m, d] = parseDate(date);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

/** YYYY-MM-DD + n일 */
export function addDays(date: string, days: number): string {
  const [y, m, d] = parseDate(date);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

export function weekdayKo(day: number): string {
  return WEEKDAY_KO[day] ?? '?';
}

/** YYYY-MM-DD → "11.21 (토)" */
export function formatKoreanShortDate(date: string): string {
  const [, m, d] = parseDate(date);
  return `${m}.${String(d).padStart(2, '0')} (${weekdayKo(weekdayOf(date))})`;
}
