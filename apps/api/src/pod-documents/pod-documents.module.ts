import { Module, forwardRef } from '@nestjs/common';
import { AsyncJobsModule } from '../async-jobs/async-jobs.module';
import { PrismaModule } from '../prisma/prisma.module';
import { PodDocumentsController } from './pod-documents.controller';
import { PodDocumentsService } from './pod-documents.service';
import { PodRendererService } from './pod-renderer.service';

@Module({
  imports: [PrismaModule, forwardRef(() => AsyncJobsModule)],
  controllers: [PodDocumentsController],
  providers: [PodDocumentsService, PodRendererService],
  exports: [PodDocumentsService],
})
export class PodDocumentsModule {}
