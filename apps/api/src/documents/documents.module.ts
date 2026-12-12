import { Module } from "@nestjs/common";
import { MetadataModule } from "../metadata/metadata.module.js";
import { DocumentsController } from "./documents.controller.js";

@Module({
  imports: [MetadataModule],
  controllers: [DocumentsController],
})
export class DocumentsModule {}
