import { resolve } from "node:path";
import nodemailer from "nodemailer";
import { injectable } from "tsyringe";
interface ConfirmationEmailInput {
  email: string;
  locale: "id" | "en";
  token: string;
}

@injectable()
export class NewsletterMailService {
  async sendConfirmationEmail({
    email,
    locale,
    token,
  }: ConfirmationEmailInput): Promise<void> {
    const host = process.env.NEWSLETTER_SMTP_HOST;

    const user = process.env.NEWSLETTER_SMTP_USER;

    const pass = process.env.NEWSLETTER_SMTP_PASS;

    const from = process.env.NEWSLETTER_FROM_EMAIL;

    const port = Number(process.env.NEWSLETTER_SMTP_PORT || 587);

    if (!host || !user || !pass || !from) {
      throw new Error("Newsletter SMTP is not configured.");
    }

    const transporter = nodemailer.createTransport({
      host,
      port,
      secure: port === 465,
      requireTLS: port !== 465,

      auth: {
        user,
        pass,
      },

      connectionTimeout: 10000,
      greetingTimeout: 10000,
      socketTimeout: 20000,
    });

    const siteUrl = new URL(
      process.env.NEWSLETTER_SITE_URL || "https://goenakan.id",
    );

    const confirmationUrl = new URL(`/${locale}/newsletter/confirm`, siteUrl);

    // Fragment tidak ikut terkirim dalam
    // HTTP request atau referrer server.
    confirmationUrl.hash = `token=${encodeURIComponent(token)}`;

    const link = confirmationUrl.toString();

    const isEn = locale === "en";

    const subject = isEn
      ? "Confirm your Goenakan newsletter subscription"
      : "Konfirmasi langganan newsletter Goenakan";

    const heading = isEn
      ? "You're almost subscribed!"
      : "Satu langkah lagi untuk berlangganan!";

    const message = isEn
      ? "Confirm your email address to receive exclusive offers, product updates, and news from Goenakan Indonesia."
      : "Konfirmasi alamat email Anda untuk menerima penawaran eksklusif, informasi produk terbaru, dan berita dari Goenakan Indonesia.";

    const button = isEn ? "Confirm Subscription" : "Konfirmasi Langganan";

    const expiration = isEn
      ? "This link expires in 24 hours."
      : "Tautan ini berlaku selama 24 jam.";

    const disclaimer = isEn
      ? "If you did not request this subscription, simply ignore this email. You will not be subscribed."
      : "Jika Anda tidak meminta pendaftaran ini, abaikan email ini. Langganan Anda tidak akan diaktifkan.";

    await transporter.sendMail({
      from: `"Goenakan Indonesia" <${from}>`,
      to: email,
      subject,

      attachments: [
        {
          filename: "goenakan-logo.png",
          path: resolve(__dirname, "../../mail/templates/goenakan-logo.png"),
          cid: "goenakan-logo",
          contentType: "image/png",
          contentDisposition: "inline",
        },
      ],
      text: [
        heading,
        message,
        `${button}: ${link}`,
        expiration,
        disclaimer,
      ].join("\n\n"),

      html: `
        <!DOCTYPE html>
        <html lang="${locale}">
          <body style="margin:0;background:#f5f3ef;font-family:Arial,sans-serif;color:#292524;">
            <table width="100%" cellpadding="0" cellspacing="0" role="presentation">
              <tr>
                <td align="center" style="padding:32px 16px;">
                  <table width="100%" cellpadding="0" cellspacing="0" role="presentation" style="max-width:560px;background:#ffffff;border:1px solid #e7e5e4;">
                  <tr>
  <td style="padding:28px 32px;border-bottom:1px solid #e7e5e4;">
    <img
      src="cid:goenakan-logo"
      alt="Goenakan Indonesia"
      width="200"
      style="display:block;width:200px;max-width:100%;height:auto;border:0;outline:none;text-decoration:none;"
    />
  </td>
</tr>
                    <tr>
                      <td style="padding:36px 32px;">
                        <h1 style="font-family:Georgia,serif;font-size:28px;font-weight:normal;line-height:1.3;margin:0 0 20px;">
                          ${heading}
                        </h1>

                        <p style="font-size:15px;line-height:1.8;color:#57534e;margin:0 0 28px;">
                          ${message}
                        </p>

                        <a href="${link}" style="display:inline-block;background:#3d342b;color:#ffffff;text-decoration:none;padding:16px 24px;font-size:14px;">
                          ${button}
                        </a>

                        <p style="font-size:13px;color:#78716c;line-height:1.7;margin:28px 0 0;">
                          ${expiration}
                        </p>
                      </td>
                    </tr>
                    <tr>
                      <td style="border-top:1px solid #e7e5e4;padding:24px 32px;background:#fafaf9;">
                        <p style="font-size:12px;line-height:1.7;color:#78716c;margin:0;">
                          ${disclaimer}
                        </p>

                        <p style="font-size:12px;color:#78716c;margin:20px 0 0;">
                          Goenakan Indonesia
                        </p>
                      </td>
                    </tr>
                  </table>
                </td>
              </tr>
            </table>
          </body>
        </html>
      `,
    });
  }
}
