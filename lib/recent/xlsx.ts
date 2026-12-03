import { PassThrough, Readable } from "node:stream";
import ExcelJS from "exceljs";
import { OWNER_TZ } from "@/lib/time";
import { EXCEL_MAX_ROWS } from "@/lib/recent/windows";

export type SheetRow = { company: string; title: string; url: string; postedAt: Date };

/** Excel stores a date as a plain number with no zone; shift the instant so the cell shows Eastern wall-clock time. */
const etParts = new Intl.DateTimeFormat("en-US", { timeZone: OWNER_TZ, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
export function etWallClock(date: Date): Date {
  const p: Record<string, number> = {};
  for (const part of etParts.formatToParts(date)) if (part.type !== "literal") p[part.type] = Number(part.value);
  return new Date(Date.UTC(p.year!, p.month! - 1, p.day!, p.hour!, p.minute!, p.second!));
}

/** Excel opens large files fine, but real hyperlink records past ~65k per sheet trigger repair prompts. */
export const REAL_HYPERLINK_LIMIT = 60_000;
const FORMULA_URL_LIMIT = 250; // a string literal inside a formula may not exceed 255 characters

export function linkCell(url: string, rowNumber: number): ExcelJS.CellValue {
  const safe = /^https?:\/\//i.test(url) ? url : null;
  if (!safe) return url;
  if (rowNumber <= REAL_HYPERLINK_LIMIT + 1) return { text: url, hyperlink: url };
  if (url.length <= FORMULA_URL_LIMIT && !/[\u0000-\u001f]/.test(url)) {
    const lit = url.replace(/"/g, '""');
    return { formula: `HYPERLINK("${lit}","${lit}")`, result: url };
  }
  return url;
}

export type XlsxInfo = { filter: string; generatedAt: Date; rows: number; truncated: boolean; note?: string };

/**
 * Streams an .xlsx (header bold + frozen + autofilter) from async batches of rows. Rows are flushed as they are
 * produced, so memory stays flat for hundreds of thousands of rows.
 */
export function streamJobsWorkbook(batches: AsyncIterable<SheetRow[]>, info: { filter: string; now?: Date; maxRows?: number; deadlineMs?: number }): ReadableStream<Uint8Array> {
  const out = new PassThrough();
  const maxRows = info.maxRows ?? EXCEL_MAX_ROWS;
  const started = Date.now();
  void (async () => {
    try {
      const wb = new ExcelJS.stream.xlsx.WorkbookWriter({ stream: out, useStyles: true, useSharedStrings: false });
      wb.creator = "Applykar";
      const ws = wb.addWorksheet("Jobs", { views: [{ state: "frozen", ySplit: 1 }] });
      ws.columns = [
        { header: "Company", key: "company", width: 32 },
        { header: "Role", key: "title", width: 56 },
        { header: "Career Page Link", key: "url", width: 70 },
        { header: "Last Posted (ET)", key: "posted", width: 22, style: { numFmt: "yyyy-mm-dd h:mm AM/PM" } },
      ];
      const header = ws.getRow(1);
      header.font = { bold: true };
      header.alignment = { vertical: "middle" };
      header.commit();
      let n = 0;
      let truncated = false;
      let note: string | undefined;
      outer: for await (const batch of batches) {
        for (const job of batch) {
          if (n >= maxRows) {
            truncated = true;
            note = `Stopped at Excel's ${maxRows.toLocaleString("en-US")}-row limit; narrow the filters to get the rest.`;
            break outer;
          }
          if (info.deadlineMs && Date.now() - started > info.deadlineMs) {
            truncated = true;
            note = "Stopped early to stay within the server time limit; narrow the filters (shorter window or a keyword) to get the rest.";
            break outer;
          }
          n += 1;
          const row = ws.addRow({ company: job.company, title: job.title, url: linkCell(job.url, n + 1), posted: etWallClock(job.postedAt) });
          const link = row.getCell(3);
          if (typeof link.value === "object" && link.value && ("hyperlink" in link.value || "formula" in link.value)) link.font = { color: { argb: "FF0563C1" }, underline: true };
          row.commit();
        }
      }
      ws.autoFilter = `A1:D${Math.max(2, n + 1)}`; // written at commit, so it can cover every data row
      ws.commit();
      const about = wb.addWorksheet("About");
      about.columns = [{ width: 22 }, { width: 80 }];
      const lines: [string, string | number][] = [
        ["Applykar jobs export", ""],
        ["Filter", info.filter],
        ["Generated (ET)", etWallClock(info.now ?? new Date()).toISOString().replace("T", " ").slice(0, 16)],
        ["Rows", n],
        ...(truncated ? ([["Note", note ?? "Truncated"]] as [string, string][]) : []),
      ];
      lines.forEach(([a, b], i) => {
        const r = about.addRow([a, b]);
        if (i === 0) r.font = { bold: true };
        r.commit();
      });
      about.commit();
      await wb.commit();
    } catch (error) {
      out.destroy(error instanceof Error ? error : new Error(String(error)));
    }
  })();
  return Readable.toWeb(out) as unknown as ReadableStream<Uint8Array>;
}
