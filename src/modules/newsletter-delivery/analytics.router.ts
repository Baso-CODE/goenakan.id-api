import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { PrismaService } from '../prisma/prisma.service';
import { analyticsEnabled, validTrackingToken, trackingHash, trackableStatuses } from './analytics';
const pixel = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
export function createNewsletterAnalyticsRouter(prisma: PrismaService): Router {
  const router = Router();
  const limiter = rateLimit({ windowMs: 60_000, limit: 600, standardHeaders: 'draft-8', legacyHeaders: false });
  router.get('/engagement/open/:token.gif', limiter, async (req, res) => {
    res.set({ 'Cache-Control': 'no-store, private', 'Content-Type': 'image/gif', 'Referrer-Policy': 'no-referrer' });
    // Explicit HEAD requests must not count as engagement.
    if (req.method === 'GET' && analyticsEnabled() && validTrackingToken(req.params.token)) {
      try { await prisma.newsletterCampaignRecipient.updateMany({ where: { trackingTokenHash: trackingHash(req.params.token), status: { in: trackableStatuses }, firstOpenedAt: null }, data: { firstOpenedAt: new Date() } }); }
      catch { console.error('[NEWSLETTER] Open tracking write failed.'); }
    }
    res.send(pixel);
  });
  router.get('/engagement/click/:token', limiter, async (req, res) => {
    res.set({ 'Cache-Control': 'no-store, private', 'Referrer-Policy': 'no-referrer' });
    if (!validTrackingToken(req.params.token)) { res.status(404).send('Link unavailable.'); return; }
    try {
      const row = await prisma.newsletterCampaignRecipient.findUnique({ where: { trackingTokenHash: trackingHash(req.params.token) }, select: { id: true, status: true, campaign: { select: { ctaUrl: true } } } });
      if (!row || !trackableStatuses.includes(row.status) || !row.campaign.ctaUrl) { res.status(404).send('Link unavailable.'); return; }
      const target = new URL(row.campaign.ctaUrl);
      if (target.protocol !== 'https:' || target.username || target.password) { res.status(404).send('Link unavailable.'); return; }
      if (req.method === 'GET' && analyticsEnabled()) {
        try { await prisma.newsletterCampaignRecipient.updateMany({ where: { id: row.id, trackingTokenHash: trackingHash(req.params.token), status: { in: trackableStatuses }, firstClickedAt: null }, data: { firstClickedAt: new Date() } }); }
        catch { console.error('[NEWSLETTER] Click tracking write failed.'); }
      }
      res.redirect(302, target.toString());
    } catch { res.status(503).send('Link temporarily unavailable.'); }
  });
  return router;
}
