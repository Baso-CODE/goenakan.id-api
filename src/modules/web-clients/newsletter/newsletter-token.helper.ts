import { createHash, createHmac, randomBytes } from "node:crypto";

export const CONFIRMATION_TTL_MS = 24 * 60 * 60 * 1000;

export const CONFIRMATION_COOLDOWN_MS = 5 * 60 * 1000;

export function hashNewsletterToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function generateNewsletterToken() {
  const token = randomBytes(32).toString("hex");

  return {
    token,
    hash: hashNewsletterToken(token),
  };
}

export function isValidNewsletterToken(token: unknown): token is string {
  return typeof token === "string" && /^[a-f0-9]{64}$/.test(token);
}
export function createNewsletterUnsubscribeToken(
  subscriberId: string,
  subscribedAt: Date,
): string {
  const secret = process.env.NEWSLETTER_TOKEN_SECRET;

  if (!secret || secret.length < 32) {
    throw new Error("Newsletter token secret is not configured.");
  }

  return createHmac("sha256", secret)
    .update(
      `newsletter:unsubscribe:${subscriberId}:${subscribedAt.toISOString()}`,
    )
    .digest("hex");
}
