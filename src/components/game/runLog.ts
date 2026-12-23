// What happened in a run, question by question. Kept apart from the canvas
// code so the summary and the daily result do not depend on how the game
// draws its lanes and arks.

import type { DailyMark } from "@/lib/daily";

export interface AnswerRecord {
  id: string;
  prompt: string;
  correctAnswer: string;
  ok: boolean;
}

export interface RunStats {
  answered: number;
  correct: number;
  /** 0-100, rounded. */
  accuracy: number;
  bestStreak: number;
  missed: AnswerRecord[];
}

export function summarizeRun(records: AnswerRecord[], bestStreak: number): RunStats {
  const correct = records.filter((r) => r.ok).length;
  return {
    answered: records.length,
    correct,
    accuracy: records.length ? Math.round((correct / records.length) * 100) : 0,
    bestStreak,
    missed: records.filter((r) => !r.ok),
  };
}

/** One mark per daily question; unanswered ones (out of lives) are "none". */
export function dailyMarks(records: AnswerRecord[], total: number): DailyMark[] {
  return Array.from({ length: total }, (_, i) =>
    i < records.length ? (records[i].ok ? "correct" : "wrong") : "none",
  );
}
