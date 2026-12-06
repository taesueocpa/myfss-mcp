# MyFSS MCP

Full-text search over the accounting and disclosure supervision documents published by Korea's Financial Supervisory Service (FSS) and Financial Services Commission (FSC), served as a remote [MCP](https://modelcontextprotocol.io) server for accounting professionals.

The corpus covers twenty boards from 2010 onward, including the corporate disclosure boards (기업공시서식 작성기준 and its revisions, 기업공시 실무안내, 공시유의사항, 공시 FAQ, 공시조사결과제재), the DART corporate disclosure guide pages, and Korea Exchange (KRX) disclosure materials, regulation notices and value-up guidance. It also covers supervisory guidance (감독지침), audit review findings (심사·감리 지적사례), enforcement results (회계감리결과제재), model note disclosures (주석공시 모범사례), accounting supervision trends, external audit materials, the external audit FAQ (외부감사 FAQ), ICFR (내부회계관리제도) materials, education materials, FSS press releases, FSC press releases (the accounting teams and the Fair Market Division, 공정시장과), and manually registered documents. Attachments (HWP, HWPX, PDF) are converted to Markdown so the body of each document is searchable and quotable, and every document carries a topic set, a document nature, and a two-sentence summary. Documents that are re-issued in new editions are grouped so that searches return the current edition by default, and the same file posted on several boards is indexed once.

A second layer holds disclosure regulations article by article: the Financial Investment Services and Capital Markets Act (자본시장법) with its decree and rule, the FSC Regulation on Securities Issuance and Disclosure (증권의 발행 및 공시 등에 관한 규정) and its FSS enforcement rule, the External Audit Act and regulation, the Commercial Act and decree, the Fair Trade Act disclosure provisions and FTC notices, the Capital Market Investigation Regulation, and the Korea Exchange disclosure, listing, business and market surveillance regulations for KOSPI, KOSDAQ and KONEX. Each article carries the effective date of the edition it was collected from.

- Endpoint: `https://myfss.eocpa.kr/mcp` (Streamable HTTP, stateless)
- Protocol: MCP revision `2026-07-28` (per-request metadata, `server/discover`, no handshake) and `2025-11-25` and earlier (`initialize`) are both served on that one endpoint
- Credential: an eocpa token from [eocpa.kr/token](https://eocpa.kr/token)
- Nothing to install: register the URL in claude.ai, Claude Desktop, Claude Code, Cursor, or any Streamable HTTP client
- Landing page (Korean): [eocpa.kr/myfss](https://eocpa.kr/myfss)

## Why

What the regulator checks is written down: in review findings, in guidance, in the model disclosures it publishes. Those documents live as HWP attachments on a dozen bulletin boards and are not indexed anywhere a model can reach. This server makes them one searchable corpus with the attachment body included, so an answer about, say, convertible bond call options can cite the actual guidance paragraph and the actual enforcement case rather than a summary of them.

## Tools

| Tool | Input | Returns |
|---|---|---|
| `search_documents` | `query?`, `topics?`, `nature?`, `board?`, `source?`, `dept?`, `date_from?`, `date_to?`, `limit?`, `offset?` | Document hits with summary, topics, departments, URL, and a snippet when a query matched; `total` for pagination |
| `get_document` | `ntt_id`, `max_chars?`, `offset_chars?` | Document metadata plus the attachment body as Markdown, paged with `offset_chars` |
| `list_recent` | `limit?`, `board?` | Latest documents by publication date |
| `list_tags` | — | The vocabulary that filters accept: topics, natures, boards (key and label), top departments |
| `search_regulations` | `query?`, `reg?`, `market?`, `limit?`, `offset?` | Regulation articles that contain every query token, with the article number, title, chapter path, effective date and a snippet; without a query, the list of collected regulations |
| `get_regulation` | `reg`, `article?`, `context?`, `max_chars?`, `offset?`, `limit?` | The article text (with neighbouring articles on request) and the regulation edition; without an article, the table of contents |

Every tool is read-only, idempotent, and local (SQLite + FTS5). No external call is made while serving a request.

### Search behavior

- Every query token must appear in the title, summary or body (AND, matched as a substring, so two-character terms like 리스 work). Look-alike words are not counted as a match: 리스 does not match inside 리스크 (risk) or 체크리스트 (checklist), 감사 not inside 감사합니다, 공시 not inside 공시지가.
- Results are ranked by a BM25-style relevance over all tokens: title hits and adjacent phrases (리스변경 / 리스 변경) rank higher, ties go to the newer document. Document text is held in memory as UTF-8 buffers for this (loaded at boot). Snippets appear for every query that matched, short-token queries included.
- Filters without a query sweep a topic in publication-date order and return no snippet.
- `board` is asymmetric by design: the parameter takes an English key (`sanction_case`), the response shows the Korean label (`심사·감리 지적사례`). `list_tags` returns both.
- `summary` and `snippet` are for orientation. Quote `get_document`'s `body`.

## Using the server

### 1. Get a credential

Request an eocpa token at [eocpa.kr/token](https://eocpa.kr/token). Tool calls require it; discovery (`initialize`, `tools/list`, `ping`) works without one, so connector onboarding never fails on authentication.

### 2. Connect

The credential can travel in any of these slots; the server treats them identically:

| Slot | Example |
|---|---|
| Query string | `https://myfss.eocpa.kr/mcp?key=<token>` |
| Custom header | `x-eocpa-token: <token>` (also accepted: `x-api-key`) |
| Bearer | `Authorization: Bearer <token>` |

**claude.ai (web)** — the custom connector dialog takes a URL only, so put the token in the query string:

```
https://myfss.eocpa.kr/mcp?key=<token>
```

**Claude Desktop / Claude Code** — bridge with `mcp-remote` so the token stays in a header:

```json
{
  "mcpServers": {
    "myfss": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "https://myfss.eocpa.kr/mcp", "--header", "x-eocpa-token:${EOCPA_TOKEN}"],
      "env": { "EOCPA_TOKEN": "<token>" }
    }
  }
}
```

**Clients with a header field** (Cursor and others) — enter the endpoint and the `x-eocpa-token` header directly.

A Claude Code plugin manifest is included at [.claude-plugin/plugin.json](.claude-plugin/plugin.json), and [server.json](server.json) is the manifest for the official MCP Registry.

### 3. Check

```bash
curl https://myfss.eocpa.kr/health

curl -X POST https://myfss.eocpa.kr/mcp \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -H "x-eocpa-token: <token>" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}'
```

A tool call without a credential returns `401`; a credential that is present but rejected returns `403` with a message that says so.

### PlayMCP channel

`https://myfss.eocpa.kr/mcp/playmcp` is the same server behind the same authentication, with the response contract the PlayMCP platform requires: every tool result stays within 24,000 characters. On this channel `get_document` defaults to `max_chars=18000` (the schema advertises that default; pass `max_chars` explicitly to override, and page with `offset_chars`). Results that would still exceed the budget are structurally truncated and flagged with `playmcp_truncated: true`, a `playmcp_truncation_note`, and `playmcp_text_truncated` on any object whose text was cut. The standard `/mcp` endpoint never truncates and keeps the 60,000-character default.

## Data and terms of use

The corpus (`data/fss.sqlite`) is **not** part of this repository. The source documents are publications of the FSS and the FSC; the Markdown bodies, topic tags, and summaries are derived from them. The hosted server is offered for reference by accounting practitioners; check the publishing agency's terms before redistributing document text.

## Development

Requires Node.js 22+.

```bash
git clone https://github.com/taesueocpa/myfss-mcp.git
cd myfss-mcp
npm install
npm run build
```

This repository holds the tools, the search code and a stdio entry point; the hosted service is not part of it. Running locally needs a corpus at `data/fss.sqlite` (schema in `src/store/fss-db.ts`; another path can be set with `FSS_DB_PATH`), which this repository does not ship. With one in place:

```bash
npm start         # stdio transport
```

Layout:

```
src/main.ts          entry point (stdio)
src/tools/           tool registry and tool implementations
src/server/          server assembly and stdio transport
src/store/           SQLite schema, FTS definition
src/search/          query tokenizer and relevance ranking (pure functions)
```

## Links

- Service page (Korean): [eocpa.kr/myfss](https://eocpa.kr/myfss)
- Companion MCP services — one eocpa token works for all three:
  - [MyDART MCP](https://github.com/taesueocpa/mydart-mcp) — Korean OpenDART disclosures, financial statements and audit reports (KAM, going concern, ICFR)
  - [MyKIFRS MCP](https://github.com/taesueocpa/mykifrs-mcp) — Korean accounting standards and authoritative Q&A
- [eocpa.kr](https://eocpa.kr) — hub and token issuance
