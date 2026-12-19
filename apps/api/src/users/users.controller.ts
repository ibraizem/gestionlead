import { Body, Controller, Get, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { AuthService } from '../auth/auth.service.js';

@Controller()
export class UsersController {
  constructor(private readonly authService: AuthService) {}

  @Get('users')
  listUsers(@Req() request: Request) {
    return this.authService.listUsers(request);
  }

  @Post('users')
  createUser(
    @Req() request: Request,
    @Body() body: unknown,
  ) {
    return this.authService.createUser(request, body);
  }

  @Get('agents')
  listAgents(@Req() request: Request) {
    return this.authService.listAgents(request);
  }
}
