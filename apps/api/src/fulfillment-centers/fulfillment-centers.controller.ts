import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { CurrentUser, RequirePermissions } from '../auth/auth.decorators';
import type { AuthenticatedUser } from '../auth/auth-user';
import { ROUTE_PERMISSIONS } from '../auth/route-permissions';
import { UTF8_MULTIPART_FILE_OPTIONS } from '../common/upload-filename';
import {
  CreateFulfillmentCenterDto,
  ListFulfillmentCentersQueryDto,
  UpdateFulfillmentCenterDto,
  type FulfillmentCenterAuditEventResponseDto,
  type FulfillmentCenterDeleteResponseDto,
  type FulfillmentCenterImportResponseDto,
  type FulfillmentCenterListResponseDto,
  type FulfillmentCenterResponseDto,
} from './dto/fulfillment-center.dto';
import { FulfillmentCentersService } from './fulfillment-centers.service';

@Controller('fulfillment-centers')
export class FulfillmentCentersController {
  constructor(private readonly service: FulfillmentCentersService) {}

  @Get()
  @RequirePermissions(...ROUTE_PERMISSIONS.fulfillmentCenters.read)
  list(
    @Query() query: ListFulfillmentCentersQueryDto,
  ): Promise<FulfillmentCenterListResponseDto> {
    return this.service.list(query);
  }

  @Post()
  @RequirePermissions(...ROUTE_PERMISSIONS.fulfillmentCenters.manage)
  create(
    @Body() dto: CreateFulfillmentCenterDto,
    @CurrentUser() actor: AuthenticatedUser,
  ): Promise<FulfillmentCenterResponseDto> {
    return this.service.create(dto, actor);
  }

  @Post('imports')
  @RequirePermissions(...ROUTE_PERMISSIONS.fulfillmentCenters.manage)
  @UseInterceptors(FileInterceptor('file', UTF8_MULTIPART_FILE_OPTIONS))
  previewImport(
    @UploadedFile() file: Express.Multer.File | undefined,
    @CurrentUser() actor: AuthenticatedUser,
  ): Promise<FulfillmentCenterImportResponseDto> {
    return this.service.previewImport(file, actor);
  }

  @Get('imports/:importId')
  @RequirePermissions(...ROUTE_PERMISSIONS.fulfillmentCenters.manage)
  getImport(
    @Param('importId') importId: string,
  ): Promise<FulfillmentCenterImportResponseDto> {
    return this.service.getImport(importId);
  }

  @Post('imports/:importId/confirm')
  @RequirePermissions(...ROUTE_PERMISSIONS.fulfillmentCenters.manage)
  confirmImport(
    @Param('importId') importId: string,
    @CurrentUser() actor: AuthenticatedUser,
  ): Promise<FulfillmentCenterImportResponseDto> {
    return this.service.confirmImport(importId, actor);
  }

  @Get(':id')
  @RequirePermissions(...ROUTE_PERMISSIONS.fulfillmentCenters.read)
  getById(@Param('id') id: string): Promise<FulfillmentCenterResponseDto> {
    return this.service.getById(id);
  }

  @Get(':id/audit-events')
  @RequirePermissions(...ROUTE_PERMISSIONS.fulfillmentCenters.read)
  auditEvents(
    @Param('id') id: string,
  ): Promise<{ items: FulfillmentCenterAuditEventResponseDto[] }> {
    return this.service.listAuditEvents(id);
  }

  @Patch(':id')
  @RequirePermissions(...ROUTE_PERMISSIONS.fulfillmentCenters.manage)
  update(
    @Param('id') id: string,
    @Body() dto: UpdateFulfillmentCenterDto,
    @CurrentUser() actor: AuthenticatedUser,
  ): Promise<FulfillmentCenterResponseDto> {
    return this.service.update(id, dto, actor);
  }

  @Post(':id/deactivate')
  @RequirePermissions(...ROUTE_PERMISSIONS.fulfillmentCenters.manage)
  deactivate(
    @Param('id') id: string,
    @CurrentUser() actor: AuthenticatedUser,
  ): Promise<FulfillmentCenterResponseDto> {
    return this.service.setActive(id, false, actor);
  }

  @Post(':id/activate')
  @RequirePermissions(...ROUTE_PERMISSIONS.fulfillmentCenters.manage)
  activate(
    @Param('id') id: string,
    @CurrentUser() actor: AuthenticatedUser,
  ): Promise<FulfillmentCenterResponseDto> {
    return this.service.setActive(id, true, actor);
  }

  @Delete(':id')
  @RequirePermissions(...ROUTE_PERMISSIONS.fulfillmentCenters.manage)
  delete(
    @Param('id') id: string,
    @CurrentUser() actor: AuthenticatedUser,
  ): Promise<FulfillmentCenterDeleteResponseDto> {
    return this.service.delete(id, actor);
  }
}
