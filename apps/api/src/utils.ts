const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const MONTH_RE = /^(\d{4})-(0[1-9]|1[0-2])$/;

export function isValidDateIso(value: string): boolean {
  const match = DATE_RE.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  );
}

export function isValidMonthIso(value: string): boolean {
  return MONTH_RE.test(value);
}

export function currentMonthIso(): string {
  return new Date().toISOString().slice(0, 7);
}

export function monthOfDate(dateIso: string): string {
  return dateIso.slice(0, 7);
}

export function monthBounds(month: string): { start: string; end: string } {
  const [yearStr, monthStr] = month.split("-");
  const year = Number(yearStr);
  const mon = Number(monthStr);
  const lastDay = new Date(Date.UTC(year, mon, 0)).getUTCDate();
  return {
    start: `${month}-01`,
    end: `${month}-${String(lastDay).padStart(2, "0")}`,
  };
}

export function countWeekdaysInMonth(month: string): number {
  const [yearStr, monthStr] = month.split("-");
  const year = Number(yearStr);
  const mon = Number(monthStr);
  const lastDay = new Date(Date.UTC(year, mon, 0)).getUTCDate();
  let count = 0;
  for (let day = 1; day <= lastDay; day++) {
    const dow = new Date(Date.UTC(year, mon - 1, day)).getUTCDay();
    if (dow !== 0 && dow !== 6) count++;
  }
  return count;
}

export function countWords(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).length;
}

export function makeExcerpt(text: string, maxLen = 140): string {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (normalized.length <= maxLen) return normalized;
  return `${normalized.slice(0, maxLen - 1).trimEnd()}…`;
}

export async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  const bytes = new Uint8Array(digest);
  let hex = "";
  for (let i = 0; i < bytes.length; i++) {
    hex += (bytes[i] ?? 0).toString(16).padStart(2, "0");
  }
  return hex;
}

export function computeStreak(datesDesc: string[]): number {
  if (datesDesc.length === 0) return 0;
  let streak = 1;
  for (let i = 1; i < datesDesc.length; i++) {
    const prevStr = datesDesc[i - 1];
    const currStr = datesDesc[i];
    if (!prevStr || !currStr) break;
    const prev = Date.parse(`${prevStr}T00:00:00Z`);
    const curr = Date.parse(`${currStr}T00:00:00Z`);
    const diffDays = Math.round((prev - curr) / 86_400_000);
    if (diffDays === 1) {
      streak++;
      continue;
    }
    // Preserve streak across weekends (Friday -> Monday)
    const prevDow = new Date(prev).getUTCDay();
    if (prevDow === 1 && diffDays <= 3) {
      streak++;
      continue;
    }
    break;
  }
  return streak;
}

export function sanitizeFts5Query(raw: string): string {
  const cleaned = raw.replace(/["'*()^:]/g, " ").trim();
  const tokens = cleaned
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length > 0)
    .slice(0, 12);
  if (tokens.length === 0) return "";
  return tokens.map((token) => `"${token}"*`).join(" ");
}
