import { BadRequestException } from '@nestjs/common';
import { AnalyticsQueryDto, FiltersDto } from './datasets.dto';
import { Aggregation, CellValue, ColumnProfile, Row } from './dataset.types';

const MAX_CATEGORY_BARS = 30;
const NUMBER_BINS = 10;
const NUMBER_EXACT_LIMIT = 30;

const round2 = (n: number) => Math.round(n * 100) / 100;

// ---------------- filtering ----------------

export function applyFilters(rows: Row[], columns: ColumnProfile[], f?: FiltersDto): Row[] {
  if (!f) return rows;
  const byName = new Map(columns.map((c) => [c.name, c]));
  const checks: Array<(r: Row) => boolean> = [];

  // date filter
  const wantsDate = (f.dateRange && f.dateRange !== 'all') || f.from || f.to;
  const dateCol = f.dateColumn ? byName.get(f.dateColumn) : columns.find((c) => c.type === 'date');
  if (f.dateColumn && (!dateCol || dateCol.type !== 'date')) {
    throw new BadRequestException(`"${f.dateColumn}" is not a date column`);
  }
  if (wantsDate) {
    if (!dateCol) throw new BadRequestException('This dataset has no date column');
    let from = f.from;
    const to = f.to;
    if (f.dateRange && f.dateRange !== 'all' && typeof dateCol.max === 'string') {
      const days = { last7: 7, last30: 30, last90: 90 }[f.dateRange];
      const anchor = new Date(`${dateCol.max}T00:00:00Z`);
      anchor.setUTCDate(anchor.getUTCDate() - (days - 1));
      from = anchor.toISOString().slice(0, 10);
    }
    const colName = dateCol.name;
    checks.push((r) => {
      const v = r[colName];
      if (typeof v !== 'string') return false;
      return (!from || v >= from) && (!to || v <= to);
    });
  }

  // category filters
  for (const cf of f.categories ?? []) {
    if (!byName.has(cf.column)) throw new BadRequestException(`Unknown column "${cf.column}"`);
    if (!cf.values.length) continue;
    const set = new Set(cf.values);
    checks.push((r) => {
      const v = r[cf.column];
      return v !== null && set.has(String(v));
    });
  }

  // number range filters
  for (const nr of f.numberRanges ?? []) {
    const col = byName.get(nr.column);
    if (!col || col.type !== 'number') throw new BadRequestException(`"${nr.column}" is not a numeric column`);
    checks.push((r) => {
      const v = r[nr.column];
      if (typeof v !== 'number') return false;
      return (nr.min === undefined || v >= nr.min) && (nr.max === undefined || v <= nr.max);
    });
  }

  if (!checks.length) return rows;
  return rows.filter((r) => checks.every((c) => c(r)));
}

// ---------------- aggregation ----------------

interface Acc {
  count: number;
  n: number;
  sum: number;
  min: number;
  max: number;
}

const newAcc = (): Acc => ({ count: 0, n: 0, sum: 0, min: Infinity, max: -Infinity });

function addToAcc(a: Acc, y: number | null) {
  a.count++;
  if (y !== null) {
    a.n++;
    a.sum += y;
    if (y < a.min) a.min = y;
    if (y > a.max) a.max = y;
  }
}

function accValue(a: Acc, agg: Aggregation): number {
  switch (agg) {
    case 'count':
      return a.count;
    case 'sum':
      return a.sum;
    case 'avg':
      return a.n ? a.sum / a.n : 0;
    case 'min':
      return a.n ? a.min : 0;
    case 'max':
      return a.n ? a.max : 0;
  }
}

function getAcc(map: Map<string, Acc>, key: string): Acc {
  let a = map.get(key);
  if (!a) {
    a = newAcc();
    map.set(key, a);
  }
  return a;
}

interface Entry {
  label: string;
  acc: Acc;
}

export function buildKpis(columns: ColumnProfile[], rows: Row[]) {
  const numeric = columns
    .filter((c) => c.type === 'number')
    .map((c) => {
      let n = 0;
      let sum = 0;
      let min = Infinity;
      let max = -Infinity;
      for (const r of rows) {
        const v = r[c.name];
        if (typeof v === 'number') {
          n++;
          sum += v;
          if (v < min) min = v;
          if (v > max) max = v;
        }
      }
      return {
        column: c.name,
        count: n,
        sum: round2(sum),
        avg: n ? round2(sum / n) : null,
        min: n ? min : null,
        max: n ? max : null,
      };
    });

  const complete = rows.filter((r) => columns.every((c) => r[c.name] !== null)).length;
  return {
    totalResponses: rows.length,
    // share of rows that have a value in every column
    completionRate: rows.length ? round2((complete / rows.length) * 100) : 0,
    numeric,
  };
}

export function buildAnalytics(columns: ColumnProfile[], allRows: Row[], dto: AnalyticsQueryDto) {
  const rows = applyFilters(allRows, columns, dto.filters);
  const byName = new Map(columns.map((c) => [c.name, c]));

  const xCol = dto.xColumn
    ? byName.get(dto.xColumn)
    : (columns.find((c) => c.type === 'category') ??
      columns.find((c) => c.type === 'date') ??
      columns.find((c) => c.type === 'number') ??
      columns[0]);
  if (!xCol) throw new BadRequestException(`Unknown xColumn "${dto.xColumn}"`);

  let yCol: ColumnProfile | undefined;
  if (dto.yColumn) {
    yCol = byName.get(dto.yColumn);
    if (!yCol) throw new BadRequestException(`Unknown yColumn "${dto.yColumn}"`);
    if (yCol.type !== 'number') throw new BadRequestException('yColumn must be a numeric column');
  }
  const aggregation: Aggregation = dto.aggregation ?? (yCol ? 'avg' : 'count');
  if (!yCol && aggregation !== 'count') {
    throw new BadRequestException('yColumn is required for sum, avg, min and max');
  }

  const yOf = (r: Row): number | null => {
    if (!yCol) return null;
    const v = r[yCol.name];
    return typeof v === 'number' ? v : null;
  };

  let kind: 'category' | 'time' | 'number' = 'category';
  let granularity: 'day' | 'month' | 'year' | undefined;
  let truncated = false;
  let entries: Entry[] = [];

  if (xCol.type === 'date') {
    kind = 'time';
    let min: string | null = null;
    let max: string | null = null;
    for (const r of rows) {
      const v = r[xCol.name];
      if (typeof v !== 'string') continue;
      if (min === null || v < min) min = v;
      if (max === null || v > max) max = v;
    }
    const spanDays = min && max ? (Date.parse(max) - Date.parse(min)) / 86400000 : 0;
    granularity = dto.granularity ?? (spanDays <= 92 ? 'day' : spanDays <= 1095 ? 'month' : 'year');
    const len = { day: 10, month: 7, year: 4 }[granularity];

    const map = new Map<string, Acc>();
    for (const r of rows) {
      const v = r[xCol.name];
      if (typeof v !== 'string') continue;
      addToAcc(getAcc(map, v.slice(0, len)), yOf(r));
    }
    entries = [...map.entries()]
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([label, acc]) => ({ label, acc }));
  } else if (xCol.type === 'number') {
    kind = 'number';
    const nums: number[] = [];
    const rowsWithX: Row[] = [];
    for (const r of rows) {
      const v = r[xCol.name];
      if (typeof v === 'number') {
        nums.push(v);
        rowsWithX.push(r);
      }
    }
    const distinct = new Set(nums);
    const map = new Map<string, Acc>();

    if (distinct.size <= NUMBER_EXACT_LIMIT) {
      // e.g. ratings 1-5: one bar per value
      for (const r of rowsWithX) addToAcc(getAcc(map, String(r[xCol.name])), yOf(r));
      entries = [...map.entries()]
        .sort((a, b) => Number(a[0]) - Number(b[0]))
        .map(([label, acc]) => ({ label, acc }));
    } else {
      // many distinct values: histogram with equal-width bins
      let min = Infinity;
      let max = -Infinity;
      for (const v of nums) {
        if (v < min) min = v;
        if (v > max) max = v;
      }
      const width = (max - min) / NUMBER_BINS;
      for (const r of rowsWithX) {
        const v = r[xCol.name] as number;
        const idx = Math.min(NUMBER_BINS - 1, Math.floor((v - min) / width));
        addToAcc(getAcc(map, String(idx)), yOf(r));
      }
      entries = [...map.entries()]
        .sort((a, b) => Number(a[0]) - Number(b[0]))
        .map(([idx, acc]) => {
          const lo = min + Number(idx) * width;
          return { label: `${round2(lo)}–${round2(lo + width)}`, acc };
        });
    }
  } else {
    kind = 'category';
    const map = new Map<string, Acc>();
    for (const r of rows) {
      const v: CellValue = r[xCol.name];
      if (v === null) continue;
      addToAcc(getAcc(map, String(v)), yOf(r));
    }
    entries = [...map.entries()]
      .map(([label, acc]) => ({ label, acc }))
      .sort((a, b) => accValue(b.acc, aggregation) - accValue(a.acc, aggregation));
    if (entries.length > MAX_CATEGORY_BARS) {
      truncated = true;
      entries = entries.slice(0, MAX_CATEGORY_BARS);
    }
  }

  return {
    totalRows: allRows.length,
    filteredRows: rows.length,
    kpis: buildKpis(columns, rows),
    chart: {
      xColumn: xCol.name,
      yColumn: yCol?.name ?? null,
      aggregation,
      kind, // 'category' -> bar/pie, 'time' -> line, 'number' -> bar/histogram
      granularity,
      truncated,
      data: entries.map((e) => ({
        label: e.label,
        value: round2(accValue(e.acc, aggregation)),
        count: e.acc.count,
      })),
    },
  };
}

// ---------------- CSV export ----------------

function csvCell(v: CellValue): string {
  if (v === null) return '';
  let s = String(v);
  // protect against spreadsheet formula injection
  if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function rowsToCsv(columns: ColumnProfile[], rows: Row[]): string {
  const header = columns.map((c) => csvCell(c.name)).join(',');
  const lines = rows.map((r) => columns.map((c) => csvCell(r[c.name] ?? null)).join(','));
  return `\uFEFF${[header, ...lines].join('\r\n')}\r\n`; // BOM so Excel reads UTF-8
}
