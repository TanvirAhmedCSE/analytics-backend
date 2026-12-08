import { BadRequestException } from '@nestjs/common';
import * as Papa from 'papaparse';
import { ColumnProfile, ColumnType, MAX_COLUMNS, MAX_ROWS, Row } from './dataset.types';

const CATEGORY_MAX_DISTINCT = 50;
const CATEGORY_VALUES_LIMIT = 100;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function toNumber(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v !== 'string') return null;
  let s = v.trim();
  if (!s) return null;
  if (/^-?\d{1,3}(,\d{3})+(\.\d+)?$/.test(s)) s = s.replace(/,/g, '');
  if (!/^-?(\d+\.?\d*|\.\d+)$/.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

// Supports YYYY-MM-DD, YYYY/MM/DD (optionally followed by a time) and DD/MM/YYYY (day first).
// Returns a normalized "YYYY-MM-DD" string or null.
export function parseDateString(v: string): string | null {
  let y: number;
  let mo: number;
  let d: number;
  let m = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[T ].*)?$/.exec(v);
  if (m) {
    y = +m[1];
    mo = +m[2];
    d = +m[3];
  } else {
    m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(v);
    if (!m) return null;
    d = +m[1];
    mo = +m[2];
    y = +m[3];
  }
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return dt.toISOString().slice(0, 10);
}

function normalizeCell(v: unknown): string | number | null {
  if (v === null || v === undefined) return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'boolean') return String(v);
  if (typeof v === 'string') {
    const t = v.trim();
    return t === '' ? null : t;
  }
  return JSON.stringify(v); // nested object/array -> string
}

export function normalizeRows(raw: unknown[]): { names: string[]; rows: Row[] } {
  if (!raw.length) throw new BadRequestException('The file has no data rows');
  if (raw.length > MAX_ROWS) {
    throw new BadRequestException(`Too many rows (max ${MAX_ROWS.toLocaleString('en-US')})`);
  }

  const nameSet = new Set<string>();
  const rows: Row[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new BadRequestException('Every row must be an object (key: value pairs)');
    }
    const row: Row = {};
    for (const [key, val] of Object.entries(item as Record<string, unknown>)) {
      const name = key.trim();
      if (!name || name === '__parsed_extra' || FORBIDDEN_KEYS.has(name)) continue;
      nameSet.add(name);
      row[name] = normalizeCell(val);
    }
    rows.push(row);
  }

  if (nameSet.size === 0) throw new BadRequestException('No columns found in the file');
  if (nameSet.size > MAX_COLUMNS) throw new BadRequestException(`Too many columns (max ${MAX_COLUMNS})`);

  const names = [...nameSet];
  for (const row of rows) {
    for (const n of names) if (!(n in row)) row[n] = null;
  }
  return { names, rows };
}

// Detects each column's type, coerces the values to that type and builds the column profile.
export function inferSchema(names: string[], rows: Row[]): { columns: ColumnProfile[]; rows: Row[] } {
  const columns: ColumnProfile[] = [];

  for (const name of names) {
    const present: (string | number)[] = [];
    for (const r of rows) {
      const v = r[name];
      if (v !== null) present.push(v);
    }
    const total = present.length;

    let type: ColumnType = 'text';
    if (total > 0) {
      let numeric = 0;
      let dates = 0;
      for (const v of present) {
        if (toNumber(v) !== null) numeric++;
        if (typeof v === 'string' && parseDateString(v) !== null) dates++;
      }
      if (numeric / total >= 0.9) type = 'number';
      else if (dates / total >= 0.9) type = 'date';
      else {
        const distinct = new Set(present.map(String)).size;
        type = distinct <= CATEGORY_MAX_DISTINCT || distinct / total <= 0.5 ? 'category' : 'text';
      }
    }

    // coerce every cell to the detected type
    for (const r of rows) {
      const v = r[name];
      if (v === null) continue;
      if (type === 'number') r[name] = toNumber(v);
      else if (type === 'date') r[name] = parseDateString(String(v));
      else r[name] = String(v);
    }

    // profile (computed from the coerced values)
    const distinctSet = new Set<string>();
    let nonNull = 0;
    let min: number | string | undefined;
    let max: number | string | undefined;
    for (const r of rows) {
      const v = r[name];
      if (v === null) continue;
      nonNull++;
      distinctSet.add(String(v));
      if (type === 'number' || type === 'date') {
        if (min === undefined || v < min) min = v;
        if (max === undefined || v > max) max = v;
      }
    }

    const profile: ColumnProfile = {
      name,
      type,
      distinct: distinctSet.size,
      missing: rows.length - nonNull,
    };
    if (min !== undefined) profile.min = min;
    if (max !== undefined) profile.max = max;
    if (type === 'category') {
      profile.values = [...distinctSet].sort((a, b) => a.localeCompare(b)).slice(0, CATEGORY_VALUES_LIMIT);
    }
    columns.push(profile);
  }

  return { columns, rows };
}

// Turns Papa Parse errors into one clear message. A broken CSV is rejected instead of being
// silently imported with shifted or merged cells.
function assertCleanCsv(text: string, errors: Papa.ParseError[]): void {
  // 1) unclosed or misplaced quotes are the root cause of most broken files, so report them first
  const quote = errors.find((e) => e.type === 'Quotes');
  if (quote) {
    const line = typeof quote.index === 'number' ? text.slice(0, quote.index).split('\n').length : null;
    throw new BadRequestException(
      `The CSV has an unclosed or misplaced quote (")${line ? ` near line ${line}` : ''}. Please fix the file and upload it again.`,
    );
  }

  // 2) a row with more or fewer columns than the header
  const mismatches = errors.filter((e) => e.type === 'FieldMismatch');
  if (mismatches.length) {
    const first = mismatches[0];
    const m = /expected (\d+) fields but parsed (\d+)/.exec(first.message);
    const rowNo = (first.row ?? 0) + 1; // data row number, the header line is not counted
    const detail = m ? `has ${m[2]} columns, expected ${m[1]}` : 'does not match the header columns';
    const more = mismatches.length > 1 ? ` (${mismatches.length - 1} more row(s) have the same problem)` : '';
    throw new BadRequestException(`Data row ${rowNo} ${detail}${more}. Every row must have the same columns as the header.`);
  }
}

export function parseUpload(file: Express.Multer.File | undefined): { columns: ColumnProfile[]; rows: Row[] } {
  if (!file) throw new BadRequestException('No file uploaded. Send it in the "file" field.');

  const lower = file.originalname.toLowerCase();
  const isJson = lower.endsWith('.json');
  const isCsv = lower.endsWith('.csv');
  if (!isJson && !isCsv) throw new BadRequestException('Only .csv and .json files are supported');

  const text = file.buffer.toString('utf8').replace(/^\uFEFF/, '');
  let raw: unknown[];

  if (isJson) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new BadRequestException('Invalid JSON file');
    }
    if (Array.isArray(parsed)) raw = parsed;
    else if (parsed && typeof parsed === 'object' && Array.isArray((parsed as { data?: unknown }).data)) {
      raw = (parsed as { data: unknown[] }).data;
    } else {
      throw new BadRequestException('JSON must be an array of objects (or { "data": [...] })');
    }
  } else {
    const result = Papa.parse<Record<string, unknown>>(text, {
      header: true,
      skipEmptyLines: 'greedy',
      transformHeader: (h: string) => h.trim(),
    });
    assertCleanCsv(text, result.errors);
    raw = result.data;
  }

  const { names, rows } = normalizeRows(raw);
  return inferSchema(names, rows);
}