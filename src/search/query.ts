import { MAX_TERMS } from "./rank.js";

export function splitQuery(query: string): { match: string; short: string[] } {
  const seen = new Set<string>();
  const tokens = query.trim().split(/\s+/).filter((t) => t && !seen.has(t.toLowerCase()) && seen.add(t.toLowerCase())).slice(0, MAX_TERMS);
  const long = tokens.filter((t) => [...t].length >= 3);
  const short = tokens.filter((t) => [...t].length < 3);
  const match = long.map((t) => `"${t.replace(/"/g, '""')}"`).join(" AND ");
  return { match, short };
}
