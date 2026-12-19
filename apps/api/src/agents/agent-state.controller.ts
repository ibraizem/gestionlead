import { Body, Controller, Get, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { AgentStateService } from './agent-state.service.js';

@Controller('agents')
export class AgentStateController {
  constructor(private readonly agentStateService: AgentStateService) {}

  @Get('me/state')
  getMyState(@Req() request: Request) {
    return this.agentStateService.getMyState(request);
  }

  @Post('me/state')
  setMyState(@Req() request: Request, @Body() body: unknown) {
    return this.agentStateService.setMyState(request, body);
  }

  @Get('states')
  listStates(@Req() request: Request) {
    return this.agentStateService.listStates(request);
  }
}
