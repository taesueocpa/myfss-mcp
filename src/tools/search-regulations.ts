import { z } from "zod";
import { defineTool } from "./spec.js";
import { asText } from "../core/result.js";
import { makeSnippet, queryTerms, relevance } from "../search/rank.js";
import { regIndex, resolveReg, searchArticles } from "./reg-index.js";

export const searchRegulations = defineTool({
  name: "search_regulations",
  title: "공시 법규 조문 검색",
  summary: "공시 법규(자본시장법·증권의 발행 및 공시 등에 관한 규정·거래소 공시규정 등)를 조문 단위로 검색합니다.",
  purpose: `- Disclosure duty wording: 자본시장법·시행령·증발공 규정·시행세칙·외부감사법·상법·공정거래법 공시 고시·거래소 공시규정(유가·코스닥·코넥스).
- 해설·사례·작성기준 → search_documents; full article → get_regulation.`,
  usage: `1. "주요사항보고서 제출기한 조문" → query="주요사항보고서 제출"
2. "코스닥 공정공시 대상" → query="공정공시", market="코스닥"
3. "수록 규정 목록" → (no args)`,
  response: `- With query: { total, showing, results:[{reg_id, regulation, article_no, title, path, effective_from, snippet}] }
- Without query: { regulations:[{reg_id, name, short_name, issuer, kind, market, effective_from, articles}] }`,
  rules: `- AND over tokens; snippet marks matches with [ … ] — quote via get_regulation, not snippet.
- effective_from = 수록 판 시행일; check it before citing as 현행.`,
  input: {
    query: z.string().optional().describe("검색어 (공백 구분 AND, 예: '주요사항보고서 제출')"),
    reg: z.string().optional().describe("규정 하나로 좁히기 — reg_id·제명·약칭 (예: '자본시장법', '증발공 규정', 'krx_kosdaq_disc')"),
    market: z.enum(["유가증권", "코스닥", "코넥스"]).optional().describe("거래소 규정 시장 (법령·고시는 제외된다)"),
    limit: z.number().optional().default(10).describe("최대 결과 수"),
    offset: z.number().optional().default(0).describe("페이지네이션 오프셋"),
  },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  handler: async ({ query, reg, market, limit, offset }, { corpus }) => {
    const ix = regIndex(corpus);
    if (!ix.regs.length) return asText({ error: "조문 층(regulations 표)이 없는 코퍼스" });
    let scope = ix.regs;
    if (reg) {
      try { scope = [resolveReg(ix, reg)]; } catch (e) { return asText({ error: (e as Error).message }); }
    }
    if (market) scope = scope.filter((r) => r.market === market);
    if (!query?.trim()) {
      const count = new Map<string, number>();
      for (const e of ix.entries) count.set(e.a.reg_id, (count.get(e.a.reg_id) ?? 0) + 1);
      return asText({
        regulations: scope.map((r) => ({
          reg_id: r.reg_id, name: r.name, short_name: r.short_name, issuer: r.issuer, kind: r.kind, market: r.market,
          effective_from: r.effective_from, articles: count.get(r.reg_id) ?? 0,
        })),
      });
    }
    const q = queryTerms(query);
    const byId = new Map(scope.map((r) => [r.reg_id, r]));
    const { hits, stats } = searchArticles(ix, q, relevance, new Set(byId.keys()));
    const results = hits.slice(offset, offset + limit).map(({ a, from }) => {
      const r = byId.get(a.reg_id)!;
      return {
        reg_id: a.reg_id,
        regulation: r.short_name ?? r.name,
        article_no: a.article_no,
        title: a.title,
        path: a.path,
        effective_from: r.effective_from,
        snippet: makeSnippet(a.text, q, stats, "[", "]", 30, 90, from) ?? makeSnippet(a.title ?? "", q, stats),
      };
    });
    return asText({ total: hits.length, showing: results.length, offset, results });
  },
});
