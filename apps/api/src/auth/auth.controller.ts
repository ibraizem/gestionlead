import {
  Body,
  Controller,
  Get,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { AuthService } from './auth.service.js';

@Controller('auth')
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  @Get('session')
  getSession(@Req() request: Request) {
    return this.authService.getSession(request.headers.cookie);
  }

  @Post('setup')
  async setup(
    @Body() body: unknown,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    const result = await this.authService.setup(body, request);
    response.setHeader('Set-Cookie', result.cookie);
    return { user: result.user, csrf: result.csrf };
  }

  @Post('login')
  async login(
    @Body() body: unknown,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    const result = await this.authService.login(body, request);
    response.setHeader('Set-Cookie', result.cookie);
    return { user: result.user, csrf: result.csrf };
  }

  @Post('logout')
  async logout(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    const result = await this.authService.logout(request);
    response.setHeader('Set-Cookie', result.cookie);
    return { ok: true };
  }

  @Post('password')
  changePassword(
    @Body() body: unknown,
    @Req() request: Request,
  ) {
    return this.authService.changePassword(request, body);
  }
}
