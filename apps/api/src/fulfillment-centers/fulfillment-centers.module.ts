import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { FulfillmentCenterWorkerService } from './fulfillment-center-worker.service';
import { FulfillmentCentersController } from './fulfillment-centers.controller';
import { FulfillmentCentersService } from './fulfillment-centers.service';

@Module({
  imports: [PrismaModule],
  controllers: [FulfillmentCentersController],
  providers: [FulfillmentCentersService, FulfillmentCenterWorkerService],
})
export class FulfillmentCentersModule {}
