import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Post,
  Req,
  Res,
  UnauthorizedException,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCookieAuth,
  ApiOperation,
  ApiTags,
  ApiTooManyRequestsResponse,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { CookieOptions, Request, Response } from 'express';
import type { AuthUser } from '../common/auth-user.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import { Public } from '../common/decorators/public.decorator.js';
import { ENV, type Env } from '../config/env.js';
import { AUTH_THROTTLE } from '../common/security.module.js';
import { AuthService, type PublicUser } from './auth.service.js';
import { LoginDto } from './dto/login.dto.js';
import { RegisterDto } from './dto/register.dto.js';
import { TokensService } from './tokens.service.js';

export const REFRESH_COOKIE = 'rt';
export const REFRESH_COOKIE_PATH = '/api/v1/auth';

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly tokens: TokensService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  @Public()
  @Throttle({ auth: AUTH_THROTTLE })
  @ApiTooManyRequestsResponse({ description: 'Too many attempts' })
  @Post('register')
  @ApiOperation({ summary: 'Create a CUSTOMER account and sign in' })
  async register(@Body() dto: RegisterDto, @Res({ passthrough: true }) res: Response) {
    const { user, accessToken, refreshToken } = await this.auth.register(dto);
    this.setRefreshCookie(res, refreshToken);
    return { accessToken, user };
  }

  @Public()
  @Throttle({ auth: AUTH_THROTTLE })
  @ApiTooManyRequestsResponse({ description: 'Too many attempts' })
  @Post('login')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Sign in; returns an access token and sets the refresh cookie' })
  async login(@Body() dto: LoginDto, @Res({ passthrough: true }) res: Response) {
    const { user, accessToken, refreshToken } = await this.auth.login(dto);
    this.setRefreshCookie(res, refreshToken);
    return { accessToken, user };
  }

  @Public()
  @Throttle({ auth: AUTH_THROTTLE })
  @ApiTooManyRequestsResponse({ description: 'Too many attempts' })
  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  @ApiCookieAuth('rt')
  @ApiOperation({ summary: 'Rotate the refresh cookie and return a new access token' })
  async refresh(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const raw = this.readRefreshCookie(req);
    if (!raw) throw new UnauthorizedException('Missing refresh token');
    const { userId, accessToken, refreshToken } = await this.tokens.rotate(raw);
    const user = await this.auth.me(userId);
    this.setRefreshCookie(res, refreshToken);
    return { accessToken, user };
  }

  @Public()
  @Post('logout')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiCookieAuth('rt')
  @ApiOperation({ summary: 'Revoke the refresh token family and clear the cookie' })
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<void> {
    const raw = this.readRefreshCookie(req);
    if (raw) await this.tokens.revokeFamilyByToken(raw);
    // Express 5 ignores maxAge/expires here; path and flags must match the original cookie.
    res.clearCookie(REFRESH_COOKIE, this.refreshCookieOptions());
  }

  @Get('me')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Current user' })
  me(@CurrentUser() user: AuthUser): Promise<PublicUser> {
    return this.auth.me(user.id);
  }

  private readRefreshCookie(req: Request): string | undefined {
    const value = (req.cookies as Record<string, unknown> | undefined)?.[REFRESH_COOKIE];
    return typeof value === 'string' && value.length > 0 ? value : undefined;
  }

  private setRefreshCookie(res: Response, refreshToken: string): void {
    res.cookie(REFRESH_COOKIE, refreshToken, this.refreshCookieOptions());
  }

  /** Shared with Task 5 (rotation) and logout (clearCookie needs the same path). */
  refreshCookieOptions(): CookieOptions {
    return {
      httpOnly: true,
      sameSite: 'strict',
      secure: this.env.NODE_ENV === 'production',
      path: REFRESH_COOKIE_PATH,
      maxAge: this.tokens.refreshTtlMs,
    };
  }
}
