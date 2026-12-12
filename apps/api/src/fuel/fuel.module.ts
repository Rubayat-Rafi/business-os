import { Module } from "@nestjs/common";
import { MetadataModule } from "../metadata/metadata.module.js";
import { FuelAuditController } from "./fuel-audit.controller.js";
import { FuelFlowController } from "./fuel-flow.controller.js";
import { FuelFlowService } from "./fuel-flow.service.js";
import { FuelController } from "./fuel.controller.js";

@Module({
  imports: [MetadataModule],
  controllers: [FuelController, FuelAuditController, FuelFlowController],
  providers: [FuelFlowService],
  exports: [FuelFlowService],
})
export class FuelModule {}
