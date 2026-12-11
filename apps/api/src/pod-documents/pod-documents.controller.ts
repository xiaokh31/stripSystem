import {
  Body,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Post,
  Query,
  Res,
  StreamableFile,
} from '@nestjs/common';
import type { Response } from 'express';
import { CurrentUser, RequirePermissions } from '../auth/auth.decorators';
import type { AuthenticatedUser } from '../auth/auth-user';
import { ROUTE_PERMISSIONS } from '../auth/route-permissions';
import { contentDispositionAttachment } from '../common/upload-filename';
import {
  ListPodDocumentsQueryDto,
  PodCandidatesQueryDto,
  SavePodDocumentDto,
  SavePodRevisionDto,
  VoidPodDocumentDto,
  type PodCandidatesResponseDto,
  type PodDocumentDetailResponseDto,
  type PodDocumentListResponseDto,
  type PodDocumentResponseDto,
  type PodFileDownload,
  type PodRevisionResponseDto,
} from './dto/pod-document.dto';
import { PodDocumentsService } from './pod-documents.service';

@Controller('pod-documents')
export class PodDocumentsController {
  constructor(private readonly service: PodDocumentsService) {}

  @Get()
  @RequirePermissions(...ROUTE_PERMISSIONS.podDocuments.read)
  list(
    @Query() query: ListPodDocumentsQueryDto,
  ): Promise<PodDocumentListResponseDto> {
    return this.service.list(query);
  }

  @Get('candidates')
  @RequirePermissions(...ROUTE_PERMISSIONS.podDocuments.create)
  candidates(
    @Query() query: PodCandidatesQueryDto,
  ): Promise<PodCandidatesResponseDto> {
    return this.service.candidates(query);
  }

  @Post()
  @RequirePermissions(...ROUTE_PERMISSIONS.podDocuments.create)
  create(
    @Body() dto: SavePodDocumentDto,
    @CurrentUser() actor: AuthenticatedUser,
  ): Promise<PodDocumentResponseDto> {
    return this.service.create(dto, actor);
  }

  @Get(':id')
  @RequirePermissions(...ROUTE_PERMISSIONS.podDocuments.read)
  detail(@Param('id') id: string): Promise<PodDocumentDetailResponseDto> {
    return this.service.detail(id);
  }

  @Post(':id/revisions')
  @RequirePermissions(...ROUTE_PERMISSIONS.podDocuments.update)
  revise(
    @Param('id') id: string,
    @Body() dto: SavePodRevisionDto,
    @CurrentUser() actor: AuthenticatedUser,
  ): Promise<PodDocumentResponseDto> {
    return this.service.revise(id, dto, actor);
  }

  @Get(':id/revisions/:revisionNo')
  @RequirePermissions(...ROUTE_PERMISSIONS.podDocuments.read)
  revision(
    @Param('id') id: string,
    @Param('revisionNo', ParseIntPipe) revisionNo: number,
  ): Promise<PodRevisionResponseDto> {
    return this.service.revision(id, revisionNo);
  }

  @Post(':id/revisions/:revisionNo/generate')
  @RequirePermissions(...ROUTE_PERMISSIONS.podDocuments.update)
  generate(
    @Param('id') id: string,
    @Param('revisionNo', ParseIntPipe) revisionNo: number,
    @CurrentUser() actor: AuthenticatedUser,
  ): Promise<PodRevisionResponseDto> {
    return this.service.generate(id, revisionNo, actor);
  }

  @Get(':id/revisions/:revisionNo/pdf')
  @RequirePermissions(...ROUTE_PERMISSIONS.podDocuments.read)
  async downloadPdf(
    @Param('id') id: string,
    @Param('revisionNo', ParseIntPipe) revisionNo: number,
    @CurrentUser() actor: AuthenticatedUser,
    @Res({ passthrough: true }) response: Response,
  ): Promise<StreamableFile> {
    return this.send(
      response,
      await this.service.download(id, revisionNo, 'PDF', actor),
    );
  }

  @Get(':id/revisions/:revisionNo/xlsx')
  @RequirePermissions(...ROUTE_PERMISSIONS.podDocuments.read)
  async downloadXlsx(
    @Param('id') id: string,
    @Param('revisionNo', ParseIntPipe) revisionNo: number,
    @CurrentUser() actor: AuthenticatedUser,
    @Res({ passthrough: true }) response: Response,
  ): Promise<StreamableFile> {
    return this.send(
      response,
      await this.service.download(id, revisionNo, 'XLSX', actor),
    );
  }

  /** Records a print request and returns the stored PDF of that revision. */
  @Post(':id/revisions/:revisionNo/print')
  @RequirePermissions(...ROUTE_PERMISSIONS.podDocuments.print)
  async print(
    @Param('id') id: string,
    @Param('revisionNo', ParseIntPipe) revisionNo: number,
    @CurrentUser() actor: AuthenticatedUser,
    @Res({ passthrough: true }) response: Response,
  ): Promise<StreamableFile> {
    return this.send(response, await this.service.print(id, revisionNo, actor));
  }

  @Post(':id/void')
  @RequirePermissions(...ROUTE_PERMISSIONS.podDocuments.void)
  void(
    @Param('id') id: string,
    @Body() dto: VoidPodDocumentDto,
    @CurrentUser() actor: AuthenticatedUser,
  ): Promise<PodDocumentResponseDto> {
    return this.service.void(id, dto.reason, actor);
  }

  private send(response: Response, file: PodFileDownload): StreamableFile {
    response.set({
      'Content-Disposition': contentDispositionAttachment(file.filename),
      'Content-Length': file.sizeBytes.toString(),
      'Content-Type': file.mimeType,
      'Cache-Control': 'no-store',
    });
    return new StreamableFile(file.buffer);
  }
}
