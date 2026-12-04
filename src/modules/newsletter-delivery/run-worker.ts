import "dotenv/config";
import "reflect-metadata";
import { container } from "tsyringe";
import { PrismaService } from "../prisma/prisma.service";
import { mailConfig } from "./campaign-mail";
import { delayMs, isEnabled } from "./delivery-policy";
import { NewsletterDeliveryWorker } from "./delivery.worker";
async function main() {
  if (!isEnabled()) {
    console.info("[NEWSLETTER] Delivery disabled.");
    return;
  }
  mailConfig();
  const interval = delayMs();
  const prisma = container.resolve(PrismaService);
  const worker = container.resolve(NewsletterDeliveryWorker);
  console.info("[NEWSLETTER] Worker started (single replica).");
  try {
    while (isEnabled()) {
      try {
        await worker.runOnce();
      } catch {
        console.error(
          "[NEWSLETTER] Worker cycle failed; inspect database/provider health.",
        );
      }
      await new Promise<void>((resolve) => setTimeout(resolve, interval));
    }
  } finally {
    await prisma.$disconnect();
  }
}
main().catch(() => {
  console.error("[NEWSLETTER] Worker startup failed. Verify configuration.");
  process.exitCode = 1;
});
