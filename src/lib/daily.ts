// Daily challenge: date keys, the daily streak and sharing.
// Everything is device-local (localStorage, btr_daily_v1). The challenge
// itself (which 10 questions) is built by buildDailyQuestions in
// components/game/questionBank.ts from the date key returned here.

import { daysLabel, fmt, type UIKey } from "@/components/game/i18n";

/**
 * Link appended to the share text, e.g. the store page. Empty by default:
 * nothing is appended while it is empty.
 */
export const SHARE_URL = "";

/** UTC date of Daily #1. The daily number counts days from here. */
export const DAILY_LAUNCH_DATE = "2026-12-23";

const STORE_KEY = "btr_daily_v1";
const DAY_MS = 86_400_000;

/** Outcome of each of the 10 daily questions, in order. */
export type DailyMark = "correct" | "wrong" | "none";

interface DailyStore {
  /** UTC date key of the last completed (official) daily. */
  last: string | null;
  streak: number;
  best: number;
  /** The official result of the last completed daily. */
  result: { date: string; marks: DailyMark[] } | null;
}

/** "YYYY-MM-DD" of the given moment in UTC. */
export function utcDateKey(d: Date = new Date()): string {
  return d.toISOString().slice(0, 10);
}

function dayIndex(key: string): number {
  return Math.round(Date.parse(`${key}T00:00:00Z`) / DAY_MS);
}

/** Daily number shown to players (#1 on the launch date). */
export function dailyNumber(key: string): number {
  return dayIndex(key) - dayIndex(DAILY_LAUNCH_DATE) + 1;
}

function read(): DailyStore {
  const empty: DailyStore = { last: null, streak: 0, best: 0, result: null };
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (!raw) return empty;
    const v = JSON.parse(raw) as Partial<DailyStore>;
    return {
      last: typeof v.last === "string" ? v.last : null,
      streak: Number(v.streak) || 0,
      best: Number(v.best) || 0,
      result: v.result && typeof v.result.date === "string" && Array.isArray(v.result.marks)
        ? v.result
        : null,
    };
  } catch {
    return empty;
  }
}

function write(s: DailyStore) {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(s)); } catch { /* ignore */ }
}

export interface DailyStatus {
  today: string;
  number: number;
  /** Current streak: 0 once a UTC day has been missed. */
  streak: number;
  best: number;
  /** Today's official result, if today's daily was already completed. */
  todayMarks: DailyMark[] | null;
}

export function getDailyStatus(now: Date = new Date()): DailyStatus {
  const s = read();
  const today = utcDateKey(now);
  const alive = s.last != null && dayIndex(today) - dayIndex(s.last) <= 1;
  return {
    today,
    number: dailyNumber(today),
    streak: alive ? s.streak : 0,
    best: s.best,
    todayMarks: s.result?.date === today ? s.result.marks : null,
  };
}

export interface DailyRecord {
  /** False when the daily for `date` was already completed: a practice replay. */
  official: boolean;
  streak: number;
  best: number;
  /** The result that counts for the day (the first completed attempt). */
  marks: DailyMark[];
}

/**
 * Records a completed daily attempt for `date` (the date the attempt started).
 * Only the first completed attempt of a day counts; later ones are practice
 * and leave the streak and the stored result untouched.
 */
export function recordDailyResult(date: string, marks: DailyMark[]): DailyRecord {
  const s = read();
  if (s.last === date || (s.last != null && dayIndex(s.last) > dayIndex(date))) {
    const status = getDailyStatus();
    return {
      official: false,
      streak: status.streak,
      best: s.best,
      marks: s.result?.date === date ? s.result.marks : marks,
    };
  }
  const streak = s.last != null && dayIndex(date) - dayIndex(s.last) === 1 ? s.streak + 1 : 1;
  const next: DailyStore = {
    last: date,
    streak,
    best: Math.max(s.best, streak),
    result: { date, marks },
  };
  write(next);
  return { official: true, streak, best: next.best, marks };
}

const SQUARE: Record<DailyMark, string> = { correct: "🟩", wrong: "🟥", none: "⬛" };

export function marksToSquares(marks: DailyMark[]): string {
  return marks.map((m) => SQUARE[m]).join("");
}

/** e.g. "Bible Trivia Run — Daily #12 🕊️ 8/10 🟩🟩🟥… 🔥 5 days". */
export function buildShareText(
  date: string,
  marks: DailyMark[],
  streak: number,
  t: (key: UIKey) => string,
): string {
  const correct = marks.filter((m) => m === "correct").length;
  const parts = [
    `Bible Trivia Run — ${fmt(t("dailyNumber"), { n: dailyNumber(date) })} 🕊️ ${correct}/${marks.length}`,
    marksToSquares(marks),
    `🔥 ${daysLabel(streak, t)}`,
  ];
  const text = parts.join(" ");
  return SHARE_URL ? `${text}\n${SHARE_URL}` : text;
}

export type ShareOutcome = "shared" | "copied" | "cancelled" | "failed";

async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch { /* fall through to the legacy path */ }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

/** Shares with the system sheet when available, otherwise copies the text. */
export async function shareResult(text: string): Promise<ShareOutcome> {
  if (typeof navigator !== "undefined" && typeof navigator.share === "function") {
    try {
      await navigator.share({ text });
      return "shared";
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") return "cancelled";
      // Not allowed here (e.g. no user gesture): fall back to the clipboard.
    }
  }
  return (await copyText(text)) ? "copied" : "failed";
}
