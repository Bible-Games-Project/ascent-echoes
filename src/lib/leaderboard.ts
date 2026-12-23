import { supabase } from "@/integrations/supabase/client";

const NAME_KEY = "btr_player_name";
const ID_KEY = "btr_player_id";
const BEST_KEY = "btr_best";

export const NAME_MIN = 3;
export const NAME_MAX = 12;

export interface LeaderboardEntry {
  player_id: string;
  player_name: string;
  best_score: number;
  level: number;
}

function uuid(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID();
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

export function getPlayerId(): string {
  try {
    let id = localStorage.getItem(ID_KEY);
    if (!id) { id = uuid(); localStorage.setItem(ID_KEY, id); }
    return id;
  } catch {
    return uuid();
  }
}

export function getPlayerName(): string | null {
  try {
    const n = localStorage.getItem(NAME_KEY);
    return n && n.trim().length >= NAME_MIN ? n : null;
  } catch { return null; }
}

export function setPlayerName(name: string): string {
  const clean = name.trim().slice(0, NAME_MAX);
  try { localStorage.setItem(NAME_KEY, clean); } catch { /* ignore */ }
  return clean;
}

export function getLocalBest(): number {
  try {
    const v = parseInt(localStorage.getItem(BEST_KEY) || "0", 10);
    return Number.isFinite(v) && v > 0 ? v : 0;
  } catch { return 0; }
}

function setLocalBest(score: number) {
  try { localStorage.setItem(BEST_KEY, String(score)); } catch { /* ignore */ }
}

/**
 * Records a finished run in the local best (btr_best). Runs synchronously and
 * never touches the network, so it works offline. Returns true on a new best.
 */
export function recordLocalBest(score: number): boolean {
  const safeScore = Math.max(0, Math.floor(Number(score) || 0));
  if (safeScore <= getLocalBest()) return false;
  setLocalBest(safeScore);
  return true;
}

// Every network call below is wrapped: a failure, an offline device or a
// request that hangs resolves to a fallback value instead of throwing, so the
// game-over flow (personal best, avatar progress) never depends on it.
const NETWORK_TIMEOUT_MS = 8000;

async function safely<T>(label: string, fallback: T, run: () => PromiseLike<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<T>((_, reject) => {
      timer = setTimeout(() => reject(new Error("timeout")), NETWORK_TIMEOUT_MS);
    });
    return await Promise.race([Promise.resolve(run()), timeout]);
  } catch (err) {
    console.warn(`[leaderboard] ${label}`, err);
    return fallback;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Upserts the player's score. The server keeps only the highest value
 * (best_score = GREATEST(existing, incoming)) via the row-level update path.
 * To enforce that without a SECURITY DEFINER function, we first read the
 * existing row and skip the write when the new score isn't higher.
 * Never throws; resolves to false when the score could not be sent.
 */
export async function submitScore(score: number, level: number): Promise<boolean> {
  const safeScore = Math.max(0, Math.floor(Number(score) || 0));
  const safeLevel = Math.max(1, Math.floor(Number(level) || 1));

  // Track local best for instant HUD display, before any network call.
  recordLocalBest(safeScore);

  return safely("submitScore", false, async () => {
    const player_id = getPlayerId();
    const player_name = (getPlayerName() ?? "Player").slice(0, 24);
    const { data: existing, error } = await supabase
      .from("leaderboard")
      .select("best_score")
      .eq("player_id", player_id)
      .maybeSingle();
    if (error) throw error;

    if (!existing) {
      const res = await supabase.from("leaderboard").insert({
        player_id, player_name, best_score: safeScore, level: safeLevel,
      });
      if (res.error) throw res.error;
      return true;
    }

    const res = safeScore > existing.best_score
      ? await supabase
        .from("leaderboard")
        .update({ player_name, best_score: safeScore, level: safeLevel, updated_at: new Date().toISOString() })
        .eq("player_id", player_id)
      // Keep display name fresh even when score isn't beaten.
      : await supabase
        .from("leaderboard")
        .update({ player_name })
        .eq("player_id", player_id);
    if (res.error) throw res.error;
    return true;
  });
}

/** Top 10, or null when the leaderboard could not be reached. */
export async function tryFetchTop10(): Promise<LeaderboardEntry[] | null> {
  return safely<LeaderboardEntry[] | null>("fetchTop10", null, async () => {
    const { data, error } = await supabase
      .from("leaderboard")
      .select("player_id, player_name, best_score, level")
      .order("best_score", { ascending: false })
      .order("updated_at", { ascending: true })
      .limit(10);
    if (error) throw error;
    return (data ?? []) as LeaderboardEntry[];
  });
}

/** Top 10; an empty list when the leaderboard could not be reached. */
export async function fetchTop10(): Promise<LeaderboardEntry[]> {
  return (await tryFetchTop10()) ?? [];
}

/** True when `score` would enter a top 10 like `top`. */
export function qualifiesForTop10(score: number, top: LeaderboardEntry[]): boolean {
  if (score <= 0) return false;
  const me = getPlayerId();
  const others = top.filter((e) => e.player_id !== me);
  const mine = top.find((e) => e.player_id === me);
  if (mine && score <= mine.best_score) return false;
  return others.length < 10 || score > others[Math.min(others.length, 10) - 1].best_score;
}

export interface Standing {
  rank: number;
  best: number;
  level: number;
  name: string;
}

/**
 * The player's own world rank and best, also outside the top 10. The deployed
 * schema has no get_rank function (dropped by a migration), so the rank is
 * 1 + the number of players with a strictly higher best score; players tied
 * with us therefore share our rank. Null when the player has no row yet or
 * the leaderboard could not be reached.
 */
export async function fetchMyStanding(): Promise<Standing | null> {
  return safely<Standing | null>("fetchMyStanding", null, async () => {
    const { data: row, error } = await supabase
      .from("leaderboard")
      .select("player_name, best_score, level")
      .eq("player_id", getPlayerId())
      .maybeSingle();
    if (error) throw error;
    if (!row) return null;
    const { count, error: countError } = await supabase
      .from("leaderboard")
      .select("player_id", { count: "exact", head: true })
      .gt("best_score", row.best_score);
    if (countError) throw countError;
    return { rank: (count ?? 0) + 1, best: row.best_score, level: row.level, name: row.player_name };
  });
}

/** Pushes a newly chosen name to the player's existing row, if any. */
export async function syncPlayerName(): Promise<void> {
  const player_name = getPlayerName();
  if (!player_name) return;
  await safely("syncPlayerName", undefined, async () => {
    const { error } = await supabase
      .from("leaderboard")
      .update({ player_name: player_name.slice(0, 24) })
      .eq("player_id", getPlayerId());
    if (error) throw error;
  });
}
