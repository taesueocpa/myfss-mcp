import { z } from "zod";
import { defineTool } from "./spec.js";
import { asText } from "../core/result.js";
import { articleKeys, regIndex, resolveReg, type RegArticle } from "./reg-index.js";

export const getRegulation = defineTool({
  name: "get_regulation",
  title: "공시 법규 조문 원문",
  summary: "공시 법규의 조문 원문을 반환합니다 — 조 번호를 주면 그 조, 없으면 목차.",
  purpose: `- To read and quote a regulation article found by search_regulations (or known by number).`,
  usage: `1. "자본시장법 제161조" → reg="자본시장법", article="제161조"
2. "증발공 규정 4-4조와 앞뒤 조" → reg="증발공 규정", article="4-4", context=1
3. "코스닥 공시규정 목차" → reg="코스닥시장 공시규정"`,
  response: `- Article: { regulation:{reg_id, name, issuer, kind, market, version_note, effective_from, source_url},
  articles:[{article_no, title, path, text}], truncated }
- No article: { regulation, toc:[{article_no, title, path}], total, offset }`,
  rules: `- text is the 수록 판 (version_note·effective_from); 시행 예정 개정은 반영되지 않았을 수 있다.
- article accepts "제161조", "161", "161조의2", "4-4"; 거래소 규정 편별 번호는 "2편:1".`,
  input: {
    reg: z.string().describe("규정 — reg_id·제명·약칭 (예: '자본시장법', '증발공 규정', 'krx_kospi_disc')"),
    article: z.string().optional().describe("조 번호 (예: '제161조', '161의2', '4-4') — 없으면 목차"),
    context: z.number().int().min(0).max(3).optional().default(0).describe("앞뒤로 함께 줄 조 수"),
    max_chars: z.number().optional().default(30000).describe("조문 본문 합계 최대 길이(자)"),
    offset: z.number().optional().default(0).describe("목차 시작 위치"),
    limit: z.number().optional().default(300).describe("목차 최대 항목 수"),
  },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  handler: async ({ reg, article, context, max_chars, offset, limit }, { corpus }) => {
    const ix = regIndex(corpus);
    if (!ix.regs.length) return asText({ error: "조문 층(regulations 표)이 없는 코퍼스" });
    let r;
    try { r = resolveReg(ix, reg); } catch (e) { return asText({ error: (e as Error).message }); }
    const all = ix.entries.filter((e) => e.a.reg_id === r.reg_id).map((e) => e.a);
    const regulation = {
      reg_id: r.reg_id, name: r.name, issuer: r.issuer, kind: r.kind, market: r.market,
      version_note: r.version_note, effective_from: r.effective_from, source_url: r.source_url,
    };
    if (!article) {
      const toc = all.slice(offset, offset + limit).map((a) => ({ article_no: a.article_no, title: a.title, path: a.path }));
      return asText({ regulation, toc, total: all.length, offset });
    }
    const keys = articleKeys(article);
    let at = -1;
    for (const k of keys) {
      at = all.findIndex((a) => a.article_key === k);
      if (at >= 0) break;
    }
    if (at < 0) {
      const near = all.filter((a) => keys.some((k) => a.article_key.endsWith(`:${k}`))).map((a) => a.article_key);
      return asText({
        error: `${r.short_name ?? r.name} 에 ${article} 없음${near.length ? ` — 편별 번호 후보: ${near.join(", ")}` : ""}`,
      });
    }
    const pick: RegArticle[] = all.slice(Math.max(0, at - context), Math.min(all.length, at + context + 1));
    let budget = max_chars;
    let truncated = false;
    const articles = pick.map((a) => {
      const text = a.text.length > budget ? a.text.slice(0, Math.max(0, budget)) : a.text;
      if (text.length < a.text.length) truncated = true;
      budget -= text.length;
      return { article_no: a.article_no, title: a.title, path: a.path, text };
    });
    return asText({ regulation, articles, truncated });
  },
});
