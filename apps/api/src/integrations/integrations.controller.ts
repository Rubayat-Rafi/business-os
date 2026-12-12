import { Controller, Get, Inject, NotFoundException, Param, Post } from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { MockEmailIngestionAdapter, MockPosAdapter, createAiProviderFromEnv } from "@businessos/integrations";
import { ERROR_CODES, PERMISSIONS } from "@businessos/shared";
import { CurrentPrincipal, RequirePermissions, RequireTenantScope } from "../common/decorators.js";
import type { AuthenticatedPrincipal } from "../common/auth.types.js";
import { PrismaService } from "../prisma/prisma.service.js";

@ApiTags("Integrations (Mock & Adapter Registry)")
@ApiBearerAuth()
@RequireTenantScope()
@Controller("integrations")
export class IntegrationsController {
  private readonly posAdapter = new MockPosAdapter();
  private readonly emailAdapter = new MockEmailIngestionAdapter();
  // The same AI setting the document reader uses, so this page reports what uploads really do.
  private readonly aiAdapter = createAiProviderFromEnv();

  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  @RequirePermissions(PERMISSIONS.ORG_READ)
  @Get()
  async listConnections(@CurrentPrincipal() principal: AuthenticatedPrincipal) {
    const rows = await this.prisma.integrationConnection.findMany({
      where: { organizationId: principal.organizationId! },
      orderBy: { createdAt: "asc" },
    });
    return {
      connections: rows,
      availableMockAdapters: [
        { category: "pos", providerKey: this.posAdapter.providerKey, isMock: this.posAdapter.isMock },
        { category: "email", providerKey: this.emailAdapter.providerKey, isMock: this.emailAdapter.isMock },
        { category: "ai", providerKey: this.aiAdapter.providerName, isMock: this.aiAdapter.isMock },
      ],
    };
  }

  @RequirePermissions(PERMISSIONS.INTEGRATION_CONNECT)
  @Post(":id/test")
  async testConnection(@CurrentPrincipal() principal: AuthenticatedPrincipal, @Param("id") id: string) {
    const conn = await this.prisma.integrationConnection.findFirst({
      where: { id, organizationId: principal.organizationId! },
    });
    if (!conn) {
      throw new NotFoundException({ code: ERROR_CODES.RESOURCE_NOT_FOUND, message: "Integration connection not found" });
    }
    if (conn.category === "pos") {
      return this.posAdapter.testConnection();
    }
    if (conn.category === "email") {
      return this.emailAdapter.health(conn.id);
    }
    return { ok: true, isMock: true, message: "Mock adapter ready" };
  }
}
