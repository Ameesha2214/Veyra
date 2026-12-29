import { StatementError, type Item } from "./hdfc";

export class PasswordNeeded extends Error { constructor(public wrong: boolean) { super("password"); } }

/** Opens the PDF inside the browser. The file and its password never leave the device. */
export async function readPdf(bytes: ArrayBuffer, password?: string): Promise<Item[][]> {
  if (bytes.byteLength === 0) throw new StatementError("This file is empty. Download the statement again and retry.");
  if (!new TextDecoder("latin1").decode(bytes.slice(0, 1024)).includes("%PDF-"))
    throw new StatementError("This is not a PDF. Choose the PDF version of your HDFC statement.");
  const pdfjs = await import("pdfjs-dist");
  pdfjs.GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/build/pdf.worker.min.mjs", import.meta.url).toString();
  const task = pdfjs.getDocument({ data: new Uint8Array(bytes.slice(0)), password });
  try {
    const doc = await task.promise;
    const pages: Item[][] = [];
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      const height = page.getViewport({ scale: 1 }).height;
      const content = await page.getTextContent();
      pages.push(content.items.flatMap((i) => ("str" in i ? [{ s: i.str, x: i.transform[4], y: height - i.transform[5], w: i.width }] : [])));
    }
    return pages;
  } catch (e) {
    const err = e as { name?: string; code?: number };
    if (err.name === "PasswordException") throw new PasswordNeeded(err.code === 2);
    if (e instanceof StatementError) throw e;
    throw new StatementError("This PDF could not be opened. It may be damaged or only partly downloaded.");
  } finally {
    void task.destroy();
  }
}
