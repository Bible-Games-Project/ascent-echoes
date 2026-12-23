import fs from "node:fs";
import path from "node:path";

// Builds the per-language question files the game loads
// (src/components/game/questions/<lang>.json) from the master files in
// content/questions/<book>.json, which hold every language, the difficulty
// and the Bible reference of each question.
//
// Run after editing any master file:  node scripts/build-questions.mjs
//
// Master question shape:
//   { "id": "genesis-001", "difficulty": "easy", "ref": "Genesis 7:12",
//     "text": { "en": [question, correct, wrong1, wrong2], "es": [...], ... } }
// Output shape (per language):
//   { "easy": [[id, question, correct, wrong1, wrong2], ...], "medium": [...], ... }
//
// It also writes one shared, language-independent file with the Bible
// reference of every question (questions/refs.json), loaded lazily by
// src/components/game/bibleRefs.ts. Books are stored as indexes into
// src/components/game/bibleBooks.json (73 books, Catholic order), so the
// file stays small:
//   { "<book-slug>": [entry for <slug>-001, entry for <slug>-002, ...],
//     "_": { "<id>": entry } }          // ids that do not follow <slug>-NNN
//   entry = "17:50"                     // passage in the book of the id
//         | [bookIndex, "17:50", ...]   // other book, or several books
//         | null                        // no usable reference

const LANGS = ["en", "es", "pt", "fr", "de", "it", "pl", "ru", "tr", "ja", "ko", "ar"];
const DIFFS = ["easy", "medium", "hard", "expert", "impossible"];
const SRC = path.join("content", "questions");
const OUT = path.join("src", "components", "game", "questions");

const banks = Object.fromEntries(
  LANGS.map((l) => [l, Object.fromEntries(DIFFS.map((d) => [d, []]))]),
);
const ids = new Set();
let total = 0;

const BOOKS = JSON.parse(
  fs.readFileSync(path.join("src", "components", "game", "bibleBooks.json"), "utf8"),
).books;
const BOOK_INDEX = new Map(BOOKS.map((b, i) => [b[0], i]));
// English book names as written in "ref" (longest first so "1 John" wins
// over "John"), plus the singular "Psalm".
const BOOK_NAMES = [...BOOKS.map((b, i) => [b[1], i]), ["Psalm", BOOK_INDEX.get("psalms")]].sort(
  (a, b) => b[0].length - a[0].length,
);
const refs = { _: {} };
let refsMissing = 0;

/** "Exodus 15:20; Numbers 26:59" -> [[bookIndex, "15:20"], [bookIndex, "26:59"]] */
function parseRef(ref) {
  const out = [];
  for (const raw of String(ref ?? "").split(";")) {
    const seg = raw.trim();
    if (!seg) continue;
    const hit = BOOK_NAMES.find(([name]) => seg.startsWith(name + " "));
    let book, passage;
    if (hit) {
      book = hit[1];
      passage = seg.slice(hit[0].length + 1);
    } else if (out.length) {
      // "1 Kings 12:17; 14:21": the second part continues the same book.
      book = out[out.length - 1][0];
      passage = seg;
    } else return null;
    // "(Hebrew 23:20-21)" -> "(23:20-21)": keep the alternate numbering,
    // drop the English label.
    passage = passage.replace(/\((?:Hebrew|English|Greek|Vulgate|LXX)\s+/g, "(").trim();
    if (!/^\d/.test(passage)) return null;
    out.push([book, passage]);
  }
  return out.length ? out : null;
}

function addRef(id, ref) {
  const parsed = parseRef(ref);
  if (!parsed) {
    refsMissing++;
    console.warn(`${id}: unreadable ref ${JSON.stringify(ref)}`);
  }
  const m = /^(.+)-(\d+)$/.exec(id);
  const own = m && BOOK_INDEX.has(m[1]) ? m[1] : null;
  const sameBook = parsed && own && parsed.every(([b]) => b === BOOK_INDEX.get(own));
  const entry = !parsed
    ? null
    : sameBook
      ? parsed.map(([, p]) => p).join("; ")
      : parsed.flat();
  if (own) {
    const list = (refs[own] ??= []);
    const i = Number(m[2]) - 1;
    while (list.length < i) list.push(null);
    list[i] = entry;
  } else {
    refs._[id] = entry && typeof entry === "string" ? [BOOK_INDEX.get(own), entry] : entry;
  }
}

for (const name of fs
  .readdirSync(SRC)
  .filter((f) => f.endsWith(".json"))
  .sort()) {
  const { questions } = JSON.parse(fs.readFileSync(path.join(SRC, name), "utf8"));
  for (const q of questions) {
    if (ids.has(q.id)) throw new Error(`${name}: duplicate id ${q.id}`);
    if (!DIFFS.includes(q.difficulty))
      throw new Error(`${name}: ${q.id} has bad difficulty ${q.difficulty}`);
    ids.add(q.id);
    addRef(q.id, q.ref);
    for (const l of LANGS) {
      const t = q.text[l];
      if (!Array.isArray(t) || t.length !== 4) throw new Error(`${name}: ${q.id} is missing ${l}`);
      banks[l][q.difficulty].push([q.id, ...t]);
    }
    total++;
  }
}

fs.mkdirSync(OUT, { recursive: true });
for (const l of LANGS) fs.writeFileSync(path.join(OUT, `${l}.json`), JSON.stringify(banks[l]));
if (!Object.keys(refs._).length) delete refs._;
fs.writeFileSync(path.join(OUT, "refs.json"), JSON.stringify(refs));
const dist = DIFFS.map((d) => `${d} ${banks.en[d].length}`).join(", ");
console.log(`Wrote ${LANGS.length} languages, ${total} questions (${dist}), refs (${refsMissing} missing)`);
