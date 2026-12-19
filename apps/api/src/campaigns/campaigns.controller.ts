import { Body, Controller, Delete, Get, Param, Patch, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { CampaignsService } from './campaigns.service.js';

@Controller('campaigns')
export class CampaignsController {
  constructor(private readonly campaigns: CampaignsService) {}

  @Get()
  list(@Req() request: Request) {
    return this.campaigns.list(request);
  }

  @Post()
  create(@Req() request: Request, @Body() body: unknown) {
    return this.campaigns.create(request, body);
  }

  @Get(':id')
  get(@Req() request: Request, @Param('id') id: string) {
    return this.campaigns.get(request, id);
  }

  @Patch(':id')
  update(@Req() request: Request, @Param('id') id: string, @Body() body: unknown) {
    return this.campaigns.update(request, id, body);
  }

  @Post(':id/copy')
  copy(@Req() request: Request, @Param('id') id: string) {
    return this.campaigns.copy(request, id);
  }

  @Post(':id/leads/import')
  importLeads(@Req() request: Request, @Param('id') id: string, @Body() body: unknown) {
    return this.campaigns.importLeads(request, id, body);
  }

  @Delete(':id')
  archive(@Req() request: Request, @Param('id') id: string) {
    return this.campaigns.archive(request, id);
  }
}
