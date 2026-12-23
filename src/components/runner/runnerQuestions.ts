import {
  buildLevelQuestions,
  type GameQuestion,
  type Language,
} from "@/components/game/questionBank";

/** Questions asked per difficulty tier before the tier goes up. */
export const QUESTIONS_PER_TIER = 5;

/**
 * Feeds the runner one question at a time from the shared question bank.
 * The difficulty tier (the old game's "level" distribution) rises every
 * QUESTIONS_PER_TIER questions, and the used-id set keeps a run free of
 * repeats.
 */
export class RunnerQuestionFeed {
  private used = new Set<string>();
  private queue: GameQuestion[] = [];
  private queueTier = 0;
  asked = 0;

  constructor(private lang: Language) {}

  get tier(): number {
    return 1 + Math.floor(this.asked / QUESTIONS_PER_TIER);
  }

  next(): GameQuestion | null {
    const tier = this.tier;
    if (this.queueTier !== tier || this.queue.length === 0) {
      // buildLevelQuestions returns 10 shuffled questions with the tier's
      // difficulty mix; only the first few are used before the tier changes.
      this.queue = buildLevelQuestions(tier, this.lang, this.used).slice(0, QUESTIONS_PER_TIER);
      this.queueTier = tier;
    }
    const q = this.queue.shift() ?? null;
    if (q) this.asked += 1;
    return q;
  }
}
