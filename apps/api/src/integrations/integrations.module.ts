import { Module } from "@nestjs/common";
import { EmailAutomationController } from "./email-automation.controller.js";
import { IntegrationsController } from "./integrations.controller.js";

@Module({
  controllers: [IntegrationsController, EmailAutomationController],
})
export class IntegrationsModule {}
