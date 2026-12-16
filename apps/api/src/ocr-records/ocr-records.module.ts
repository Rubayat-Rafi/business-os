import { Module } from "@nestjs/common";
import { FuelModule } from "../fuel/fuel.module.js";
import { OcrRecordsController } from "./ocr-records.controller.js";

@Module({
  imports: [FuelModule],
  controllers: [OcrRecordsController],
})
export class OcrRecordsModule {}
