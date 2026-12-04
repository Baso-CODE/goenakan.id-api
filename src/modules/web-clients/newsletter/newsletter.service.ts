import { Prisma, type NewsletterSubscriber } from "@prisma/client";
import {
  analyticsEnabled,
  trackableStatuses,
  trackingHash,
  validTrackingToken,
} from "../../newsletter-delivery/analytics";

import { injectable } from "tsyringe";

import { ApiError } from "../../../utils/api-error";
import { PrismaService } from "../../prisma/prisma.service";

import { SubscribeNewsletterDTO } from "./dto/subscribe-newsletter.dto";

import { NewsletterMailService } from "./newsletter-mail.service";

import {
  CONFIRMATION_COOLDOWN_MS,
  CONFIRMATION_TTL_MS,
  createNewsletterUnsubscribeToken,
  generateNewsletterToken,
  hashNewsletterToken,
} from "./newsletter-token.helper";

const NEWSLETTER_CONSENT_VERSION = "newsletter-consent-v1";

@injectable()
export class NewsletterService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly mailService: NewsletterMailService,
  ) {}

  // ==========================================
  // 1. SUBSCRIBE / RESEND / RESUBSCRIBE
  // ==========================================
  async subscribe(data: SubscribeNewsletterDTO): Promise<void> {
    const email = data.email.trim().toLowerCase();

    const locale = data.locale ?? "id";

    const now = new Date();

    const expiresAt = new Date(now.getTime() + CONFIRMATION_TTL_MS);

    const { token, hash } = generateNewsletterToken();

    let subscriber: NewsletterSubscriber | null =
      await this.prisma.newsletterSubscriber.findUnique({
        where: { email },
      });

    // ----------------------------------------
    // A. NEW SUBSCRIBER
    // ----------------------------------------
    if (!subscriber) {
      try {
        subscriber = await this.prisma.newsletterSubscriber.create({
          data: {
            email,
            locale,

            status: "PENDING",
            source: "WEBSITE",

            consentAt: now,

            consentVersion: NEWSLETTER_CONSENT_VERSION,

            confirmationTokenHash: hash,
            confirmationExpiresAt: expiresAt,
            confirmationSentAt: now,
          },
        });
      } catch (error) {
        if (
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === "P2002"
        ) {
          // Request paralel sudah membuat subscriber.
          // Jangan mengirim email duplikat.
          return;
        }

        throw error;
      }
    } else {
      // ----------------------------------------
      // B. EXISTING SUBSCRIBER
      // ----------------------------------------
      if (
        subscriber.status === "SUBSCRIBED" ||
        subscriber.status === "BOUNCED"
      ) {
        return;
      }

      const cooldownCutoff = new Date(now.getTime() - CONFIRMATION_COOLDOWN_MS);

      const isPending = subscriber.status === "PENDING";

      if (
        isPending &&
        subscriber.confirmationSentAt &&
        subscriber.confirmationSentAt > cooldownCutoff
      ) {
        return;
      }

      const updated = await this.prisma.newsletterSubscriber.updateMany({
        where: {
          id: subscriber.id,

          status: subscriber.status,

          confirmationTokenHash: subscriber.confirmationTokenHash,

          confirmationSentAt: subscriber.confirmationSentAt,

          updatedAt: subscriber.updatedAt,
        },

        data: {
          locale,
          status: "PENDING",

          confirmationTokenHash: hash,
          confirmationExpiresAt: expiresAt,
          confirmationSentAt: now,

          // Unsubscribe token lama dibatalkan.
          unsubscribeTokenHash: null,

          ...(subscriber.status === "UNSUBSCRIBED" && {
            consentAt: now,

            consentVersion: NEWSLETTER_CONSENT_VERSION,

            subscribedAt: null,
          }),
        },
      });

      if (updated.count !== 1) {
        return;
      }
    }

    // ==========================================
    // 2. SEND CONFIRMATION EMAIL
    // ==========================================
    try {
      await this.mailService.sendConfirmationEmail({
        email,
        locale,
        token,
      });
    } catch (error: unknown) {
      const mailError = error as {
        name?: string;
        code?: string;
        responseCode?: number;
      } | null;

      console.error("[NEWSLETTER] Confirmation email delivery failed.", {
        subscriberId: subscriber.id,
        errorName: mailError?.name ?? "UnknownError",
        errorCode: mailError?.code ?? null,
        responseCode: mailError?.responseCode ?? null,
      });

      await this.prisma.newsletterSubscriber.updateMany({
        where: {
          id: subscriber.id,
          status: "PENDING",
          confirmationTokenHash: hash,
        },

        data: {
          confirmationTokenHash: null,
          confirmationExpiresAt: null,
        },
      });
    }
  }

  // ==========================================
  // 3. CONFIRM SUBSCRIPTION
  // ==========================================
  async confirmSubscription(token: string) {
    const tokenHash = hashNewsletterToken(token);

    const now = new Date();

    return this.prisma.$transaction(async (tx) => {
      const subscriber = await tx.newsletterSubscriber.findUnique({
        where: {
          confirmationTokenHash: tokenHash,
        },
      });

      if (
        !subscriber ||
        subscriber.status !== "PENDING" ||
        !subscriber.confirmationExpiresAt ||
        subscriber.confirmationExpiresAt <= now
      ) {
        throw new ApiError("Invalid or expired confirmation link.", 400);
      }

      const unsubscribeToken = createNewsletterUnsubscribeToken(
        subscriber.id,
        now,
      );

      const unsubscribeHash = hashNewsletterToken(unsubscribeToken);

      const updated = await tx.newsletterSubscriber.updateMany({
        where: {
          id: subscriber.id,

          status: "PENDING",

          confirmationTokenHash: tokenHash,

          confirmationExpiresAt: {
            gt: new Date(),
          },
        },

        data: {
          status: "SUBSCRIBED",

          subscribedAt: now,
          unsubscribedAt: null,

          confirmationTokenHash: null,
          confirmationExpiresAt: null,

          unsubscribeTokenHash: unsubscribeHash,
        },
      });

      if (updated.count !== 1) {
        throw new ApiError("Invalid or expired confirmation link.", 400);
      }

      return {
        unsubscribeToken,
      };
    });
  }

  // ==========================================
  // 4. SELF-SERVICE UNSUBSCRIBE
  // ==========================================
  async unsubscribe(token: string, trackingRef?: unknown): Promise<void> {
    const tokenHash = hashNewsletterToken(token);

    if (analyticsEnabled() && validTrackingToken(trackingRef)) {
      await this.prisma.$transaction(async (tx) => {
        const subscriber = await tx.newsletterSubscriber.findUnique({
          where: { unsubscribeTokenHash: tokenHash },
          select: { id: true, subscribedAt: true },
        });
        if (!subscriber) return;
        const updated = await tx.newsletterSubscriber.updateMany({
          where: {
            id: subscriber.id,
            unsubscribeTokenHash: tokenHash,
            status: "SUBSCRIBED",
          },
          data: {
            status: "UNSUBSCRIBED",
            unsubscribedAt: new Date(),
            confirmationTokenHash: null,
            confirmationExpiresAt: null,
            unsubscribeTokenHash: null,
          },
        });
        if (updated.count === 1 && subscriber.subscribedAt)
          await tx.newsletterCampaignRecipient.updateMany({
            where: {
              subscriberId: subscriber.id,
              subscriptionAt: subscriber.subscribedAt,
              trackingTokenHash: trackingHash(trackingRef),
              status: { in: trackableStatuses },
              oneClickUnsubscribedAt: null,
            },
            data: { oneClickUnsubscribedAt: new Date() },
          });
      });
      return;
    }
    await this.prisma.newsletterSubscriber.updateMany({
      where: {
        unsubscribeTokenHash: tokenHash,

        status: "SUBSCRIBED",
      },

      data: {
        status: "UNSUBSCRIBED",
        unsubscribedAt: new Date(),

        confirmationTokenHash: null,
        confirmationExpiresAt: null,
        unsubscribeTokenHash: null,
      },
    });

    // Response dibuat konsisten agar token
    // invalid tidak membocorkan informasi akun.
  }
}
