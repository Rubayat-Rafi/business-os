import { Module } from "@nestjs/common";
import { WorkforceController } from "./workforce.controller.js";

@Module({
  controllers: [WorkforceController],
})
export class WorkforceModule {}
