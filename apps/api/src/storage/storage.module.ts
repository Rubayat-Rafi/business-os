import { Global, Module } from "@nestjs/common";
import { LocalPrivateStorageService } from "./local-storage.service.js";

@Global()
@Module({
  providers: [LocalPrivateStorageService],
  exports: [LocalPrivateStorageService],
})
export class StorageModule {}
