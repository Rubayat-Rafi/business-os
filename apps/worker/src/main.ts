import { PrismaClient } from "@prisma/client";
import { WorkerEngine } from "./worker.engine.js";

async function main(): Promise<void> {
  const prisma = new PrismaClient();
  await prisma.$connect();
  const engine = new WorkerEngine(prisma);
  const stubs = await engine.checkIntegrationStubs();
  console.log("BusinessOS Worker started", stubs);

  const runOnce = process.argv.includes("--once");
  if (runOnce) {
    const res = await engine.processNextBatch();
    console.log("Worker single-batch result:", res);
    await prisma.$disconnect();
    return;
  }

  const intervalMs = Number(process.env.WORKER_POLL_MS ?? "5000");
  const timer = setInterval(() => {
    engine.processNextBatch().catch((err) => {
      console.error("Worker batch error:", err);
    });
  }, intervalMs);

  const shutdown = async () => {
    clearInterval(timer);
    await prisma.$disconnect();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((err) => {
  console.error("Worker fatal error:", err);
  process.exit(1);
});
