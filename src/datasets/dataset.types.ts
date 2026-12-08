export type ColumnType = 'number' | 'date' | 'category' | 'text';

export interface ColumnProfile {
  name: string;
  type: ColumnType;
  distinct: number;
  missing: number;
  values?: string[]; // category columns: sorted distinct values (up to 100), for filter dropdowns
  min?: number | string; // number or date columns
  max?: number | string;
}

export type CellValue = string | number | null;
export type Row = Record<string, CellValue>;

export const AGGREGATIONS = ['count', 'sum', 'avg', 'min', 'max'] as const;
export type Aggregation = (typeof AGGREGATIONS)[number];

export const MAX_ROWS = 20000;
export const MAX_COLUMNS = 100;
export const MAX_FILE_BYTES = 5 * 1024 * 1024; // 5 MB
