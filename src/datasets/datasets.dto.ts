import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { AGGREGATIONS } from './dataset.types';
import type { Aggregation } from './dataset.types';

const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

export class UploadDatasetDto {
  @IsOptional()
  @IsString()
  @MaxLength(120)
  name?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string;
}

export class CategoryFilterDto {
  @IsString()
  column: string;

  @IsArray()
  @ArrayMaxSize(200)
  @IsString({ each: true })
  values: string[];
}

export class NumberRangeDto {
  @IsString()
  column: string;

  @IsOptional()
  @IsNumber()
  min?: number;

  @IsOptional()
  @IsNumber()
  max?: number;
}

export class FiltersDto {
  @IsOptional()
  @IsString()
  dateColumn?: string; // defaults to the first date column

  // relative to the LATEST date in the dataset (not today), so old datasets still work
  @IsOptional()
  @IsIn(['all', 'last7', 'last30', 'last90'])
  dateRange?: 'all' | 'last7' | 'last30' | 'last90';

  @IsOptional()
  @Matches(DATE_REGEX, { message: 'from must be YYYY-MM-DD' })
  from?: string;

  @IsOptional()
  @Matches(DATE_REGEX, { message: 'to must be YYYY-MM-DD' })
  to?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(30)
  @ValidateNested({ each: true })
  @Type(() => CategoryFilterDto)
  categories?: CategoryFilterDto[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(30)
  @ValidateNested({ each: true })
  @Type(() => NumberRangeDto)
  numberRanges?: NumberRangeDto[];
}

export class AnalyticsQueryDto {
  @IsOptional()
  @IsString()
  xColumn?: string;

  @IsOptional()
  @IsString()
  yColumn?: string;

  @IsOptional()
  @IsIn(AGGREGATIONS as unknown as string[])
  aggregation?: Aggregation;

  @IsOptional()
  @IsIn(['day', 'month', 'year'])
  granularity?: 'day' | 'month' | 'year';

  @IsOptional()
  @ValidateNested()
  @Type(() => FiltersDto)
  filters?: FiltersDto;
}

export class RowsQueryDto {
  @IsOptional()
  @ValidateNested()
  @Type(() => FiltersDto)
  filters?: FiltersDto;

  @IsOptional()
  @IsInt()
  @Min(1)
  page?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;
}

export class ExportDto {
  @IsOptional()
  @ValidateNested()
  @Type(() => FiltersDto)
  filters?: FiltersDto;
}
