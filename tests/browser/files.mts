/** Makes the invented statements the browser checks upload. Run: node tests/browser/files.mts <folder> */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makePdf } from "../makePdf.ts";
const out = process.argv[2]; mkdirSync(out, { recursive: true });
const rows = (list: [string, string, number, number?][], m: string) => list.map(([d, n, o, i], k) => ({ d: `${d}/${m}/26`, n: [n], ref: `0000${m}00000${10000 + k}`, out: o || undefined, in: i }));
const dec = rows([["01", "NEFT CR-CITI0000001-ACME SOFTWARE-SALARY", 0, 60000], ["02", "UPI-RAMESH KUMAR-RK@OKSBI-RENT", 18000], ["04", "POS 416021XXXXXX1234 BIGBASKET POS DEBIT", 3100], ["09", "ATW-416021XXXXXX1234-S1ANBG12-BLR", 3000], ["12", "UPI-SWIGGY-S@YBL-ORDER", 1200], ["15", "UPI-ZZYX TRADERS-Z@YBL-UPI", 480]], "12");
const nov = rows([["02", "UPI-RAMESH KUMAR-RK@OKSBI-RENT", 18000], ["06", "UPI-SWIGGY-S@YBL-ORDER", 900]], "11");
writeFileSync(join(out, "dec.pdf"), await makePdf(dec, { opening: 20000, from: "01/12/2026", to: "28/12/2026" }));
writeFileSync(join(out, "nov-part.pdf"), await makePdf(nov, { opening: 50000, from: "01/11/2026", to: "10/11/2026" }));
writeFileSync(join(out, "locked.pdf"), await makePdf(dec, { opening: 20000, from: "01/12/2026", to: "28/12/2026", password: "open-sesame" }));
writeFileSync(join(out, "empty.pdf"), "");
writeFileSync(join(out, "photo.pdf"), "this is not a pdf");
writeFileSync(join(out, "broken.pdf"), (await makePdf(dec, { opening: 20000 })).subarray(0, 900));
