// KID-2642: a minimal, dependency-free PDF writer for the owner profit view
// export. The repo has no PDF library and the plan asks for a PDF profit
// export for the accountant; a simple paginated text document (Helvetica,
// A4) covers it without adding a dependency or a bundle-size tax.
//
// Scope: English/Latin text + numbers (the export renders a labeled table of
// amounts). Non-Latin characters are transliterated to "?" — the on-screen
// view and the CSV/Excel exports carry the full localized text.

export type PdfLine = {
  text: string;
  bold?: boolean;
  size?: number;
  gapBefore?: number;
};

const PAGE_WIDTH = 595;
const PAGE_HEIGHT = 842;
const MARGIN = 48;
const BOTTOM = 56;

function pdfEscape(text: string): string {
  return text
    .replace(/\\/g, "\\\\")
    .replace(/\(/g, "\\(")
    .replace(/\)/g, "\\)")
    // WinAnsi approximation: keep ASCII, drop everything else.
    .replace(/[^\x20-\x7E]/g, "?");
}

function wrapText(text: string, size: number): string[] {
  const maxChars = Math.floor((PAGE_WIDTH - MARGIN * 2) / (size * 0.5));
  if (text.length <= maxChars) return [text];
  const out: string[] = [];
  let rest = text;
  while (rest.length > maxChars) {
    let cut = rest.lastIndexOf(" ", maxChars);
    if (cut < Math.floor(maxChars * 0.6)) cut = maxChars;
    out.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut).trimStart();
  }
  if (rest) out.push(rest);
  return out;
}

/** Renders the lines into one multi-page PDF buffer. */
export function renderSimplePdf(lines: PdfLine[]): Buffer {
  const pages: string[][] = [];
  let current: string[] = [];
  let y = PAGE_HEIGHT - MARGIN;

  const pushPageBreak = () => {
    pages.push(current);
    current = [];
    y = PAGE_HEIGHT - MARGIN;
  };

  for (const line of lines) {
    const size = line.size ?? 10;
    const lineHeight = size * 1.5 + (line.gapBefore ?? 0);
    for (const part of wrapText(line.text, size)) {
      if (y - lineHeight < BOTTOM) pushPageBreak();
      y -= lineHeight;
      const font = line.bold ? "/F2" : "/F1";
      current.push(
        `BT ${font} ${size} Tf ${MARGIN} ${y.toFixed(1)} Td (${pdfEscape(part)}) Tj ET`
      );
    }
  }
  pages.push(current);

  // Objects: 1 catalog, 2 pages, 3..(2+n) page+content pairs, fonts last.
  const contents = pages.map((ops, i) => ({
    pageObj: 3 + i * 2,
    contentObj: 4 + i * 2,
    stream: ops.join("\n"),
  }));
  const totalObjects = 2 + contents.length * 2 + 2;
  const kids = contents.map((c) => `${c.pageObj} 0 R`).join(" ");

  const objects: string[] = [];
  objects[1] = "<< /Type /Catalog /Pages 2 0 R >>";
  objects[2] = `<< /Type /Pages /Kids [${kids}] /Count ${contents.length} >>`;
  for (const c of contents) {
    objects[c.pageObj] =
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_WIDTH} ${PAGE_HEIGHT}] ` +
      `/Resources << /Font << /F1 ${totalObjects - 1} 0 R /F2 ${totalObjects} 0 R >> >> ` +
      `/Contents ${c.contentObj} 0 R >>`;
    objects[c.contentObj] = `<< /Length ${c.stream.length} >>\nstream\n${c.stream}\nendstream`;
  }
  objects[totalObjects - 1] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>";
  objects[totalObjects] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>";

  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [];
  for (let i = 1; i <= totalObjects; i++) {
    offsets[i] = pdf.length;
    pdf += `${i} 0 obj\n${objects[i]}\nendobj\n`;
  }
  const xrefStart = pdf.length;
  pdf += `xref\n0 ${totalObjects + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= totalObjects; i++) {
    pdf += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${totalObjects + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
  return Buffer.from(pdf, "latin1");
}
