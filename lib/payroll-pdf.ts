// KID-2643: payslip PDF + payment list CSV, hand-rolled like lib/xlsx-write.ts
// hand-rolls xlsx — the payslip is one fixed-shape page of Helvetica text, so
// writing the tiny PDF object graph directly keeps the bundle free of a PDF
// library (no new dependency is allowed). All text is sanitized to printable
// ASCII, which makes byte offsets equal string lengths and the xref table
// trivial to build correctly.
//
// The CSV follows RFC4180: fields quoted, inner quotes doubled, CRLF rows.

export type PayslipData = {
  centerName: string;
  month: string;
  currency: string;
  staffName: string;
  branchName: string;
  salaryType: string;
  basePay: number;
  allowances: number;
  overtimePay: number;
  absenceDeduction: number;
  lateDeduction: number;
  unpaidLeaveDeduction: number;
  bonus: number;
  penalty: number;
  advanceDeduction: number;
  adjustment: number;
  gross: number;
  net: number;
};

function ascii(value: string): string {
  return String(value ?? "")
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, "-")
    .replace(/[^\x20-\x7E]/g, "?");
}

function pdfString(value: string): string {
  return `(${ascii(value)
    .replace(/\\/g, "\\\\")
    .replace(/\(/g, "\\(")
    .replace(/\)/g, "\\)")})`;
}

function money(currency: string, amount: number): string {
  return `${String(currency ?? "").trim()} ${Number(amount ?? 0).toFixed(2)}`;
}

function draw(x: number, y: number, size: number, text: string, bold = false): string {
  return `BT /${bold ? "F2" : "F1"} ${size} Tf 1 0 0 1 ${x} ${y} Tm ${pdfString(text)} Tj ET`;
}

// Single A4 page, top-down rows; amounts always rendered with the run currency
// so the net value is findable as plain text in the raw bytes.
export function payslipPdf(data: PayslipData): Uint8Array {
  const currency = String(data?.currency ?? "");
  const parts: string[] = [];
  let y = 800;
  const row = (text: string, size = 10, bold = false, gap = 16) => {
    parts.push(draw(40, y, size, text, bold));
    y -= gap;
  };

  row(String(data?.centerName ?? ""), 14, true, 22);
  row(`Payslip ${String(data?.month ?? "")}`, 12, true, 24);
  row(`Staff: ${String(data?.staffName ?? "")}`);
  row(`Branch: ${String(data?.branchName ?? "")}`);
  row(`Salary type: ${String(data?.salaryType ?? "")}`);
  y -= 8;
  row("Earnings", 10, true);
  row(`Base pay: ${money(currency, data?.basePay ?? 0)}`);
  row(`Allowances: ${money(currency, data?.allowances ?? 0)}`);
  row(`Overtime pay: ${money(currency, data?.overtimePay ?? 0)}`);
  row(`Bonus: ${money(currency, data?.bonus ?? 0)}`);
  row(`Adjustment: ${money(currency, data?.adjustment ?? 0)}`);
  y -= 8;
  row("Deductions", 10, true);
  row(`Absence deduction: ${money(currency, data?.absenceDeduction ?? 0)}`);
  row(`Late deduction: ${money(currency, data?.lateDeduction ?? 0)}`);
  row(`Unpaid leave deduction: ${money(currency, data?.unpaidLeaveDeduction ?? 0)}`);
  row(`Penalty: ${money(currency, data?.penalty ?? 0)}`);
  row(`Advance deduction: ${money(currency, data?.advanceDeduction ?? 0)}`);
  y -= 8;
  row(`Gross: ${money(currency, data?.gross ?? 0)}`, 11, true);
  row(`Net pay: ${money(currency, data?.net ?? 0)}`, 12, true, 40);
  parts.push(draw(40, 50, 8, "Payroll worksheet - not a tax or statutory document."));
  const content = parts.join("\n");

  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>",
    `<< /Length ${content.length + 1} >>\nstream\n${content}\nendstream`,
  ];
  const header = "%PDF-1.4\n";
  let body = "";
  const offsets: number[] = [];
  objects.forEach((obj, index) => {
    offsets.push(header.length + body.length);
    body += `${index + 1} 0 obj\n${obj}\nendobj\n`;
  });
  const xrefStart = header.length + body.length;
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) {
    xref += `${String(offset).padStart(10, "0")} 00000 n \n`;
  }
  xref += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
  return new TextEncoder().encode(header + body + xref);
}

export type PaymentListLine = {
  staff: string;
  branch: string;
  month: string;
  salaryType: string;
  gross: number;
  deductions: number;
  net: number;
  paid: boolean;
  paidAt?: string | null;
  paymentRef?: string | null;
};

export type PaymentListMeta = {
  centerName?: string | null;
};

function csvField(value: unknown): string {
  return `"${String(value ?? "").replace(/"/g, '""')}"`;
}

function csvMoney(amount: unknown): string {
  return Number(amount ?? 0).toFixed(2);
}

export function paymentListCsv(lines: PaymentListLine[], meta?: PaymentListMeta | null): string {
  const rows: unknown[][] = [
    ["staff", "branch", "month", "salary type", "gross", "total deductions", "net", "paid", "paid at", "payment ref"],
  ];
  const centerName = String(meta?.centerName ?? "").trim();
  if (centerName) rows.push(["center", centerName]);
  for (const line of lines ?? []) {
    rows.push([
      line.staff,
      line.branch,
      line.month,
      line.salaryType,
      csvMoney(line.gross),
      csvMoney(line.deductions),
      csvMoney(line.net),
      line.paid ? "yes" : "no",
      line.paidAt ?? "",
      line.paymentRef ?? "",
    ]);
  }
  return rows.map((row) => row.map(csvField).join(",")).join("\r\n");
}
