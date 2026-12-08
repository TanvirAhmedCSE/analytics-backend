import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { DatasetsService } from './datasets.service';
import { inferSchema, normalizeRows } from './dataset-parser';

function mulberry32(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Creates a built-in demo survey the first time the app starts,
// so a visitor sees charts right after logging in.
@Injectable()
export class DemoDataService implements OnApplicationBootstrap {
  private readonly logger = new Logger(DemoDataService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly datasets: DatasetsService,
  ) {}

  async onApplicationBootstrap() {
    try {
      const existing = await this.prisma.dataset.count({ where: { isDemo: true } });
      if (existing > 0) return;

      const rand = mulberry32(42);
      const pick = <T>(arr: T[]): T => arr[Math.floor(rand() * arr.length)];
      const departments = ['Sales', 'Engineering', 'Support', 'HR', 'Marketing'];
      const cities = ['Dhaka', 'Chittagong', 'Rajshahi', 'Khulna', 'Sylhet'];
      const today = new Date();
      const todayUtc = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());

      const raw: Record<string, unknown>[] = [];
      for (let i = 0; i < 500; i++) {
        const r = rand();
        const rating = r < 0.05 ? 1 : r < 0.15 ? 2 : r < 0.35 ? 3 : r < 0.7 ? 4 : 5;
        const daysAgo = Math.floor(rand() * 120);
        raw.push({
          respondent: `R-${String(i + 1).padStart(4, '0')}`,
          submitted_at: new Date(todayUtc - daysAgo * 86400000).toISOString().slice(0, 10),
          department: pick(departments),
          city: pick(cities),
          gender: pick(['Male', 'Female']),
          age: 18 + Math.floor(rand() * 43),
          rating,
          response_time_min: Math.round(2 + rand() * 18),
          completed: rand() < 0.88 ? 'Yes' : 'No',
        });
      }

      const { names, rows } = normalizeRows(raw);
      const { columns, rows: typed } = inferSchema(names, rows);
      await this.datasets.createFromRows({
        name: 'Customer Satisfaction Survey (Demo)',
        description: 'Built-in demo dataset with 500 generated survey responses.',
        columns,
        rows: typed,
        isDemo: true,
        createdById: null,
      });
      this.logger.log('Demo dataset created');
    } catch (err) {
      this.logger.error(`Could not create the demo dataset: ${(err as Error).message}`);
    }
  }
}
