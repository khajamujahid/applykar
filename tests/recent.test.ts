import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import { exportFileName, parseRecentFilters, recentQuery } from "@/lib/recent/windows";
import { etWallClock, linkCell, REAL_HYPERLINK_LIMIT, streamJobsWorkbook, type SheetRow } from "@/lib/recent/xlsx";

async function* batches(rows: SheetRow[], size = 2): AsyncGenerator<SheetRow[]> {
  for (let i = 0; i < rows.length; i += size) yield rows.slice(i, i + size);
}

async function load(stream: ReadableStream<Uint8Array>): Promise<ExcelJS.Workbook> {
  const buf = Buffer.from(await new Response(stream).arrayBuffer());
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf as unknown as ArrayBuffer);
  return wb;
}

describe("recent filters", () => {
  it("defaults to 24 hours, US only, no keyword", () => {
    expect(parseRecentFilters({})).toEqual({ window: "24h", hours: 24, q: "", us: true });
  });
  it("parses every window, keyword and the US toggle", () => {
    const hours = { "5h": 5, "24h": 24, "5d": 120, "10d": 240, "30d": 720 } as const;
    for (const [w, h] of Object.entries(hours)) expect(parseRecentFilters({ w }).hours).toBe(h);
    expect(parseRecentFilters({ w: "bogus" }).window).toBe("24h");
    const f = parseRecentFilters(new URLSearchParams("w=10d&q=%20data%20%20engineer%20&us=0"));
    expect(f).toEqual({ window: "10d", hours: 240, q: "data engineer", us: false });
    expect(recentQuery(f)).toBe("w=10d&q=data+engineer&us=0");
    expect(recentQuery({ window: "5h", q: "", us: true })).toBe("w=5h");
  });
  it("names the file applykar-jobs-<filter>-<date>.xlsx using the Eastern calendar day", () => {
    const at = new Date("2026-12-04T03:30:00Z"); // still Dec 3 in New York
    expect(exportFileName({ window: "30d", q: "", us: true }, at)).toBe("applykar-jobs-30d-2026-12-03.xlsx");
    expect(exportFileName({ window: "5h", q: "Data Eng!", us: false }, at)).toBe("applykar-jobs-5h-data-eng-all-countries-2026-12-03.xlsx");
  });
});

describe("excel export", () => {
  it("shows Eastern wall-clock time", () => {
    expect(etWallClock(new Date("2026-12-03T21:52:00Z")).toISOString()).toBe("2026-12-03T16:52:00.000Z");
    expect(etWallClock(new Date("2026-07-03T21:52:00Z")).toISOString()).toBe("2026-07-03T17:52:00.000Z");
  });

  it("uses real hyperlinks first, then HYPERLINK() formulas, and never a formula for a long or non-http url", () => {
    const url = "https://boards.greenhouse.io/acme/jobs/1?x=1";
    expect(linkCell(url, 2)).toEqual({ text: url, hyperlink: url });
    expect(linkCell(url, REAL_HYPERLINK_LIMIT + 1)).toEqual({ text: url, hyperlink: url });
    expect(linkCell(url, REAL_HYPERLINK_LIMIT + 2)).toEqual({ formula: `HYPERLINK("${url}","${url}")`, result: url });
    expect(linkCell(`https://x.test/a"b`, REAL_HYPERLINK_LIMIT + 5)).toMatchObject({ formula: 'HYPERLINK("https://x.test/a""b","https://x.test/a""b")' });
    expect(linkCell(`https://x.test/${"a".repeat(300)}`, REAL_HYPERLINK_LIMIT + 5)).toBe(`https://x.test/${"a".repeat(300)}`);
    expect(linkCell("javascript:alert(1)", 2)).toBe("javascript:alert(1)");
  });

  it("writes a bold, frozen, filterable sheet with clickable links across batches", async () => {
    const rows: SheetRow[] = [
      { company: "Acme", title: "Data Engineer", url: "https://boards.greenhouse.io/acme/jobs/1", postedAt: new Date("2026-12-03T21:52:00Z") },
      { company: "Globex", title: "Software Engineer", url: "https://jobs.lever.co/globex/2", postedAt: new Date("2026-12-03T20:00:00Z") },
      { company: "Initech", title: "ML Engineer", url: "https://initech.wd1.myworkdayjobs.com/x/job/3", postedAt: new Date("2026-12-02T12:00:00Z") },
    ];
    const wb = await load(streamJobsWorkbook(batches(rows), { filter: "Last 24 hours; US only" }));
    const ws = wb.getWorksheet("Jobs")!;
    expect(ws.rowCount).toBe(4);
    expect(ws.getRow(1).values).toEqual([undefined, "Company", "Role", "Career Page Link", "Last Posted (ET)"]);
    expect(ws.getRow(1).getCell(1).font?.bold).toBe(true);
    expect(ws.getRow(1).getCell(4).font?.bold).toBe(true);
    expect(ws.views[0]).toMatchObject({ state: "frozen", ySplit: 1 });
    expect(ws.autoFilter).toBe("A1:D4");
    const link = ws.getRow(2).getCell(3).value as ExcelJS.CellHyperlinkValue;
    expect(link.hyperlink).toBe("https://boards.greenhouse.io/acme/jobs/1");
    expect(ws.getRow(4).getCell(1).value).toBe("Initech");
    expect((ws.getRow(2).getCell(4).value as Date).toISOString()).toBe("2026-12-03T16:52:00.000Z");
    const about = wb.getWorksheet("About")!;
    expect(about.getRow(3).getCell(1).value).toBe("Generated (ET)");
    expect(about.getRow(4).getCell(2).value).toBe(3);
  });

  it("stops at the row limit and says so", async () => {
    const rows: SheetRow[] = Array.from({ length: 5 }, (_, i) => ({ company: `C${i}`, title: "T", url: "https://x.test/" + i, postedAt: new Date("2026-12-03T12:00:00Z") }));
    const wb = await load(streamJobsWorkbook(batches(rows, 3), { filter: "f", maxRows: 4 }));
    expect(wb.getWorksheet("Jobs")!.rowCount).toBe(5);
    const about = wb.getWorksheet("About")!;
    expect(String(about.getRow(5).getCell(2).value)).toMatch(/row limit/);
  });

  it("an empty result is still a valid workbook with just the header", async () => {
    const wb = await load(streamJobsWorkbook(batches([]), { filter: "none" }));
    expect(wb.getWorksheet("Jobs")!.rowCount).toBe(1);
  });
});
