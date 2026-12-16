import { MiddlewareConsumer, Module, NestModule } from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import { AdminModule } from "./admin/admin.module.js";
import { AuthModule } from "./auth/auth.module.js";
import { ChatbotModule } from "./chatbot/chatbot.module.js";
import { AuthAndRbacGuard } from "./common/auth.guard.js";
import { CorrelationMiddleware } from "./common/correlation.middleware.js";
import { DashboardModule } from "./dashboard/dashboard.module.js";
import { DocumentsModule } from "./documents/documents.module.js";
import { FuelModule } from "./fuel/fuel.module.js";
import { IntakeModule } from "./intake/intake.module.js";
import { IntegrationsModule } from "./integrations/integrations.module.js";
import { InventoryModule } from "./inventory/inventory.module.js";
import { LocationsModule } from "./locations/locations.module.js";
import { MetadataModule } from "./metadata/metadata.module.js";
import { OcrRecordsModule } from "./ocr-records/ocr-records.module.js";
import { OrganizationsModule } from "./organizations/organizations.module.js";
import { PrismaModule } from "./prisma/prisma.module.js";
import { QueueModule } from "./queue/queue.module.js";
import { ReviewModule } from "./review/review.module.js";
import { StorageModule } from "./storage/storage.module.js";
import { WorkflowsModule } from "./workflows/workflows.module.js";
import { WorkforceModule } from "./workforce/workforce.module.js";

@Module({
  imports: [
    PrismaModule,
    StorageModule,
    QueueModule,
    AuthModule,
    OrganizationsModule,
    LocationsModule,
    MetadataModule,
    DocumentsModule,
    FuelModule,
    InventoryModule,
    WorkforceModule,
    DashboardModule,
    IntakeModule,
    OcrRecordsModule,
    IntegrationsModule,
    ReviewModule,
    WorkflowsModule,
    ChatbotModule,
    AdminModule,
  ],
  providers: [
    {
      provide: APP_GUARD,
      useClass: AuthAndRbacGuard,
    },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(CorrelationMiddleware).forRoutes("{*path}");
  }
}
