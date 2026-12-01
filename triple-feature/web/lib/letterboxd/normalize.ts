/** Same normalization as analysis/letterboxd.py norm_title, so titles match the catalog the same way. */
export function normTitle(s: string): string {
  let t = String(s ?? "")
    .normalize("NFKD")
    .replace(/[^\x00-\x7F]/g, "")
    .toLowerCase()
    .replaceAll("&", " and ");
  t = t.replace(/[^a-z0-9 ]+/g, " ").trim();
  t = t.replace(/^(the|a|an) /, "");
  return t.replace(/\s+/g, " ").trim();
}
