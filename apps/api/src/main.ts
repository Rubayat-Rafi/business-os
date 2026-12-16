import "reflect-metadata";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { NestFactory } from "@nestjs/core";
import type { INestApplication } from "@nestjs/common";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { DocumentBuilder, SwaggerModule } from "@nestjs/swagger";
import type { NextFunction, Request, Response } from "express";
import { AppModule } from "./app.module.js";

function findWebDistDir(): string | null {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(process.cwd(), "apps/web/dist"),
    path.resolve(here, "../../web/dist"),
    path.resolve(here, "../../../apps/web/dist"),
  ];
  return candidates.find((dir) => fs.existsSync(path.join(dir, "index.html"))) ?? null;
}

export async function createConfiguredApp(): Promise<INestApplication> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { logger: ["error", "warn", "log"] });
  // Uploads arrive as base64 JSON. A 15 MB file is about 20 MB of base64; the default limit is 100 KB.
  app.useBodyParser("json", { limit: "25mb" });
  app.setGlobalPrefix("api/v1");

  const allowedOrigins = (process.env.WEB_ORIGIN ?? "http://localhost:5173")
    .split(",")
    .map((o) => o.trim())
    .filter(Boolean);
  app.enableCors({
    origin: allowedOrigins.includes("*") ? true : allowedOrigins.length === 1 ? allowedOrigins[0] : allowedOrigins,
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

  const webDistDir = findWebDistDir();
  if (webDistDir && (process.env.SERVE_WEB === "true" || process.env.NODE_ENV === "production")) {
    app.useStaticAssets(webDistDir);
    const expressApp = app.getHttpAdapter().getInstance();
    expressApp.use((req: Request, res: Response, next: NextFunction) => {
      if (req.method !== "GET" || req.path.startsWith("/api")) {
        next();
        return;
      }
      res.sendFile(path.join(webDistDir, "index.html"));
    });
  }

  return app;
}

async function bootstrap(): Promise<void> {
  const app = await createConfiguredApp();
  const port = Number(process.env.PORT ?? "3001");
  await app.listen(port, "0.0.0.0");
  console.log(`BusinessOS API listening on http://0.0.0.0:${port}/api/v1 (OpenAPI at /api/v1/docs)`);
}

const isDirectExecution = process.argv[1]?.endsWith("main.ts") || process.argv[1]?.endsWith("main.js");
if (isDirectExecution) {
  bootstrap().catch((err) => {
    console.error("Failed to start BusinessOS API:", err);
    process.exit(1);
  });
}
