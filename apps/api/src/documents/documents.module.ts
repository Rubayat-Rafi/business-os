import { Module } from "@nestjs/common";
import { MetadataModule } from "../metadata/metadata.module.js";
import { DocumentsController } from "./documents.controller.js";
import { ObligationsController } from "./obligations.controller.js";

@Module({
  imports: [MetadataModule],
  controllers: [DocumentsController, ObligationsController],
})
export class DocumentsModule {}
