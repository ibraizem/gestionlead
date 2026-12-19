import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import { LeadsService } from './leads.service.js';

@Controller()
export class LeadsController {
  constructor(private readonly leadsService: LeadsService) {}

  @Get('leads')
  listLeads(@Req() request: Request) {
    return this.leadsService.listLeads(request);
  }

  @Get('statuses')
  listStatuses(@Req() request: Request) {
    return this.leadsService.listStatuses(request);
  }

  @Get('overview')
  getOverview(@Req() request: Request) {
    return this.leadsService.getOverview(request);
  }

  @Post('leads/import')
  importLeads(@Req() request: Request, @Body() body: unknown) {
    return this.leadsService.importLeads(request, body);
  }

  @Post('leads/distribute')
  distribute(@Req() request: Request) {
    return this.leadsService.distribute(request);
  }

  @Post('leads/:id/assign')
  assignLead(
    @Req() request: Request,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return this.leadsService.assignLead(request, id, body);
  }

  @Post('leads/:id/calls/start')
  startCall(@Req() request: Request, @Param('id') id: string) {
    return this.leadsService.startCall(request, id);
  }

  @Post('leads/:id/calls/:callId/finish')
  finishCall(
    @Req() request: Request,
    @Param('id') leadId: string,
    @Param('callId') callId: string,
    @Body() body: unknown,
  ) {
    return this.leadsService.finishCall(request, leadId, callId, body);
  }

  @Post('leads/:id/calls/:callId/cancel')
  cancelCall(
    @Req() request: Request,
    @Param('id') leadId: string,
    @Param('callId') callId: string,
  ) {
    return this.leadsService.cancelCall(request, leadId, callId);
  }

  @Post('leads/:id/notes')
  addNote(
    @Req() request: Request,
    @Param('id') leadId: string,
    @Body() body: unknown,
  ) {
    return this.leadsService.addNote(request, leadId, body);
  }
}
