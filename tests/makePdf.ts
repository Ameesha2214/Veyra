import PDFDocument from "pdfkit";
/** A made-up statement in the layout of HDFC Bank's account statement PDF. No real data. */
export type Raw = { d: string; n: string[]; ref: string; out?: number; in?: number };
export const RAW: Raw[] = [
  { d: "01/11/26", n: ["NEFT CR-CITI0000001-ACME SOFTWARE PVT LTD-", "SALARY NOV"], ref: "CITIN26000012345", in: 60000 },
  { d: "02/11/26", n: ["UPI-RAMESH KUMAR-RAMESHK@OKSBI-SBIN0001234-", "630612345001-RENT"], ref: "0000630612345001", out: 18000 },
  { d: "03/11/26", n: ["UPI-SWIGGY-SWIGGY@YBL-YESB0YBLUPI-63071234", "5002-ORDER"], ref: "0000630712345002", out: 412.5 },
  { d: "04/11/26", n: ["ATW-416021XXXXXX1234-S1ANBG12-BANGALORE"], ref: "0000000000004321", out: 5000 },
  { d: "05/11/26", n: ["POS 416021XXXXXX1234 BIGBASKET POS DEBIT"], ref: "0000630912345003", out: 1240 },
  { d: "05/11/26", n: ["UPI-CHAI POINT-CHAI@YBL-YESB0YBLUPI-630912345010-UPI"], ref: "0000630912345010", out: 40 },
  { d: "05/11/26", n: ["UPI-CHAI POINT-CHAI@YBL-YESB0YBLUPI-630912345011-UPI"], ref: "0000630912345011", out: 40 },
  { d: "10/11/26", n: ["ACH D- BAJAJ FINANCE LTD-P400ABC"], ref: "0000001234567890", out: 2500 },
  { d: "12/11/26", n: ["UPI-SWIGGY-SWIGGY@YBL-YESB0YBLUPI-631612345004-REFUND"], ref: "0000631612345004", in: 412.5 },
  { d: "15/11/26", n: ["IB BILLPAY DR-HDFC4K-416021XXXXXX9876"], ref: "IB15111234567890", out: 7000 },
  { d: "20/11/26", n: ["UPI-SHARMA STORES-SHARMA@PAYTM-PYTM0123456-632412345005-UPI"], ref: "0000632412345005", out: 650 },
];
export function makePdf(rows = RAW, opts: { password?: string; opening?: number; summary?: boolean; from?: string; to?: string } = {}): Promise<Buffer> {
  const { opening = 10000, summary = true, from = "01/11/2026", to = "30/11/2026" } = opts;
  return new Promise((res) => {
    const doc = new PDFDocument({ size: "A4", margin: 0, userPassword: opts.password, pdfVersion: "1.7" });
    const parts: Buffer[] = [];
    doc.on("data", (b) => parts.push(b)).on("end", () => res(Buffer.concat(parts)));
    const m = (n: number) => n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const t = (s: string, x: number, y: number) => doc.text(s, x, y, { lineBreak: false });
    const r = (s: string, right: number, y: number) => t(s, right - doc.widthOfString(s), y);
    const head = () => {
      doc.fontSize(8); t("HDFC BANK LIMITED", 30, 30); t("MS. ANANYA R SHARMA", 30, 60); t("Account No : 50100123456789", 330, 60); t(`Statement From : ${from} To : ${to}`, 30, 90);
      t("Date", 32, 120); t("Narration", 70, 120); t("Chq./Ref.No.", 280, 120); t("Value Dt", 355, 120); r("Withdrawal Amt.", 455, 120); r("Deposit Amt.", 515, 120); r("Closing Balance", 580, 120);
    };
    head();
    let y = 136, bal = opening, dr = 0, cr = 0;
    rows.forEach((x, i) => {
      if (i === 7) { t("Page No .: 1", 500, 800); doc.addPage(); head(); y = 136; }
      bal += (x.in ?? 0) - (x.out ?? 0); dr += x.out ?? 0; cr += x.in ?? 0;
      t(x.d, 32, y); t(x.n[0], 70, y); t(x.ref, 280, y); t(x.d, 355, y);
      if (x.out) r(m(x.out), 455, y); else r(m(x.in!), 515, y);
      r(m(bal), 580, y); y += 10;
      for (const extra of x.n.slice(1)) { t(extra, 70, y); y += 10; }
      y += 4;
    });
    if (summary) {
      t("STATEMENT SUMMARY :-", 30, y + 20); t("Opening Balance", 30, y + 32); t("Dr Count", 130, y + 32); t("Cr Count", 190, y + 32); t("Debits", 270, y + 32); t("Credits", 350, y + 32); t("Closing Bal", 450, y + 32);
      t(m(opening), 30, y + 44); t(String(rows.filter((x) => x.out).length), 130, y + 44); t(String(rows.filter((x) => x.in).length), 190, y + 44); t(m(dr), 270, y + 44); t(m(cr), 350, y + 44); t(m(bal), 450, y + 44);
    }
    t("*Closing balance includes funds earmarked for hold and uncleared funds", 30, 790);
    doc.end();
  });
}
