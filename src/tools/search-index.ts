import type Database from "better-sqlite3";
import { bestWindow, FALSE_FRIENDS, idf, RANK, recencyFactor, TF_CAP, type DocSignals, type QueryTerms, type RankStats } from "../search/rank.js";

export interface FssDoc {
  ntt_id: number;
  rowid: number;
  date: string;
  head: string;
  buf: Buffer;
  len: number;
}

export interface FssIndex {
  docs: FssDoc[];
  byId: Map<number, FssDoc>;
  avgLen: number;
  df: Map<string, number>;
  newest: string;
}

const DF_CACHE_MAX = 5000;

const cache = new WeakMap<Database.Database, FssIndex>();

export function docIndex(db: Database.Database): FssIndex {
  const hit = cache.get(db);
  if (hit) return hit;
  const docs: FssDoc[] = [];
  let total = 0;
  for (const r of db.prepare(`
      SELECT f.rowid AS rowid, f.ntt_id, d.published_at, f.title, f.summary, f.body
      FROM docs_fts f JOIN documents d ON d.ntt_id = f.ntt_id`).iterate() as Iterable<{
        rowid: number; ntt_id: number; published_at: string | null; title: string | null; summary: string | null;
        body: string | null;
      }>) {
    const all = `${r.title ?? ""}\n${r.summary ?? ""}\n${r.body ?? ""}`;
    total += all.length;
    docs.push({
      ntt_id: r.ntt_id, rowid: r.rowid, date: r.published_at ?? "", head: (r.title ?? "").toLowerCase(),
      buf: Buffer.from(all.toLowerCase(), "utf8"), len: all.length,
    });
  }
  const ix: FssIndex = {
    docs, byId: new Map(docs.map((d) => [d.ntt_id, d])), avgLen: docs.length ? total / docs.length : 1, df: new Map(),
    newest: docs.reduce((m, d) => (d.date > m ? d.date : m), ""),
  };
  cache.set(db, ix);
  return ix;
}

export function warmSearchIndex(db: Database.Database): void {
  docIndex(db);
}

const isLong = (t: string): boolean => [...t].length >= 3;

export interface TermMatcher {
  find(buf: Buffer, from?: number): number;
  has(buf: Buffer): boolean;
  count(buf: Buffer, cap: number): number;
  positions(buf: Buffer, cap: number): number[];
}

export function termMatcher(term: string): TermMatcher {
  const needle = Buffer.from(term, "utf8");
  const friends = (FALSE_FRIENDS[term] ?? []).map((f) => ({
    word: Buffer.from(f, "utf8"), skip: Buffer.byteLength(f.slice(0, f.indexOf(term)), "utf8"),
  }));
  const inside = (buf: Buffer, i: number) => friends.some(({ word, skip }) =>
    i - skip >= 0 && i - skip + word.length <= buf.length
    && buf.compare(word, 0, word.length, i - skip, i - skip + word.length) === 0);
  const find = (buf: Buffer, from = 0): number => {
    for (let i = buf.indexOf(needle, from); i >= 0; i = buf.indexOf(needle, i + 1)) if (!inside(buf, i)) return i;
    return -1;
  };
  return {
    find,
    has: (buf) => find(buf) >= 0,
    count: (buf, cap) => {
      let n = 0;
      for (let i = find(buf); i >= 0 && n < cap; i = find(buf, i + needle.length)) n++;
      return n;
    },
    positions: (buf, cap) => {
      const out: number[] = [];
      for (let i = find(buf); i >= 0 && out.length < cap; i = find(buf, i + needle.length)) out.push(i);
      return out;
    },
  };
}

export function findDocs(
  db: Database.Database, ix: FssIndex, match: string, q: QueryTerms, allowed?: ReadonlySet<number>,
): FssDoc[] {
  let pool: FssDoc[];
  if (match) {
    const ids = db.prepare(`SELECT ntt_id FROM docs_fts WHERE docs_fts MATCH ?`).pluck().all(match) as number[];
    pool = [];
    for (const id of ids) {
      const d = ix.byId.get(id);
      if (d) pool.push(d);
    }
  } else {
    pool = ix.docs;
  }
  const checks = q.terms.filter((t) => !isLong(t) || FALSE_FRIENDS[t]).map(termMatcher);
  const out: FssDoc[] = [];
  for (const d of pool) {
    if (allowed && !allowed.has(d.ntt_id)) continue;
    if (checks.every((m) => m.has(d.buf))) out.push(d);
  }
  return out;
}

export function rankStats(db: Database.Database, ix: FssIndex, q: QueryTerms): RankStats {
  const out = new Map<string, number>();
  for (const t of q.terms) {
    let df = ix.df.get(t);
    if (df === undefined) {
      if (isLong(t) && !FALSE_FRIENDS[t]) {
        df = (db.prepare(`SELECT COUNT(*) AS n FROM docs_fts WHERE docs_fts MATCH ?`)
          .get(`"${t.replace(/"/g, '""')}"`) as { n: number }).n;
      } else {
        const m = termMatcher(t);
        df = 0;
        for (const d of ix.docs) if (m.has(d.buf)) df++;
      }
      if (ix.df.size >= DF_CACHE_MAX) ix.df.clear();
      ix.df.set(t, df);
    }
    out.set(t, idf(df, ix.docs.length));
  }
  return { idf: out, avgLen: ix.avgLen, newest: ix.newest };
}


export const PHRASE_STAGE = 300;
export const POS_CAP = 50_000;
export const PASSAGE_SCAN_BUDGET = 150_000_000;

export interface RankedDoc {
  d: FssDoc;
  winStart?: number;
}

export function rankDocs(
  docs: FssDoc[], q: QueryTerms, stats: RankStats, keep: number,
  relevance: (q: QueryTerms, stats: RankStats, d: DocSignals) => number,
): RankedDoc[] {
  const terms = q.terms.map(termMatcher);
  const idfs = q.terms.map((t) => stats.idf.get(t) ?? 0);
  const phrases = q.phrases.map((p) => Buffer.from(p, "utf8"));
  const byScoreThenDate = (a: { d: FssDoc; s: number }, b: { d: FssDoc; s: number }) =>
    b.s - a.s || (a.d.date < b.d.date ? 1 : a.d.date > b.d.date ? -1 : 0);
  let newest = "";
  for (const d of docs) if (d.date > newest) newest = d.date;
  newest = stats.newest ?? newest;
  const first = docs.map((d) => {
    const sig: DocSignals = { tf: terms.map((m) => m.count(d.buf, TF_CAP)), len: d.len, head: d.head, phraseInBody: false };
    return { d, sig, s: relevance(q, stats, sig) * recencyFactor(d.date, newest) };
  }).sort(byScoreThenDate);
  void keep;
  const width = PHRASE_STAGE;
  let spent = 0;
  const head = first.slice(0, width).map(({ d, sig }) => {
    spent += d.buf.length * terms.length;
    const win = spent > PASSAGE_SCAN_BUDGET ? null
      : bestWindow(terms.map((m) => m.positions(d.buf, POS_CAP)), idfs, RANK.windowBytes);
    const full: DocSignals = {
      ...sig, phraseInBody: phrases.some((p) => d.buf.indexOf(p) >= 0),
      ...(win ? { passage: win.score, passageAll: win.all } : {}),
    };
    return { d, s: relevance(q, stats, full) * recencyFactor(d.date, newest), winStart: win?.start };
  }).sort(byScoreThenDate);
  return [...head.map((x) => ({ d: x.d, winStart: x.winStart })), ...first.slice(width).map((x) => ({ d: x.d }))];
}
