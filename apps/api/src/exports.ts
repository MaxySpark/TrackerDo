import * as schema from "@trackerdo/db";
import { externalTasks, worklogs, worklogTaskLinks } from "@trackerdo/db";
import { and, asc, eq, gte, lte } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { createAuth } from "./auth.js";
import type { ApiEnv } from "./env.js";
import { isValidDateIso, sha256Hex } from "./utils.js";

interface ExportRow {
  date: string;
  hoursLogged: number;
  mood: string;
  leaveDuration: string;
  leaveKind: string;
  wordCount: number;
  linkedTasks: string;
  summary: string;
}

function escapeCsvCell(value: string | number): string {
  const str = String(value);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function buildCsv(rows: readonly ExportRow[]): Uint8Array {
  const header = [
    "date",
    "hours_logged",
    "mood",
    "leave_duration",
    "leave_kind",
    "word_count",
    "linked_tasks",
    "summary",
  ].join(",");

  const lines = rows.map((row) =>
    [
      row.date,
      row.hoursLogged,
      row.mood,
      row.leaveDuration,
      row.leaveKind,
      row.wordCount,
      row.linkedTasks,
      row.summary,
    ]
      .map(escapeCsvCell)
      .join(","),
  );

  return new TextEncoder().encode(`${[header, ...lines].join("\r\n")}\r\n`);
}

function escapeXml(value: string | number): string {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function colLetter(index: number): string {
  let n = index + 1;
  let out = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = (CRC_TABLE[(crc ^ (bytes[i] ?? 0)) & 0xff] ?? 0) ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function buildZipStore(entries: Array<{ name: string; data: Uint8Array }>): Uint8Array {
  const encoder = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.name);
    const data = entry.data;
    const crc = crc32(data);

    const localHeader = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(localHeader.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0, true);
    lv.setUint16(8, 0, true); // STORE (no compression)
    lv.setUint16(10, 0, true);
    lv.setUint16(12, 0, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    localHeader.set(nameBytes, 30);

    localParts.push(localHeader, data);

    const centralHeader = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(centralHeader.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    centralHeader.set(nameBytes, 46);

    centralParts.push(centralHeader);
    offset += localHeader.length + data.length;
  }

  const centralSize = centralParts.reduce((sum, p) => sum + p.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  const totalSize = offset + centralSize + eocd.length;
  const out = new Uint8Array(totalSize);
  let cursor = 0;
  for (const part of [...localParts, ...centralParts, eocd]) {
    out.set(part, cursor);
    cursor += part.length;
  }
  return out;
}

export function buildXlsx(rows: readonly ExportRow[]): Uint8Array {
  const enc = new TextEncoder();
  const headers = [
    "Date",
    "Hours Logged",
    "Mood",
    "Leave Duration",
    "Leave Category",
    "Word Count",
    "Linked Tasks",
    "Worklog Summary",
  ];

  const sheetRows: string[] = [];
  const headerCells = headers
    .map(
      (h, idx) =>
        `<c r="${colLetter(idx)}1" t="inlineStr" s="1"><is><t>${escapeXml(h)}</t></is></c>`,
    )
    .join("");
  sheetRows.push(`<row r="1">${headerCells}</row>`);

  rows.forEach((row, rowIdx) => {
    const r = rowIdx + 2;
    const values: Array<{ kind: "str" | "num"; val: string | number }> = [
      { kind: "str", val: row.date },
      { kind: "num", val: row.hoursLogged },
      { kind: "str", val: row.mood },
      { kind: "str", val: row.leaveDuration },
      { kind: "str", val: row.leaveKind },
      { kind: "num", val: row.wordCount },
      { kind: "str", val: row.linkedTasks },
      { kind: "str", val: row.summary },
    ];
    const cells = values
      .map((cell, cIdx) => {
        const ref = `${colLetter(cIdx)}${r}`;
        if (cell.kind === "num") {
          return `<c r="${ref}"><v>${cell.val}</v></c>`;
        }
        return `<c r="${ref}" t="inlineStr"><is><t>${escapeXml(cell.val)}</t></is></c>`;
      })
      .join("");
    sheetRows.push(`<row r="${r}">${cells}</row>`);
  });

  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
</Types>`;

  const rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;

  const workbook = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    <sheet name="TrackerDo Worklogs" sheetId="1" r:id="rId1"/>
  </sheets>
</workbook>`;

  const workbookRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;

  const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <fonts count="2">
    <font><sz val="11"/><name val="Calibri"/></font>
    <font><b/><sz val="11"/><name val="Calibri"/></font>
  </fonts>
  <fills count="1"><fill><patternFill patternType="none"/></fill></fills>
  <borders count="1"><border/></borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="2">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>
  </cellXfs>
</styleSheet>`;

  const sheet1 = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>${sheetRows.join("")}</sheetData>
</worksheet>`;

  return buildZipStore([
    { name: "[Content_Types].xml", data: enc.encode(contentTypes) },
    { name: "_rels/.rels", data: enc.encode(rels) },
    { name: "xl/workbook.xml", data: enc.encode(workbook) },
    { name: "xl/_rels/workbook.xml.rels", data: enc.encode(workbookRels) },
    { name: "xl/styles.xml", data: enc.encode(styles) },
    { name: "xl/worksheets/sheet1.xml", data: enc.encode(sheet1) },
  ]);
}

export async function handleExportRequest(request: Request, env: ApiEnv): Promise<Response> {
  if (request.method !== "GET") {
    return new Response(JSON.stringify({ message: "Method not allowed" }), {
      status: 405,
      headers: { "Content-Type": "application/json" },
    });
  }

  const auth = createAuth(env);
  const session = await auth.api.getSession({
    headers: request.headers,
    query: { disableCookieCache: true },
  });
  if (!session?.user) {
    return new Response(JSON.stringify({ message: "Authentication required" }), {
      status: 401,
      headers: { "Content-Type": "application/json" },
    });
  }

  const url = new URL(request.url);
  const format = url.searchParams.get("format");
  const from = url.searchParams.get("from");
  const to = url.searchParams.get("to");
  const rawProjectId = url.searchParams.get("projectId")?.trim() || null;
  const projectId =
    rawProjectId && rawProjectId !== "all" && rawProjectId !== "inbox" ? rawProjectId : null;

  if (format !== "csv" && format !== "xlsx") {
    return new Response(JSON.stringify({ message: 'Invalid format. Expected "csv" or "xlsx".' }), {
      status: 400,
      headers: { "Content-Type": "application/json" },
    });
  }
  if (from && !isValidDateIso(from)) {
    return new Response(JSON.stringify({ message: `Invalid from date "${from}"` }), {
      status: 400,
      headers: { "Content-Type": "application/json" },
    });
  }
  if (to && !isValidDateIso(to)) {
    return new Response(JSON.stringify({ message: `Invalid to date "${to}"` }), {
      status: 400,
      headers: { "Content-Type": "application/json" },
    });
  }

  const db = drizzle(env.DB, { schema });
  const conditions = [eq(worklogs.userId, session.user.id)];
  if (projectId) conditions.push(eq(worklogs.projectId, projectId));
  if (from) conditions.push(gte(worklogs.date, from));
  if (to) conditions.push(lte(worklogs.date, to));

  const entries = await db
    .select()
    .from(worklogs)
    .where(and(...conditions))
    .orderBy(asc(worklogs.date));

  let maxUpdatedMs = 0;
  for (const e of entries) {
    const ms = e.updatedAt.getTime();
    if (ms > maxUpdatedMs) maxUpdatedMs = ms;
  }

  const fingerprint = await sha256Hex(
    JSON.stringify({
      userId: session.user.id,
      format,
      from: from ?? "",
      to: to ?? "",
      projectId: projectId ?? "",
      count: entries.length,
      maxUpdatedMs,
    }),
  );

  const r2Key = `exports/${session.user.id}/${format}/${fingerprint}.${format}`;
  const contentType =
    format === "csv"
      ? "text/csv; charset=utf-8"
      : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
  const rangeLabel = from || to ? `${from ?? "start"}-to-${to ?? "end"}` : "all";
  const projSuffix = projectId ? `-project-${projectId.slice(0, 8)}` : "";
  const filename = `trackerdo-worklogs${projSuffix}-${rangeLabel}.${format}`;

  const cachedObj = await env.ASSETS_BUCKET.get(r2Key);
  if (cachedObj) {
    return new Response(cachedObj.body, {
      status: 200,
      headers: {
        "Content-Type": contentType,
        "Content-Disposition": `attachment; filename="${filename}"`,
        "X-TrackerDo-Export-Cache": "HIT",
        "Cache-Control": "private, max-age=60",
      },
    });
  }

  const exportRows: ExportRow[] = [];
  for (const entry of entries) {
    const linkConditions = [eq(worklogTaskLinks.worklogId, entry.id)];
    if (projectId) {
      linkConditions.push(eq(externalTasks.projectId, projectId));
    }
    const links = await db
      .select({
        provider: externalTasks.provider,
        externalId: externalTasks.externalId,
        hoursSpent: worklogTaskLinks.hoursSpent,
      })
      .from(worklogTaskLinks)
      .innerJoin(externalTasks, eq(worklogTaskLinks.taskId, externalTasks.id))
      .where(and(...linkConditions));

    if (projectId && links.length === 0) {
      continue;
    }

    const projectHours = projectId
      ? Math.round(links.reduce((sum, l) => sum + Number(l.hoursSpent ?? 0), 0) * 100) / 100
      : entry.hoursLogged;

    exportRows.push({
      date: entry.date,
      hoursLogged: projectId && projectHours > 0 ? projectHours : entry.hoursLogged,
      mood: entry.mood,
      leaveDuration: entry.leaveDuration,
      leaveKind: entry.leaveKind,
      wordCount: entry.wordCount,
      linkedTasks: links.map((l) => `${l.provider.toUpperCase()}:${l.externalId}`).join("; "),
      summary: (entry.contentText || entry.contentMarkdown).replace(/\s+/g, " ").trim(),
    });
  }

  const bytes = format === "csv" ? buildCsv(exportRows) : buildXlsx(exportRows);

  await env.ASSETS_BUCKET.put(r2Key, bytes, {
    httpMetadata: {
      contentType,
      contentDisposition: `attachment; filename="${filename}"`,
    },
    customMetadata: {
      userId: session.user.id,
      format,
      from: from ?? "",
      to: to ?? "",
      rowCount: String(exportRows.length),
    },
  });

  return new Response(
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
    {
      status: 200,
      headers: {
        "Content-Type": contentType,
        "Content-Disposition": `attachment; filename="${filename}"`,
        "X-TrackerDo-Export-Cache": "MISS",
        "Cache-Control": "private, max-age=60",
      },
    },
  );
}
