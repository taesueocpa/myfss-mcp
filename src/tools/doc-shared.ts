import type Database from "better-sqlite3";
import { EDITION_RULES } from "../store/fss-db.js";

export const BOARD_LABEL: Record<string, string> = {
  B0000188: "보도자료",
  B0000127: "감독지침",
  B0000128: "주석공시 모범사례",
  B0000154: "회계감독 동향자료",
  B0000140: "외부감사 업무자료",
  B0000419: "외부감사 FAQ",
  B0000155: "내부회계관리제도",
  B0000152: "교육자료",
  B0000135: "심사·감리 지적사례",
  ACCNUT02: "회계감리결과제재",
  no010101: "금융위 보도자료",
  B0000145: "기업공시제도일반",
  B0000146: "공시유의사항",
  B0000147: "공시 FAQ",
  KIND_MAT: "거래소 공시 자료실",
  KIND_NOTICE: "거래소 제도공지",
  KIND_VALUEUP: "거래소 밸류업 자료실",
  B0000161: "공시조사결과제재",
  DART_GUIDE: "DART 기업공시 길라잡이",
  MANUAL: "수동등록",
};
export const BOARD_KEY: Record<string, string> = {
  press: "B0000188",
  guidance: "B0000127",
  modelnotes: "B0000128",
  trend: "B0000154",
  extaudit: "B0000140",
  auditfaq: "B0000419",
  icfr: "B0000155",
  education: "B0000152",
  sanction_case: "B0000135",
  sanction_corp: "ACCNUT02",
  fsc_press: "no010101",
  disc_general: "B0000145",
  disc_caution: "B0000146",
  disc_faq: "B0000147",
  kind_mat: "KIND_MAT",
  kind_notice: "KIND_NOTICE",
  kind_valueup: "KIND_VALUEUP",
  disc_sanction: "B0000161",
  dart_guide: "DART_GUIDE",
  manual: "MANUAL",
};

export const BOARD_PARAM_VALUES = [
  "press", "guidance", "modelnotes", "manual", "trend", "extaudit", "auditfaq", "icfr",
  "education", "sanction_case", "sanction_corp", "fsc_press", "disc_general", "disc_caution", "disc_faq", "kind_mat", "kind_notice", "kind_valueup", "disc_sanction", "dart_guide",
] as const;

export interface DocRow {
  ntt_id: number;
  published_at: string;
  title: string;
  nature: string | null;
  summary: string | null;
  board: string;
  source: string;
  source_url: string;
  snippet?: string;
}

export function supersededIds(db: Database.Database): Set<number> {
  return new Set(db.prepare(`SELECT ntt_id FROM documents WHERE is_current = 0`).pluck().all() as number[]);
}

export function duplicateMap(db: Database.Database): Map<number, number> {
  const rows = db.prepare(`SELECT ntt_id, duplicate_of FROM documents WHERE duplicate_of IS NOT NULL`).all() as
    { ntt_id: number; duplicate_of: number }[];
  return new Map(rows.map((r) => [r.ntt_id, r.duplicate_of]));
}

export function decorate(db: Database.Database, r: DocRow) {
  const topics = db.prepare(`
    SELECT GROUP_CONCAT(t.name, ', ') s FROM document_tags dt
    JOIN tags t ON t.tag_id = dt.tag_id WHERE dt.ntt_id = ?`).get(r.ntt_id) as { s: string | null };
  const depts = db.prepare(`
    SELECT GROUP_CONCAT(dep.name, ' / ') s FROM document_departments dd
    JOIN departments dep ON dep.dept_id = dd.dept_id WHERE dd.ntt_id = ?`).get(r.ntt_id) as { s: string | null };
  const ed = db.prepare(`SELECT edition_group g, is_current c, duplicate_of dup FROM documents WHERE ntt_id = ?`).get(r.ntt_id) as
    { g: string | null; c: number | null; dup: number | null } | undefined;
  const edition = ed?.g
    ? {
        group: ed.g,
        current: ed.c === 1,
        ...(ed.c === 1
          ? {}
          : ((rule) => rule?.supersededBy
              ? { superseded_by_regs: [...rule.supersededBy] }
              : {
                  current_ntt_ids: db.prepare(`SELECT ntt_id FROM documents WHERE edition_group = ? AND is_current = 1`)
                    .pluck().all(ed.g) as number[],
                })(EDITION_RULES.find((r) => r.group === ed.g))),
      }
    : undefined;
  return {
    ntt_id: r.ntt_id,
    date: r.published_at,
    board: BOARD_LABEL[r.board] ?? r.board,
    source: r.source,
    title: r.title,
    nature: r.nature,
    topics: topics.s,
    depts: depts.s,
    summary: r.summary,
    url: r.source_url,
    ...(edition ? { edition } : {}),
    ...(ed?.dup ? { duplicate_of: ed.dup } : {}),
    ...(r.snippet ? { snippet: r.snippet } : {}),
  };
}
