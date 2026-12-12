import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import type { INestApplication } from "@nestjs/common";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { DocumentBuilder, SwaggerModule } from "@nestjs/swagger";
import { AppModule } from "./app.module.js";

export async function createConfiguredApp(): Promise<INestApplication> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { logger: ["error", "warn", "log"] });
  // Uploads arrive as base64 JSON. A 15 MB file is about 20 MB of base64; the default limit is 100 KB.
  app.useBodyParser("json", { limit: "25mb" });
  app.setGlobalPrefix("api/v1");
  app.enableCors({
    origin: process.env.WEB_ORIGIN ?? "http://localhost:5173",
    credentials: true,
  });

  const swaggerConfig = new DocumentBuilder()
    .setTitle("BusinessOS API")
    .setDescription("Configurable multi-tenant SMB operating system API (v1)")
    .setVersion("0.1.0")
    .addBearerAuth()
    .build();

  const document = SwaggerModule.createDocument(app, swaggerConfig);
  SwaggerModule.setup("api/v1/docs", app, document);

  return app;
}

async function bootstrap(): Promise<void> {
  const app = await createConfiguredApp();
  const port = Number(process.env.PORT ?? "3001");
  await app.listen(port);
  console.log(`BusinessOS API listening on http://localhost:${port}/api/v1 (OpenAPI at /api/v1/docs)`);
}

const isDirectExecution = process.argv[1]?.endsWith("main.ts") || process.argv[1]?.endsWith("main.js");
if (isDirectExecution) {
  bootstrap().catch((err) => {
    console.error("Failed to start BusinessOS API:", err);
    process.exit(1);
  });
}
