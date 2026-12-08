import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { parseUpload } from './dataset-parser';
import { applyFilters, buildAnalytics, rowsToCsv } from './dataset-analytics';
import { AnalyticsQueryDto, ExportDto, RowsQueryDto, UploadDatasetDto } from './datasets.dto';
import { ColumnProfile, Row } from './dataset.types';

const INSERT_CHUNK = 1000;

@Injectable()
export class DatasetsService {
  constructor(private readonly prisma: PrismaService) {}

  list() {
    return this.prisma.dataset.findMany({
      orderBy: [{ isDemo: 'desc' }, { createdAt: 'desc' }],
      select: { id: true, name: true, description: true, rowCount: true, isDemo: true, createdAt: true },
    });
  }

  private async getOrFail(id: string) {
    const ds = await this.prisma.dataset.findUnique({ where: { id } });
    if (!ds) throw new NotFoundException('Dataset not found');
    return ds;
  }

  async get(id: string) {
    const ds = await this.getOrFail(id);
    return {
      id: ds.id,
      name: ds.name,
      description: ds.description,
      rowCount: ds.rowCount,
      isDemo: ds.isDemo,
      createdAt: ds.createdAt,
      columns: ds.columns as unknown as ColumnProfile[],
    };
  }

  private async loadRows(id: string): Promise<Row[]> {
    const rows = await this.prisma.datasetRow.findMany({
      where: { datasetId: id },
      select: { data: true },
      orderBy: { id: 'asc' },
    });
    return rows.map((r) => r.data as unknown as Row);
  }

  async createFromUpload(userId: string, file: Express.Multer.File | undefined, dto: UploadDatasetDto) {
    const { columns, rows } = parseUpload(file);
    const fallbackName = (file?.originalname ?? 'Dataset').replace(/\.(csv|json)$/i, '');
    const name = (dto.name?.trim() || fallbackName).slice(0, 120);
    const ds = await this.createFromRows({
      name,
      description: dto.description?.trim() || null,
      columns,
      rows,
      isDemo: false,
      createdById: userId,
    });
    return this.get(ds.id);
  }

  async createFromRows(input: {
    name: string;
    description: string | null;
    columns: ColumnProfile[];
    rows: Row[];
    isDemo: boolean;
    createdById: string | null;
  }) {
    return this.prisma.$transaction(
      async (tx) => {
        const ds = await tx.dataset.create({
          data: {
            name: input.name,
            description: input.description,
            columns: input.columns as unknown as Prisma.InputJsonValue,
            rowCount: input.rows.length,
            isDemo: input.isDemo,
            createdById: input.createdById,
          },
        });
        for (let i = 0; i < input.rows.length; i += INSERT_CHUNK) {
          await tx.datasetRow.createMany({
            data: input.rows.slice(i, i + INSERT_CHUNK).map((r) => ({
              datasetId: ds.id,
              data: r as Prisma.InputJsonObject,
            })),
          });
        }
        return ds;
      },
      { timeout: 120000, maxWait: 10000 },
    );
  }

  async remove(id: string) {
    const ds = await this.getOrFail(id);
    if (ds.isDemo) throw new BadRequestException('Demo datasets cannot be deleted');
    await this.prisma.dataset.delete({ where: { id } }); // rows are deleted by cascade
    return { ok: true };
  }

  async analytics(id: string, dto: AnalyticsQueryDto) {
    const ds = await this.getOrFail(id);
    const rows = await this.loadRows(id);
    return {
      datasetId: id,
      ...buildAnalytics(ds.columns as unknown as ColumnProfile[], rows, dto),
    };
  }

  async rows(id: string, dto: RowsQueryDto) {
    const ds = await this.getOrFail(id);
    const columns = ds.columns as unknown as ColumnProfile[];
    const filtered = applyFilters(await this.loadRows(id), columns, dto.filters);
    const page = dto.page ?? 1;
    const limit = dto.limit ?? 50;
    return {
      page,
      limit,
      total: filtered.length,
      columns,
      rows: filtered.slice((page - 1) * limit, page * limit),
    };
  }

  async exportCsv(id: string, dto: ExportDto) {
    const ds = await this.getOrFail(id);
    const columns = ds.columns as unknown as ColumnProfile[];
    const filtered = applyFilters(await this.loadRows(id), columns, dto.filters);
    const safeName = ds.name.replace(/[^a-z0-9_-]+/gi, '_').replace(/^_+|_+$/g, '') || 'dataset';
    return { filename: `${safeName}.csv`, csv: rowsToCsv(columns, filtered) };
  }
}
