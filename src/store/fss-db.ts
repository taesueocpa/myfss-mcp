import Database from "better-sqlite3";
import { existsSync, mkdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { CorpusError } from "../core/errors.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const DATA_DIR = join(ROOT, "data");
export const DB_PATH = process.env.FSS_DB_PATH ?? join(DATA_DIR, "fss.sqlite");

export const CORPUS_FROM = "2010-01-01";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS documents (
  ntt_id         INTEGER PRIMARY KEY,
  title          TEXT NOT NULL,
  published_at   TEXT NOT NULL,
  source_url     TEXT NOT NULL,
  markdown       TEXT,
  parser_version TEXT,
  crawled_at     TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS departments (
  dept_id INTEGER PRIMARY KEY AUTOINCREMENT,
  name    TEXT NOT NULL UNIQUE
);

CREATE TABLE IF NOT EXISTS document_departments (
  ntt_id  INTEGER NOT NULL REFERENCES documents(ntt_id),
  dept_id INTEGER NOT NULL REFERENCES departments(dept_id),
  PRIMARY KEY (ntt_id, dept_id)
);

CREATE TABLE IF NOT EXISTS attachments (
  atch_file_id TEXT NOT NULL,
  file_sn      INTEGER NOT NULL,
  ntt_id       INTEGER NOT NULL REFERENCES documents(ntt_id),
  file_name    TEXT NOT NULL,
  ext          TEXT,
  local_path   TEXT,
  PRIMARY KEY (atch_file_id, file_sn)
);

CREATE TABLE IF NOT EXISTS tags (
  tag_id        INTEGER PRIMARY KEY AUTOINCREMENT,
  name          TEXT NOT NULL,
  vocab_version INTEGER NOT NULL DEFAULT 1,
  UNIQUE (name, vocab_version)
);

CREATE TABLE IF NOT EXISTS document_tags (
  ntt_id     INTEGER NOT NULL REFERENCES documents(ntt_id),
  tag_id     INTEGER NOT NULL REFERENCES tags(tag_id),
  confidence REAL,
  tagged_at  TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (ntt_id, tag_id)
);

CREATE TABLE IF NOT EXISTS meta (
  key   TEXT PRIMARY KEY,
  value TEXT
);

CREATE INDEX IF NOT EXISTS idx_documents_published ON documents(published_at);
CREATE INDEX IF NOT EXISTS idx_attachments_ntt ON attachments(ntt_id);

CREATE TABLE IF NOT EXISTS regulations (
  reg_id        TEXT PRIMARY KEY,
  name          TEXT NOT NULL,
  short_name    TEXT,
  issuer        TEXT NOT NULL,
  kind          TEXT NOT NULL,
  market        TEXT,
  version_note  TEXT,
  effective_from TEXT,
  source_url    TEXT NOT NULL,
  fetched_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS reg_articles (
  reg_id      TEXT NOT NULL REFERENCES regulations(reg_id),
  seq         INTEGER NOT NULL,
  article_no  TEXT NOT NULL,
  article_key TEXT NOT NULL,
  title       TEXT,
  path        TEXT,
  text        TEXT NOT NULL,
  PRIMARY KEY (reg_id, article_key)
);
CREATE INDEX IF NOT EXISTS idx_reg_articles_seq ON reg_articles(reg_id, seq);
`;

export function openDb(path: string = DB_PATH): Database.Database {
  mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  db.exec(SCHEMA);
  migrate(db);
  return db;
}

function migrate(db: Database.Database) {
  const cols = (db.prepare(`PRAGMA table_info(attachments)`).all() as { name: string }[])
    .map((c) => c.name);
  if (!cols.includes("markdown")) db.exec(`ALTER TABLE attachments ADD COLUMN markdown TEXT`);
  if (!cols.includes("parse_status")) db.exec(`ALTER TABLE attachments ADD COLUMN parse_status TEXT`);
  if (!cols.includes("parser_version")) db.exec(`ALTER TABLE attachments ADD COLUMN parser_version TEXT`);

  const dcols = (db.prepare(`PRAGMA table_info(documents)`).all() as { name: string }[])
    .map((c) => c.name);
  if (!dcols.includes("nature")) db.exec(`ALTER TABLE documents ADD COLUMN nature TEXT`);
  if (!dcols.includes("summary")) db.exec(`ALTER TABLE documents ADD COLUMN summary TEXT`);
  if (!dcols.includes("board"))
    db.exec(`ALTER TABLE documents ADD COLUMN board TEXT NOT NULL DEFAULT 'B0000188'`);
  if (!dcols.includes("source"))
    db.exec(`ALTER TABLE documents ADD COLUMN source TEXT NOT NULL DEFAULT 'fss'`);
  if (!dcols.includes("edition_group")) db.exec(`ALTER TABLE documents ADD COLUMN edition_group TEXT`);
  if (!dcols.includes("is_current")) db.exec(`ALTER TABLE documents ADD COLUMN is_current INTEGER`);
  if (!dcols.includes("duplicate_of")) db.exec(`ALTER TABLE documents ADD COLUMN duplicate_of INTEGER`);
  const acols2 = (db.prepare(`PRAGMA table_info(attachments)`).all() as { name: string }[]).map((c) => c.name);
  if (!acols2.includes("content_hash")) db.exec(`ALTER TABLE attachments ADD COLUMN content_hash TEXT`);
  if (!acols2.includes("dup_of")) db.exec(`ALTER TABLE attachments ADD COLUMN dup_of INTEGER`);
}

export interface EditionRule {
  group: string;
  boards: readonly string[];
  title: RegExp;
  allSuperseded?: boolean;
  supersededBy?: readonly string[];
}
const KIND = ["KIND_MAT", "KIND_NOTICE"] as const;
export const EDITION_RULES: readonly EditionRule[] = [
  { group: "기업공시서식 작성기준", boards: ["B0000145"], title: /^\s*기업공시서식\s*작성기준/ },
  { group: "기업공시 실무안내", boards: ["B0000145"], title: /기업공시\s*실무안내\s*게시/ },
  { group: "전자문서 제출요령", boards: ["B0000145"], title: /^\s*전자문서\s*제출요령/ },
  { group: "기업공시 FAQ", boards: ["B0000147"], title: /^\s*기업공시\s*(실무\s*)?FAQ/ },
  { group: "증권신고서 투자위험요소 기재요령", boards: ["B0000146"], title: /투자위험요소\s*기재요령/ },
  { group: "제약바이오 기업 공시 모범사례", boards: ["B0000146"], title: /제약\s*[·‧ㆍ]?\s*바이오\s*기업.*모범\s*사례/ },
  {
    group: "유가증권시장 상장공시 규정집", boards: KIND, title: /^(?!.*코스닥).*상장\s*(및\s*)?공시\s*규정집/, allSuperseded: true,
    supersededBy: ["krx_kospi_disc", "krx_kospi_disc_detail", "krx_kospi_listing", "krx_kospi_listing_detail", "krx_kospi_fair"],
  },
  {
    group: "코스닥시장 상장공시 규정집", boards: KIND, title: /코스닥\s*시장\s*상장\s*[.·ㆍ]?\s*공시\s*규정집/, allSuperseded: true,
    supersededBy: ["krx_kosdaq_disc", "krx_kosdaq_disc_detail", "krx_kosdaq_listing", "krx_kosdaq_listing_detail", "krx_kosdaq_fair"],
  },
  {
    group: "유가증권시장 공시상장 업무해설서", boards: KIND,
    title: /^(?!.*규정집)(?:.*유가증권\s*시장\s*(공시\s*[·ㆍ_]?\s*상장|상장\s*[·ㆍ]?\s*공시)\s*업무\s*해설|\s*상장\s*[·ㆍ]\s*공시\s*업무\s*해설\s*\()/,
  },
  {
    group: "코스닥시장 공시상장관리 해설서", boards: KIND,
    title: /^(?!.*(유가증권|규정집|실무\s*안내))(?:.*코스닥\s*시장\s*(공시\s*[·ㆍ.]?\s*상장\s*관리|상장\s*공시\s*업무)\s*해설|.*\d{2,4}\s*년도?\s*공시\s*[·ㆍ]\s*상장\s*관리\s*해설)/,
  },
  { group: "코스닥 상장심사 이해와 실무", boards: KIND, title: /코스닥\s*상장\s*심사\s*이해와\s*실무/ },
  { group: "유가증권시장 상장심사 가이드북", boards: KIND, title: /유가증권\s*시장\s*상장\s*심사\s*가이드\s*북/ },
  { group: "기업지배구조보고서 가이드라인", boards: KIND, title: /기업\s*지배구조\s*보고서\s*가이드라인(?!.*(설명회|영문))/ },
  { group: "유가증권시장 제약바이오 포괄공시 가이드라인", boards: KIND, title: /유가증권.*제약\s*[·․ㆍ]?\s*바이오.*포괄\s*(조항\s*)?공시\s*가이드\s*라인/ },
  { group: "코스닥시장 제약바이오 포괄공시 가이드라인", boards: KIND, title: /^(?!.*유가증권).*제약\s*[·․ㆍ]?\s*바이오.*포괄\s*(조항\s*)?공시\s*가이드\s*라인/ },
  { group: "코스닥시장 공시일정 캘린더", boards: KIND, title: /^(?!.*유가증권).*공시\s*(일정\s*)?캘린더/ },
  { group: "채권상장법인 공시업무 가이드", boards: KIND, title: /채권\s*상장\s*법인\s*공시\s*업무\s*가이드/ },
  { group: "유가증권시장 공시제도 가이드", boards: KIND, title: /유가증권\s*시장\s*공시\s*제도\s*가이드\s*\(\s*20/ },
  { group: "기업가치 제고 계획 가이드라인", boards: ["KIND_VALUEUP"], title: /^\s*기업가치\s*제고\s*계획\s*가이드라인\s*(\([^)]*\))?\s*$/ },
  { group: "기업가치 제고 계획 가이드라인 해설서", boards: ["KIND_VALUEUP"], title: /^\s*기업가치\s*제고\s*계획\s*가이드라인\s*해설서\s*(\([^)]*\))?\s*$/ },
  { group: "기업가치 제고 계획 가이드라인 FAQ", boards: ["KIND_VALUEUP"], title: /^\s*기업가치\s*제고\s*계획\s*가이드라인\s*FAQ\s*(\([^)]*\))?\s*$/ },
];

export function editionRuleOf(board: string, title: string): EditionRule | null {
  for (const r of EDITION_RULES) if (r.boards.includes(board) && r.title.test(title)) return r;
  return null;
}

export function editionGroupOf(board: string, title: string): string | null {
  return editionRuleOf(board, title)?.group ?? null;
}

export function refreshEditions(db: Database.Database): Record<string, { total: number; current: number }> {
  const rows = db.prepare(`SELECT ntt_id, board, title, published_at FROM documents`).all() as
    { ntt_id: number; board: string; title: string; published_at: string }[];
  const groups = new Map<string, { rule: EditionRule; docs: { ntt_id: number; published_at: string }[] }>();
  const setGroup = db.prepare(`UPDATE documents SET edition_group = ?, is_current = ? WHERE ntt_id = ?`);
  const out: Record<string, { total: number; current: number }> = {};
  db.transaction(() => {
    db.exec(`UPDATE documents SET edition_group = NULL, is_current = NULL WHERE edition_group IS NOT NULL`);
    for (const r of rows) {
      const rule = editionRuleOf(r.board, r.title);
      if (!rule) continue;
      if (!groups.has(rule.group)) groups.set(rule.group, { rule, docs: [] });
      groups.get(rule.group)!.docs.push(r);
    }
    for (const [g, { rule, docs }] of groups) {
      const latest = docs.reduce((m, d) => (d.published_at > m ? d.published_at : m), "");
      let current = 0;
      for (const d of docs) {
        const cur = !rule.allSuperseded && d.published_at === latest ? 1 : 0;
        current += cur;
        setGroup.run(g, cur, d.ntt_id);
      }
      out[g] = { total: docs.length, current };
    }
  })();
  return out;
}

export const CANONICAL_BOARD_ORDER: readonly string[] = [
  "B0000145", "B0000146", "B0000147", "B0000161", "KIND_MAT", "KIND_VALUEUP", "DART_GUIDE",
  "B0000127", "B0000128", "B0000135", "B0000140", "B0000419", "B0000155", "ACCNUT02", "MANUAL",
  "B0000188", "no010101", "B0000154", "B0000152", "KIND_NOTICE",
];

export const REPOST_BOARDS: ReadonlySet<string> = new Set(["B0000188", "no010101", "B0000154", "B0000152", "KIND_NOTICE"]);

export function contentHash(markdown: string): string {
  const norm = markdown.replace(/<[^>]*>/g, "").replace(/[^0-9A-Za-z가-힣]/g, "").toLowerCase();
  return createHash("sha1").update(norm).digest("hex");
}

export function fileStem(name: string): string {
  return name.replace(/\.[A-Za-z0-9]+$/, "").replace(/[\s()[\]{}「」『』'"‘’“”`]/g, "").toLowerCase();
}

export function dedupeContent(db: Database.Database): { groups: number; dupAttachments: number; dupDocs: number; crossPosts: number } {
  const rows = db.prepare(`
    SELECT a.atch_file_id, a.file_sn, a.ntt_id, a.file_name, a.ext, a.markdown, a.content_hash, d.board, d.published_at, d.is_current
    FROM attachments a JOIN documents d ON d.ntt_id = a.ntt_id
    WHERE a.parse_status = 'ok' AND a.markdown IS NOT NULL`).all() as {
      atch_file_id: string; file_sn: number; ntt_id: number; file_name: string; ext: string | null; markdown: string;
      content_hash: string | null; board: string; published_at: string; is_current: number | null;
    }[];
  const rank = (b: string) => { const i = CANONICAL_BOARD_ORDER.indexOf(b); return i < 0 ? CANONICAL_BOARD_ORDER.length : i; };
  const tier = (b: string) => (REPOST_BOARDS.has(b) ? 1 : 0);
  const byHash = new Map<string, typeof rows>();
  const setHash = db.prepare(`UPDATE attachments SET content_hash = ? WHERE atch_file_id = ? AND file_sn = ?`);
  const setDup = db.prepare(`UPDATE attachments SET dup_of = ? WHERE atch_file_id = ? AND file_sn = ? AND dup_of IS NULL`);
  const setDocDup = db.prepare(`UPDATE documents SET duplicate_of = ? WHERE ntt_id = ?`);
  let groups = 0, dupAttachments = 0, crossPosts = 0;
  db.transaction(() => {
    db.exec(`UPDATE attachments SET dup_of = NULL WHERE dup_of IS NOT NULL`);
    db.exec(`UPDATE documents SET duplicate_of = NULL WHERE duplicate_of IS NOT NULL`);
    for (const r of rows) {
      const h = contentHash(r.markdown);
      if (r.content_hash !== h) setHash.run(h, r.atch_file_id, r.file_sn);
      if (!byHash.has(h)) byHash.set(h, []);
      byHash.get(h)!.push(r);
    }
    for (const list of byHash.values()) {
      if (list.length < 2) continue;
      groups++;
      list.sort((x, y) => tier(x.board) - tier(y.board)
        || (x.published_at < y.published_at ? -1 : x.published_at > y.published_at ? 1 : 0)
        || rank(x.board) - rank(y.board) || (y.is_current ?? 0) - (x.is_current ?? 0) || x.ntt_id - y.ntt_id
        || x.file_sn - y.file_sn);
      const keep = list[0];
      for (const r of list.slice(1)) dupAttachments += setDup.run(keep.ntt_id, r.atch_file_id, r.file_sn).changes;
    }
    const byDoc = new Map<number, typeof rows>();
    for (const r of rows) { if (!byDoc.has(r.ntt_id)) byDoc.set(r.ntt_id, []); byDoc.get(r.ntt_id)!.push(r); }
    for (const list of byDoc.values()) {
      const stems = new Map<string, typeof rows>();
      for (const r of list) { const k = fileStem(r.file_name); if (!stems.has(k)) stems.set(k, []); stems.get(k)!.push(r); }
      for (const same of stems.values()) {
        const hwp = same.find((r) => r.ext === "hwp" || r.ext === "hwpx");
        if (!hwp) continue;
        for (const r of same) if (r !== hwp && r.ext === "pdf") dupAttachments += setDup.run(r.ntt_id, r.atch_file_id, r.file_sn).changes;
      }
    }
    db.exec(`
      UPDATE documents SET duplicate_of = (
        SELECT a.dup_of FROM attachments a WHERE a.ntt_id = documents.ntt_id AND a.parse_status = 'ok' AND a.dup_of IS NOT NULL
          AND a.dup_of <> documents.ntt_id
        ORDER BY a.file_sn LIMIT 1)
      WHERE EXISTS (SELECT 1 FROM attachments a WHERE a.ntt_id = documents.ntt_id AND a.parse_status = 'ok'
                    AND a.dup_of IS NOT NULL AND a.dup_of <> documents.ntt_id)
        AND NOT EXISTS (SELECT 1 FROM attachments a WHERE a.ntt_id = documents.ntt_id AND a.parse_status = 'ok' AND a.dup_of IS NULL)`);
    const kind = db.prepare(`
      SELECT d.ntt_id, d.board, d.title, d.published_at, COALESCE(d.markdown, '') body,
             (SELECT GROUP_CONCAT(a.file_name, char(31)) FROM attachments a WHERE a.ntt_id = d.ntt_id) files,
             COALESCE((SELECT SUM(length(a.markdown)) FROM attachments a WHERE a.ntt_id = d.ntt_id AND a.parse_status = 'ok'), 0) parsed
      FROM documents d WHERE d.board IN ('KIND_MAT', 'KIND_NOTICE') AND d.duplicate_of IS NULL`).all() as
      { ntt_id: number; board: string; title: string; published_at: string; body: string; files: string | null; parsed: number }[];
    const names = (f: string | null) => [...new Set((f ?? "").split("\u001f").filter(Boolean).map((n) => fileStem(n).slice(0, 25)))].sort().join("|");
    const normTitle = (t: string) => t.replace(/[\s\p{P}\p{S}]/gu, "").replace(/(개정)?(안내|통보|게시)$/, "");
    const normBody = (b: string) => b.replace(/\s+/g, "");
    const day = (d: string) => Date.parse(d) / 86_400_000;
    const mats = kind.filter((k) => k.board === "KIND_MAT");
    const notices = kind.filter((k) => k.board === "KIND_NOTICE");
    for (const n of notices) {
      const m = mats.find((m) => Math.abs(day(m.published_at) - day(n.published_at)) <= 1 && (
        (names(m.files) !== "" && names(m.files) === names(n.files))
        || (normTitle(m.title) === normTitle(n.title) && normBody(m.body) !== "" && normBody(m.body) === normBody(n.body))));
      if (!m) continue;
      const [keep, drop] = n.parsed > m.parsed ? [n, m] : [m, n];
      setDocDup.run(keep.ntt_id, drop.ntt_id);
      crossPosts++;
    }
  })();
  const dupDocs = (db.prepare(`SELECT COUNT(*) n FROM documents WHERE duplicate_of IS NOT NULL`).get() as { n: number }).n;
  return { groups, dupAttachments, dupDocs, crossPosts };
}

export const EXCLUDED_DOCS: Readonly<Record<number, string>> = {
  54712: "합병 등 공시 관련 실무 안내서(2021): 합병가액 산정이 시가에서 공정가액으로 바뀌는 자본시장법 개정(2026.12.9. 시행) 전 내용",
  18480: "합병 등 특수공시 관련 실무안내서(2017 작성): 위 안내서의 옛 판, 같은 사유",
};

export function pruneExcluded(db: Database.Database): number {
  let n = 0;
  db.transaction(() => {
    for (const id of Object.keys(EXCLUDED_DOCS).map(Number)) {
      for (const t of ["document_tags", "document_departments", "attachments"]) db.prepare(`DELETE FROM ${t} WHERE ntt_id = ?`).run(id);
      n += db.prepare(`DELETE FROM documents WHERE ntt_id = ?`).run(id).changes;
    }
  })();
  return n;
}

export function rebuildDocsFts(db: Database.Database): number {
  db.exec(`
  CREATE VIRTUAL TABLE IF NOT EXISTS docs_fts USING fts5(
    title, summary, body, ntt_id UNINDEXED, tokenize='trigram'
  );
  DELETE FROM docs_fts;
`);
  const insert = db.prepare(`
  INSERT INTO docs_fts (ntt_id, title, summary, body)
  SELECT d.ntt_id, d.title, COALESCE(d.summary, ''),
         COALESCE((SELECT GROUP_CONCAT(a.markdown, char(10) || char(10))
                   FROM attachments a
                   WHERE a.ntt_id = d.ntt_id AND a.parse_status = 'ok' AND a.dup_of IS NULL), d.markdown, '')
  FROM documents d`);
  const { changes } = insert.run();
  db.exec(`INSERT INTO docs_fts(docs_fts) VALUES('optimize')`);
  return changes;
}

export function openCorpus(path: string = DB_PATH): Database.Database {
  if (!existsSync(path))
    throw new CorpusError(`fss.sqlite 없음: ${path} (FSS_DB_PATH 로 경로 지정)`);
  const db = new Database(path, { readonly: true, fileMustExist: true });
  const fts = db
    .prepare(`SELECT COUNT(*) n FROM sqlite_master WHERE name = 'docs_fts'`)
    .get() as { n: number };
  if (fts.n < 1) {
    db.close();
    throw new CorpusError("FTS 인덱스 없음 — rebuildDocsFts() 로 인덱스를 먼저 만들 것");
  }
  return db;
}
