import type { ToolSpec } from "./spec.js";
import { searchDocuments } from "./search-documents.js";
import { getDocument } from "./get-document.js";
import { listRecent } from "./list-recent.js";
import { listTags } from "./list-tags.js";
import { searchRegulations } from "./search-regulations.js";
import { getRegulation } from "./get-regulation.js";

export const TOOLS: ReadonlyArray<ToolSpec<any>> = [
  searchDocuments,
  getDocument,
  listRecent,
  listTags,
  searchRegulations,
  getRegulation,
];
