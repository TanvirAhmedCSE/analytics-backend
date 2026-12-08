import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Res,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Throttle } from '@nestjs/throttler';
import { Role } from '@prisma/client';
import type { Response } from 'express';
import { memoryStorage } from 'multer';
import { CurrentUser } from '../auth/current-user.decorator';
import type { AuthUser } from '../auth/current-user.decorator';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { Roles } from '../auth/roles.decorator';
import { RolesGuard } from '../auth/roles.guard';
import { DatasetsService } from './datasets.service';
import { AnalyticsQueryDto, ExportDto, RowsQueryDto, UploadDatasetDto } from './datasets.dto';
import { MAX_FILE_BYTES } from './dataset.types';

// Every route needs a logged-in user. Routes with @Roles(Role.ADMIN) are Admin-only.
@Controller('datasets')
@UseGuards(JwtAuthGuard, RolesGuard)
export class DatasetsController {
  constructor(private readonly datasets: DatasetsService) {}

  @Get()
  list() {
    return this.datasets.list();
  }

  // The file is kept in memory only (never written to disk), parsed, and stored as JSON rows
  @Post()
  @Roles(Role.ADMIN)
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @UseInterceptors(
    FileInterceptor('file', {
      storage: memoryStorage(),
      limits: { fileSize: MAX_FILE_BYTES, files: 1 },
    }),
  )
  upload(
    @CurrentUser() user: AuthUser,
    @UploadedFile() file: Express.Multer.File,
    @Body() dto: UploadDatasetDto,
  ) {
    return this.datasets.createFromUpload(user.id, file, dto);
  }

  @Get(':id')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.datasets.get(id);
  }

  @Delete(':id')
  @Roles(Role.ADMIN)
  remove(@Param('id', ParseUUIDPipe) id: string) {
    return this.datasets.remove(id);
  }

  @Post(':id/analytics')
  analytics(@Param('id', ParseUUIDPipe) id: string, @Body() dto: AnalyticsQueryDto) {
    return this.datasets.analytics(id, dto);
  }

  @Post(':id/rows')
  rows(@Param('id', ParseUUIDPipe) id: string, @Body() dto: RowsQueryDto) {
    return this.datasets.rows(id, dto);
  }

  @Post(':id/export')
  @Roles(Role.ADMIN)
  async exportCsv(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ExportDto,
    @Res() res: Response,
  ) {
    const { filename, csv } = await this.datasets.exportCsv(id, dto);
    res.set({
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${filename}"`,
    });
    res.send(csv);
  }
}
