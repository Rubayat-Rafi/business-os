import { PrismaClient } from "@prisma/client";
import { ensureCoreModules } from "../prisma/core-modules.js";
import { hashPassword } from "../apps/api/src/common/crypto.js";

const prisma = new PrismaClient();
async function main(): Promise<void> {
  const email = process.env.BOOTSTRAP_FOUNDER_EMAIL?.trim().toLowerCase();
  if (!email || !email.includes("@")) throw new Error("Set BOOTSTRAP_FOUNDER_EMAIL");
  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing && !existing.isPlatformAdmin) throw new Error("The bootstrap email belongs to an existing non-founder account");
  if (!existing) {
    const password = process.env.BOOTSTRAP_FOUNDER_PASSWORD;
    if (!password || password.length < 16) throw new Error("Set BOOTSTRAP_FOUNDER_PASSWORD to at least 16 characters");
    await prisma.user.create({ data: {
      email,
      displayName: process.env.BOOTSTRAP_FOUNDER_NAME ?? "Platform administrator",
      passwordHash: hashPassword(password),
      isPlatformAdmin: true,
    } });
  }
  await ensureCoreModules(prisma);
  console.log("Founder account and core modules are ready.");
}
main().catch((error) => {
  console.error(error instanceof Error ? error.message : "Bootstrap failed");
  process.exitCode = 1;
}).finally(() => prisma.$disconnect());
