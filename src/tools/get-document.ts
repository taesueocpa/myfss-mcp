import { z } from "zod";
import { defineTool } from "./spec.js";
import { asText } from "../core/result.js";
import { decorate, type DocRow } from "./doc-shared.js";
import { bestWindow, findTerm } from "../search/rank.js";

export const getDocument = defineTool({
  name: "get_document",
  title: "문서 전문",
  summary: "문서 전문을 반환합니다 — 첨부 HWP를 마크다운으로 변환한 본문.",
  purpose: `- To read and quote a found document — summary·snippet are never quoting grounds.`,
  usage: `1. "그 자료 본문 보여줘" → ntt_id=12345
2. "길어서 잘렸는데 이어서" → ntt_id=12345, offset_chars=60000
3. "실무안내에서 본질가치 대목" → ntt_id=12345, find="본질가치"`,
  response: `- { ntt_id, date, board, source, title, nature, topics, depts, summary, url,
  attachments:[{file_name, ext, parsed}], body_total_chars, offset_chars, truncated, find_hits?, body }
- truncated=true → raise offset_chars to continue. find_hits = offsets of every find hit.
- Unknown id → { error: "ntt_id {n} 없음" }.
- body = "(본문 없음)" when nothing was parsed and no HTML 본문 exists.`,
  rules: `- body = parsed attachments (parsed=true) joined under "## 첨부: {file_name}" heads;
  with no attachment body it falls back to the detail-page HTML body (mostly FSC).
- attachments with parsed=false are NOT in body — disclose the gap, never hide it.
- Continue with offset_chars; raising max_chars grows the whole response.`,
  input: {
    ntt_id: z.number().describe("search_documents/list_recent가 반환한 ntt_id"),
    max_chars: z.number().optional().default(60000).describe("본문 최대 길이(자)"),
    offset_chars: z.number().optional().default(0).describe("본문 시작 오프셋 (긴 문서 이어읽기)"),
    find: z.string().optional().describe("이 말이 처음 나오는 자리로 건너뛴다 (긴 책자에서 대목 찾기, 대소문자 무시). 여러 낱말이 그 꼴대로 없으면 낱말이 가장 몰린 대목으로 간다"),
  },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  handler: async ({ ntt_id, max_chars, offset_chars, find }, { corpus }) => {
    const doc = corpus.prepare(`
      SELECT ntt_id, published_at, title, nature, summary, board, source, source_url, markdown
      FROM documents WHERE ntt_id = ?`).get(ntt_id) as (DocRow & { markdown: string | null }) | undefined;
    if (!doc) return asText({ error: `ntt_id ${ntt_id} 없음` });

    const atts = corpus.prepare(`
      SELECT file_name, ext, parse_status, markdown FROM attachments
      WHERE ntt_id = ? ORDER BY file_sn`).all(ntt_id) as
      { file_name: string; ext: string; parse_status: string | null; markdown: string | null }[];

    const parts = atts
      .filter((a) => a.parse_status === "ok" && a.markdown)
      .map((a) => `## 첨부: ${a.file_name}\n\n${a.markdown}`);
    const full = parts.join("\n\n---\n\n") || (doc.markdown ?? "");
    let hits: number[] | undefined;
    if (find?.trim()) {
      const lower = full.toLowerCase();
      const needle = find.trim().toLowerCase();
      hits = [];
      for (let i = lower.indexOf(needle); i >= 0 && hits.length < 50; i = lower.indexOf(needle, i + needle.length)) hits.push(i);
      const words = [...new Set(needle.split(/\s+/).filter(Boolean))];
      if (!hits.length && words.length >= 2) {
        const pos = words.map((w) => {
          const out: number[] = [];
          for (let i = findTerm(lower, w); i >= 0 && out.length < 50_000; i = findTerm(lower, w, i + w.length)) out.push(i);
          return out;
        });
        const win = bestWindow(pos, words.map(() => 1), 1000, true);
        if (win) hits = [win.start];
      }
      const first = hits.find((i) => i >= offset_chars);
      if (first !== undefined) offset_chars = Math.max(0, first - 400);
    }
    const body = full.slice(offset_chars, offset_chars + max_chars);

    return asText({
      ...decorate(corpus, doc),
      attachments: atts.map((a) => ({ file_name: a.file_name, ext: a.ext, parsed: a.parse_status === "ok" })),
      body_total_chars: full.length,
      offset_chars,
      truncated: offset_chars + max_chars < full.length,
      ...(hits ? { find_hits: hits } : {}),
      body: body || "(본문 없음)",
    });
  },
});
