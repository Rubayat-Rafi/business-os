import { SetMetadata, createParamDecorator, ExecutionContext } from "@nestjs/common";
import type { Permission } from "@businessos/shared";
import type { AuthenticatedPrincipal } from "./auth.types.js";

export const PLATFORM_ADMIN_ONLY_KEY = "businessos:platform_admin_only";
export const REQUIRED_PERMISSIONS_KEY = "businessos:required_permissions";
export const PUBLIC_ROUTE_KEY = "businessos:public_route";
export const REQUIRE_TENANT_SCOPE_KEY = "businessos:require_tenant_scope";

export const PlatformAdminOnly = () => SetMetadata(PLATFORM_ADMIN_ONLY_KEY, true);
export const RequirePermissions = (...permissions: Permission[]) =>
  SetMetadata(REQUIRED_PERMISSIONS_KEY, permissions);
export const PublicRoute = () => SetMetadata(PUBLIC_ROUTE_KEY, true);
export const RequireTenantScope = () => SetMetadata(REQUIRE_TENANT_SCOPE_KEY, true);

export const CurrentPrincipal = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): AuthenticatedPrincipal => {
    const req = ctx.switchToHttp().getRequest<{ principal: AuthenticatedPrincipal }>();
    return req.principal;
  },
);
