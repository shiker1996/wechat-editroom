const fileName = (value) => String(value || "").replace(/[?#].*$/, "").replaceAll("\\", "/").split("/").pop() || "";

// Resolve an <img src> from exported typeset HTML to an image workspace item.
// CDN URLs keep their existing exact-url behavior; local-only images match by
// the file name stored in localPath so DOCX export also works before upload.
export function findDocxImageItem(items, src) {
  if (!Array.isArray(items) || !src) return null;
  const original = String(src);
  const candidates = [original];
  try {
    const decoded = decodeURIComponent(original);
    if (decoded !== original) candidates.push(decoded);
  } catch {}
  for (const candidate of candidates) {
    const byUrl = items.find((item) => item?.url && item?.localPath && item.url === candidate);
    if (byUrl) return byUrl;
  }
  for (const candidate of candidates) {
    if (/^(?:[a-z][a-z\d+.-]*:)?\/\//i.test(candidate)) continue;
    const name = fileName(candidate);
    if (!name) continue;
    const byLocalName = items.find((item) => item?.localPath && fileName(item.localPath) === name);
    if (byLocalName) return byLocalName;
  }
  return null;
}
