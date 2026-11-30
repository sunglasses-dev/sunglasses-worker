// A part of the recorded pages (scan_corpus_pages.json) is kept in a folder outside this repository. The local parity
// step and the deploy kit name that folder in SG_LOCAL_PAGE_ROWS and the same tests then read its rows too; the public
// run does not set it and reads the rest. A folder that is named but holds no file is an error, never a skip.
import fs from "node:fs";
import path from "node:path";

export const LOCAL_PAGE_ROWS = process.env.SG_LOCAL_PAGE_ROWS || "";

export function withLocalPageRows(rows) {
  if (!LOCAL_PAGE_ROWS) return rows;
  const file = path.join(LOCAL_PAGE_ROWS, "scan_corpus_pages_local.json");
  if (!fs.existsSync(file)) throw new Error(`SG_LOCAL_PAGE_ROWS names ${LOCAL_PAGE_ROWS} but ${file} is not there`);
  return [...rows, ...JSON.parse(fs.readFileSync(file, "utf8")).rows];
}
