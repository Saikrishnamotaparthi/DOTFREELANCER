import { readSheet } from "read-excel-file/browser";
import writeXlsxFile, { type SheetData } from "write-excel-file/browser";
import type { ExcelRow, Participant } from "@/types";

export interface ParsedParticipantsResult {
  rows: ExcelRow[];
  duplicatesSkipped: number;
}

/**
 * Parses a CSV string into a 2D array of string cells, handling quoted fields and escaped quotes.
 */
function parseCsvRows(text: string): string[][] {
  const cleaned = text.replace(/^\uFEFF/, ""); // Strip UTF-8 BOM if present
  const rows: string[][] = [];
  let currentRow: string[] = [];
  let currentField = "";
  let inQuotes = false;

  for (let i = 0; i < cleaned.length; i++) {
    const ch = cleaned[i];
    const next = cleaned[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        currentField += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        currentField += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      currentRow.push(currentField.trim());
      currentField = "";
    } else if (ch === "\r" && next === "\n") {
      currentRow.push(currentField.trim());
      if (currentRow.some((cell) => cell !== "")) {
        rows.push(currentRow);
      }
      currentRow = [];
      currentField = "";
      i++;
    } else if (ch === "\n" || ch === "\r") {
      currentRow.push(currentField.trim());
      if (currentRow.some((cell) => cell !== "")) {
        rows.push(currentRow);
      }
      currentRow = [];
      currentField = "";
    } else {
      currentField += ch;
    }
  }

  if (currentField.length > 0 || currentRow.length > 0) {
    currentRow.push(currentField.trim());
    if (currentRow.some((cell) => cell !== "")) {
      rows.push(currentRow);
    }
  }

  return rows;
}

/**
 * Parses an uploaded .xlsx or .csv participant spreadsheet into deduplicated ExcelRow records.
 */
export async function parseParticipantSpreadsheet(
  file: File
): Promise<ParsedParticipantsResult> {
  const lowerName = file.name.toLowerCase();

  let rawRows: Array<Array<unknown>>;

  if (lowerName.endsWith(".csv")) {
    const text = await file.text();
    rawRows = parseCsvRows(text);
  } else if (lowerName.endsWith(".xlsx")) {
    rawRows = await readSheet(file);
  } else if (lowerName.endsWith(".xls")) {
    throw new Error(
      "Legacy .xls files are not supported. Please save the file as .xlsx or .csv."
    );
  } else {
    throw new Error("Unsupported file format. Please upload a .xlsx or .csv file.");
  }

  if (!rawRows || rawRows.length === 0) {
    throw new Error("The uploaded spreadsheet is empty.");
  }

  const headerRow = rawRows[0].map((cell) => String(cell ?? "").trim().toLowerCase());
  const rowIdIndex = headerRow.findIndex(
    (h) => h === "row_id" || h === "row id" || h === "ticket_id"
  );
  const nameIndex = headerRow.findIndex(
    (h) => h === "name" || h === "full name"
  );

  if (rowIdIndex === -1 || nameIndex === -1) {
    throw new Error(
      "Spreadsheet must contain a 'row_id' (or 'ticket_id') column and a 'name' column."
    );
  }

  const seen = new Set<string>();
  const rows: ExcelRow[] = [];
  let duplicatesSkipped = 0;

  for (let i = 1; i < rawRows.length; i++) {
    const row = rawRows[i];
    if (!row) continue;

    const rawId = row[rowIdIndex];
    const rawName = row[nameIndex];
    const rowId = rawId !== null && rawId !== undefined ? String(rawId).trim() : "";
    const name = rawName !== null && rawName !== undefined ? String(rawName).trim() : "";

    if (!rowId || !name) continue;

    const key = rowId.toLowerCase();
    if (seen.has(key)) {
      duplicatesSkipped++;
      continue;
    }

    seen.add(key);
    rows.push({ row_id: rowId, name });
  }

  if (rows.length === 0) {
    throw new Error("Could not parse any valid rows with both ID and Name.");
  }

  return { rows, duplicatesSkipped };
}

export async function downloadSampleParticipantsXlsx(): Promise<void> {
  const sheetData: SheetData = [
    [
      { value: "row_id", fontWeight: "bold" },
      { value: "name", fontWeight: "bold" },
    ],
    [{ value: "1001" }, { value: "John Doe" }],
    [{ value: "1002" }, { value: "Jane Smith" }],
    [{ value: "1003" }, { value: "Alex Johnson" }],
  ];

  await writeXlsxFile(sheetData, {
    sheet: "Sample Guest List",
    columns: [{ width: 16 }, { width: 28 }],
  }).toFile("dotentry_sample_guest_list.xlsx");
}

export async function exportEventReportXlsx(
  eventName: string,
  participants: Participant[]
): Promise<void> {
  const maxNameLen = Math.max(...participants.map((p) => p.name.length), 15);

  const sheetData: SheetData = [
    [
      { value: "Ticket ID", fontWeight: "bold" },
      { value: "Full Name", fontWeight: "bold" },
      { value: "Checked In", fontWeight: "bold" },
      { value: "Check-in Timestamp", fontWeight: "bold" },
      { value: "Entry Source", fontWeight: "bold" },
    ],
    ...participants.map((p) => [
      { value: p.row_id },
      { value: p.name },
      { value: p.checkedIn ? "Yes" : "No" },
      { value: p.checkInTime ? new Date(p.checkInTime).toLocaleString() : "N/A" },
      { value: p.manualEntry ? "Manual Dashboard" : "Excel Import" },
    ]),
  ];

  const safeFileName = `${eventName.replace(/[^a-zA-Z0-9_-]+/g, "_")}_CheckIn_Report.xlsx`;

  await writeXlsxFile(sheetData, {
    sheet: "Validation Sheet",
    columns: [
      { width: 15 },
      { width: maxNameLen + 2 },
      { width: 12 },
      { width: 24 },
      { width: 18 },
    ],
  }).toFile(safeFileName);
}
