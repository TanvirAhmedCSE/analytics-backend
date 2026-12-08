import { Module } from '@nestjs/common';
import { DatasetsController } from './datasets.controller';
import { DatasetsService } from './datasets.service';
import { DemoDataService } from './demo-data.service';

@Module({
  controllers: [DatasetsController],
  providers: [DatasetsService, DemoDataService],
})
export class DatasetsModule {}
