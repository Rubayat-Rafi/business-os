import { BadRequestException, Body, Controller, Get, Inject, Post } from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { z } from "zod";
import { CurrentPrincipal, PublicRoute } from "../common/decorators.js";
import type { AuthenticatedPrincipal } from "../common/auth.types.js";
import { AuthService } from "./auth.service.js";

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
  organizationId: z.string().uuid().optional(),
});

const switchOrgSchema = z.object({
  organizationId: z.string().uuid(),
});

@ApiTags("Auth & Identity")
@Controller()
export class AuthController {
  constructor(@Inject(AuthService) private readonly authService: AuthService) {}

  @PublicRoute()
  @Post("auth/login")
  async login(@Body() body: unknown) {
    const parsed = loginSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.flatten());
    }
    return this.authService.login(parsed.data.email, parsed.data.password, parsed.data.organizationId);
  }

  @ApiBearerAuth()
  @Post("auth/switch-organization")
  async switchOrganization(@CurrentPrincipal() principal: AuthenticatedPrincipal, @Body() body: unknown) {
    const parsed = switchOrgSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.flatten());
    }
    return this.authService.switchOrganization(principal, parsed.data.organizationId);
  }

  @ApiBearerAuth()
  @Get("me")
  async me(@CurrentPrincipal() principal: AuthenticatedPrincipal) {
    return this.authService.getMe(principal);
  }
}
