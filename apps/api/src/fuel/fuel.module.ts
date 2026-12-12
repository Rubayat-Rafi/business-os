import { Module } from "@nestjs/common";
import { MetadataModule } from "../metadata/metadata.module.js";
import { FuelController } from "./fuel.controller.js";

@Module({
  imports: [MetadataModule],
  controllers: [FuelController],
})
export class FuelModule {}
