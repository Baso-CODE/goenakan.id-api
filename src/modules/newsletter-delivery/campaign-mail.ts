import nodemailer from "nodemailer";
import { createNewsletterUnsubscribeToken, hashNewsletterToken } from "../web-clients/newsletter/newsletter-token.helper";
import type { NewsletterCampaign } from "@prisma/client";
import { isNewsletterImageUrl } from "../admin/newsletter-campaign/newsletter-image";
function required(name: string) { const v = process.env[name]?.trim(); if (!v) throw new Error(`Missing ${name}`); return v; }
function httpsOrigin(name: string) { const url = new URL(required(name)); if (url.protocol !== "https:" || url.username || url.password || url.pathname !== "/" || url.search || url.hash) throw new Error(`Invalid ${name}`); return url; }
export function mailConfig() {
  const port = Number(process.env.NEWSLETTER_CAMPAIGN_SMTP_PORT ?? 587);
  if (![465,587,2525].includes(port)) throw new Error("Invalid SMTP port");
  const from = required("NEWSLETTER_CAMPAIGN_FROM_EMAIL");
  if (!/^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/.test(from)) throw new Error("Invalid sender");
  return { host: required("NEWSLETTER_CAMPAIGN_SMTP_HOST"), user: required("NEWSLETTER_CAMPAIGN_SMTP_USER"), pass: required("NEWSLETTER_CAMPAIGN_SMTP_PASS"), port, from, address: required("NEWSLETTER_CAMPAIGN_FOOTER_ADDRESS"), site: httpsOrigin("NEWSLETTER_SITE_URL"), api: httpsOrigin("NEWSLETTER_PUBLIC_API_URL") };
}
export function makeTransport(config = mailConfig()) { return nodemailer.createTransport({ host: config.host, port: config.port, secure: config.port === 465, requireTLS: config.port !== 465, auth: { user: config.user, pass: config.pass }, connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 30000 }); }
export function escapeHtml(value: string) { return value.replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]!)); }
export function unsubscribeToken(subscriber: {id: string; subscribedAt: Date | null; unsubscribeTokenHash: string | null}) {
  if (!subscriber.subscribedAt || !subscriber.unsubscribeTokenHash) return null;
  const token = createNewsletterUnsubscribeToken(subscriber.id, subscriber.subscribedAt);
  return hashNewsletterToken(token) === subscriber.unsubscribeTokenHash ? token : null;
}
export function renderCampaign(campaign: NewsletterCampaign, config: ReturnType<typeof mailConfig>, token?: string, trackingToken?: string) {
  const en = campaign.locale === "en"; const test = !token;
  const href = token ? new URL(`/${campaign.locale}/newsletter/unsubscribe#token=${token}`, config.site).toString() : "";
  let oneClick = token ? new URL(`/newsletter/unsubscribe-one-click?token=${token}`, config.api).toString() : "";
  const footer = en ? "You receive this email because you confirmed your Goenakan newsletter subscription." : "Anda menerima email ini karena telah mengonfirmasi langganan newsletter Goenakan Indonesia.";
  const label = en ? "Unsubscribe" : "Berhenti berlangganan";
  let cta = campaign.ctaUrl ? new URL(campaign.ctaUrl) : null;
  if (cta && (cta.protocol !== "https:" || cta.username || cta.password)) throw new Error("Invalid CTA URL");
  const tracking = token && trackingToken ? trackingToken : null;
  if (tracking && oneClick) { const url = new URL(oneClick); url.searchParams.set("r", tracking); oneClick = url.toString(); }
  if (tracking && cta) cta = new URL(`/newsletter/engagement/click/${tracking}`, config.api);
  const pixel = tracking ? new URL(`/newsletter/engagement/open/${tracking}.gif`, config.api).toString() : "";
  const escape = escapeHtml;
  const imageUrl = campaign.imageUrl;
  if (imageUrl && !isNewsletterImageUrl(imageUrl)) throw new Error("Invalid newsletter image URL");
  const imageAlt = campaign.imageAltText ?? "";
  const imageHtml = imageUrl ? `<img src="${escape(imageUrl)}" alt="${escape(imageAlt)}" width="504" style="display:block;width:100%;max-width:504px;height:auto;border:0;margin:0 0 20px;">` : "";
  const testNote = test ? "TEST EMAIL — preview only; no subscriber action." : "";
  const text = [testNote, campaign.subject, campaign.preheader, imageUrl && imageAlt ? `${imageAlt}: ${imageUrl}` : imageUrl || "", campaign.body, cta ? `${campaign.ctaLabel}: ${cta}` : "", footer, config.address, href ? `${label}: ${href}` : ""].filter(Boolean).join("\n\n");
  const html = `<!doctype html><html lang="${en?"en":"id"}"><body style="margin:0;background:#f5f3ef;color:#292524;font-family:Arial,sans-serif"><div style="display:none;max-height:0;overflow:hidden">${escape(campaign.preheader)}</div><table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:24px 12px"><table role="presentation" width="100%" style="max-width:560px;background:white;border:1px solid #e7e5e4" cellpadding="0" cellspacing="0"><tr><td style="padding:24px 28px;border-bottom:1px solid #e7e5e4;font-weight:bold;letter-spacing:2px">GOENAKAN</td></tr><tr><td style="padding:28px;line-height:1.7">${testNote?`<p style="color:#92400e">${testNote}</p>`:""}<h1 style="font:normal 28px Georgia,serif">${escape(campaign.subject)}</h1>${imageHtml}<p style="white-space:pre-wrap">${escape(campaign.body).replace(/\r?\n/g,"<br>")}</p>${cta?`<a style="display:inline-block;padding:12px 20px;background:#3d342b;color:white;text-decoration:none" href="${escape(cta.toString())}">${escape(campaign.ctaLabel)}</a>`:""}</td></tr><tr><td style="padding:24px 28px;background:#fafaf9;font-size:12px;line-height:1.6;color:#57534e">${escape(footer)}<br>${escape(config.address)}<br>${href?`<a href="${escape(href)}">${label}</a>`:escape(testNote)}</td></tr></table></td></tr></table>${pixel?`<img src="${escape(pixel)}" width="1" height="1" alt="" style="display:block;border:0">`:""}</body></html>`;
  return { subject: (test ? "[TEST] " : "") + campaign.subject, text, html, ...(token ? { headers: { "List-Unsubscribe": `<${oneClick}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" } } : {}) };
}
