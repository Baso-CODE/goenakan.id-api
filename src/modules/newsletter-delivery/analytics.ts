import { createHash, randomBytes } from 'node:crypto';
export const analyticsEnabled = () => process.env.NEWSLETTER_ANALYTICS_ENABLED === 'true';
export const validTrackingToken = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
export const trackingHash = (token: string) => createHash('sha256').update(token).digest('hex');
export const createTrackingToken = () => randomBytes(32).toString('hex');
export const trackableStatuses = ['SENDING', 'ACCEPTED', 'UNKNOWN'];
export const percent = (n: number, d: number) => d > 0 ? Math.round(n / d * 10000) / 100 : null;
