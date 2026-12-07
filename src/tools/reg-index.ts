import type Database from "better-sqlite3";
import { bestWindow, idf, RANK, TF_CAP, type DocSignals, type QueryTerms, type RankStats } from "../search/rank.js";
import { termMatcher } from "./search-index.js";

export interface RegRow {
  reg_id: string;
  name: string;
  short_name: string | null;
  issuer: string;
  kind: string;
  market: string | null;
  version_note: string | null;
  effective_from: string | null;
  source_url: string;
}

export interface RegArticle {
  reg_id: string;
  seq: number;
  article_no: string;
  article_key: string;
  title: string | null;
  path: string | null;
  text: string;
}

interface Entry {
  a: RegArticle;
  head: string;
  buf: Buffer;
  len: number;
}

interface RegIndex {
  regs: RegRow[];
  entries: Entry[];
  avgLen: number;
  df: Map<string, number>;
}

const cache = new WeakMap<Database.Database, RegIndex>();

export function hasRegTables(db: Database.Database): boolean {
  return (db.prepare(`SELECT COUNT(*) n FROM sqlite_master WHERE name IN ('regulations','reg_articles')`).get() as { n: number }).n === 2;
}

export function regIndex(db: Database.Database): RegIndex {
  const hit = cache.get(db);
  if (hit) return hit;
  const regs = hasRegTables(db)
    ? (db.prepare(`SELECT reg_id, name, short_name, issuer, kind, market, version_note, effective_from, source_url
                   FROM regulations ORDER BY rowid`).all() as RegRow[])
    : [];
  const entries: Entry[] = [];
  let total = 0;
  if (regs.length) {
    for (const a of db.prepare(`SELECT reg_id, seq, article_no, article_key, title, path, text FROM reg_articles
                                ORDER BY reg_id, seq`).iterate() as Iterable<RegArticle>) {
      const head = `${a.article_no} ${a.title ?? ""}`.toLowerCase();
      const all = `${head}\n${a.text}`;
      total += all.length;
      entries.push({ a, head, buf: Buffer.from(all.toLowerCase(), "utf8"), len: all.length });
    }
  }
  const ix = { regs, entries, avgLen: entries.length ? total / entries.length : 1, df: new Map<string, number>() };
  cache.set(db, ix);
  return ix;
}

const squash = (s: string) => s.replace(/[\s·ㆍ「」]/g, "").toLowerCase();

const REG_ALIASES: Record<string, string> = {
  자본시장법: "cma", 자통법: "cma", 자본시장과금융투자업에관한법률: "cma",
  자본시장법시행령: "cma_decree",
  증발공: "issue_rule", 증발공규정: "issue_rule", 증권발행공시규정: "issue_rule", 발행공시규정: "issue_rule",
  증발공시행세칙: "issue_rule_detail", 증권발행공시규정시행세칙: "issue_rule_detail", 발행공시규정시행세칙: "issue_rule_detail",
  외감법: "eaa", 외부감사법: "eaa", 외감법시행령: "eaa_decree", 외감규정: "eaa_rule",
  공정거래법: "fta", 공정법: "fta",
  유가증권시장공시규정: "krx_kospi_disc", 유가공시규정: "krx_kospi_disc", 코스피공시규정: "krx_kospi_disc",
  유가공시규정시행세칙: "krx_kospi_disc_detail", 코스닥공시규정: "krx_kosdaq_disc", 코넥스공시규정: "krx_konex_disc",
  유가상장규정: "krx_kospi_listing", 코스피상장규정: "krx_kospi_listing", 코스닥상장규정: "krx_kosdaq_listing",
  코넥스상장규정: "krx_konex_listing",
};

export function resolveReg(ix: RegIndex, name: string): RegRow {
  const q = squash(name);
  const exact = ix.regs.find((r) => r.reg_id === name.trim() || squash(r.name) === q || (r.short_name && squash(r.short_name) === q));
  if (exact) return exact;
  const alias = REG_ALIASES[q];
  if (alias) {
    const r = ix.regs.find((x) => x.reg_id === alias);
    if (r) return r;
  }
  const part = ix.regs.filter((r) => squash(r.name).includes(q) || (r.short_name && squash(r.short_name).includes(q)));
  if (part.length === 1) return part[0];
  const list = (part.length ? part : ix.regs).map((r) => `${r.reg_id}(${r.short_name ?? r.name})`).join(", ");
  throw new Error(part.length ? `규정 "${name}" 이 여럿과 맞는다: ${list}` : `규정 "${name}" 을 찾지 못했다. 수록 규정: ${list}`);
}

export function articleKeys(s: string): string[] {
  const t = s.replace(/\s+/g, "").replace(/^제/, "").replace(/조(의)/, "$1").replace(/조$/, "");
  const out = [t];
  const m = /^(\d+)-(\d+)$/.exec(t);
  if (m) out.push(`${m[1]}의${m[2]}`);
  return out;
}

export interface RegHit {
  a: RegArticle;
  score: number;
  from: number;
}

export function searchArticles(
  ix: RegIndex, q: QueryTerms, relevance: (q: QueryTerms, s: RankStats, d: DocSignals) => number, regIds?: ReadonlySet<string>,
): { hits: RegHit[]; stats: RankStats } {
  const matchers = q.terms.map(termMatcher);
  const idfs = new Map<string, number>();
  q.terms.forEach((t, i) => {
    let df = ix.df.get(t);
    if (df === undefined) {
      df = 0;
      for (const e of ix.entries) if (matchers[i].has(e.buf)) df++;
      if (ix.df.size > 2000) ix.df.clear();
      ix.df.set(t, df);
    }
    idfs.set(t, idf(df, ix.entries.length));
  });
  const stats: RankStats = { idf: idfs, avgLen: ix.avgLen };
  const phrases = q.phrases.map((p) => Buffer.from(p, "utf8"));
  const idfList = q.terms.map((t) => idfs.get(t) ?? 0);
  const hits: RegHit[] = [];
  for (const e of ix.entries) {
    if (regIds && !regIds.has(e.a.reg_id)) continue;
    if (!matchers.every((m) => m.has(e.buf))) continue;
    const win = bestWindow(matchers.map((m) => m.positions(e.buf, 50_000)), idfList, RANK.windowBytes);
    const sig: DocSignals = {
      tf: matchers.map((m) => m.count(e.buf, TF_CAP)), len: e.len, head: e.head,
      phraseInBody: phrases.some((p) => e.buf.indexOf(p) >= 0),
      ...(win ? { passage: win.score, passageAll: win.all } : {}),
    };
    const from = win ? Math.max(0, e.buf.toString("utf8", 0, win.start).length - e.head.length - 1) : 0;
    hits.push({ a: e.a, score: relevance(q, stats, sig), from });
  }
  hits.sort((x, y) => y.score - x.score || (x.a.reg_id === y.a.reg_id ? x.a.seq - y.a.seq : 0));
  return { hits, stats };
}
