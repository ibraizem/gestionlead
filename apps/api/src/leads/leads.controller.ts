import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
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

  @Get('callbacks/today')
  listCallbacksToday(@Req() request: Request) {
    return this.leadsService.listCallbacksToday(request);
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

  @Post('leads/:id/calls/:callId/telephony/answered')
  confirmTelephonyAnswered(
    @Req() request: Request,
    @Param('id') leadId: string,
    @Param('callId') callId: string,
  ) {
    return this.leadsService.confirmTelephonyAnswered(request, leadId, callId);
  }

  @Post('leads/:id/calls/:callId/telephony/ended')
  confirmTelephonyEnded(
    @Req() request: Request,
    @Param('id') leadId: string,
    @Param('callId') callId: string,
  ) {
    return this.leadsService.confirmTelephonyEnded(request, leadId, callId);
  }

  @Post('leads/:id/calls/:callId/hangup')
  hangupCall(
    @Req() request: Request,
    @Param('id') leadId: string,
    @Param('callId') callId: string,
  ) {
    return this.leadsService.hangupCall(request, leadId, callId);
  }

  @Post('leads/:id/notes')
  addNote(
    @Req() request: Request,
    @Param('id') leadId: string,
    @Body() body: unknown,
  ) {
    return this.leadsService.addNote(request, leadId, body);
  }

  @Post('callbacks/:id/cancel')
  cancelCallback(
    @Req() request: Request,
    @Param('id') callbackId: string,
  ) {
    return this.leadsService.cancelCallback(request, callbackId);
  }

  @Patch('leads/:id/status')
  updateLeadStatus(
    @Req() request: Request,
    @Param('id') leadId: string,
    @Body() body: unknown,
  ) {
    return this.leadsService.updateLeadStatus(request, leadId, body);
  }

  @Post('leads/:id/callbacks')
  scheduleCallback(
    @Req() request: Request,
    @Param('id') leadId: string,
    @Body() body: unknown,
  ) {
    return this.leadsService.scheduleCallback(request, leadId, body);
  }

  @Patch('leads/:id')
  updateLead(
    @Req() request: Request,
    @Param('id') leadId: string,
    @Body() body: unknown,
  ) {
    return this.leadsService.updateLead(request, leadId, body);
  }
}
