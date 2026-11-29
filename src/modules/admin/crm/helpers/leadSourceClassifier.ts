import {
  CrmActivityType,
  CrmAttributionMatchType,
  CrmChannelGroup,
} from "@prisma/client";
import { ALLOWED_MANUAL_SOURCES } from "./marketingConstants";

export interface VisitAttributionPayload {
  landing_page?: string | null;
  timestamp?: string | number | null;
  params?: Record<string, string | undefined>;
  referrer?: string | null;
}

export interface AttributionRuleConfig {
  id?: string;
  name: string;
  badgeLabel: string;
  badgeColor: string;
  matchType: CrmAttributionMatchType;
  matchParam?: string | null;
  matchValue?: string | null;
  secondaryParam?: string | null;
  secondaryValue?: string | null;
  activity: CrmActivityType;
  channelGroup: CrmChannelGroup;
  platform: string;
  priority: number;
  isActive?: boolean;
}

export interface LeadSourceClassificationInput {
  ctwaClid?: string | null;
  ctwaSourceId?: string | null;
  attribution?: {
    first?: VisitAttributionPayload | null;
    last?: VisitAttributionPayload | null;
  } | null;
  pagePath?: string | null;
  hasPriorPaidOrder?: boolean;
}

export interface LeadSourceClassificationResult {
  activity: CrmActivityType | null;
  channelGroup: CrmChannelGroup;
  platform: string | null;
  badgeLabel: string | null;
  badgeColor: string | null;
  utmCampaign: string | null;
  websitePagePath: string | null;
  isAutoAttributed: boolean;
}

export const DEFAULT_ATTRIBUTION_RULES: AttributionRuleConfig[] = [
  {
    name: "Click to WhatsApp (Meta Ad Reply)",
    badgeLabel: "Meta Ads (CTWA)",
    badgeColor: "#2563eb",
    matchType: CrmAttributionMatchType.CTWA,
    matchParam: null,
    matchValue: null,
    secondaryParam: null,
    secondaryValue: null,
    activity: CrmActivityType.ONLINE,
    channelGroup: CrmChannelGroup.ADS,
    platform: "Meta Ads",
    priority: 10,
    isActive: true,
  },
  {
    name: "Google Ads Click ID (gclid/gbraid/wbraid)",
    badgeLabel: "Google Ads",
    badgeColor: "#d97706",
    matchType: CrmAttributionMatchType.PARAM_EXISTS,
    matchParam: "gclid,gbraid,wbraid",
    matchValue: null,
    secondaryParam: null,
    secondaryValue: null,
    activity: CrmActivityType.ONLINE,
    channelGroup: CrmChannelGroup.ADS,
    platform: "Google Ads",
    priority: 20,
    isActive: true,
  },
  {
    name: "Meta Ads Paid Social UTM",
    badgeLabel: "Meta Ads",
    badgeColor: "#2563eb",
    matchType: CrmAttributionMatchType.PARAM_MATCH,
    matchParam: "utm_medium",
    matchValue: "paid_social,cpc,ppc,paid",
    secondaryParam: "utm_source",
    secondaryValue: "facebook,instagram,fb,ig,meta",
    activity: CrmActivityType.ONLINE,
    channelGroup: CrmChannelGroup.ADS,
    platform: "Meta Ads",
    priority: 30,
    isActive: true,
  },
  {
    name: "TikTok Ads Click ID (ttclid)",
    badgeLabel: "TikTok Ads",
    badgeColor: "#7c3aed",
    matchType: CrmAttributionMatchType.PARAM_EXISTS,
    matchParam: "ttclid",
    matchValue: null,
    secondaryParam: null,
    secondaryValue: null,
    activity: CrmActivityType.ONLINE,
    channelGroup: CrmChannelGroup.ADS,
    platform: "TikTok Ads",
    priority: 40,
    isActive: true,
  },
  {
    name: "TikTok Ads Paid UTM",
    badgeLabel: "TikTok Ads",
    badgeColor: "#7c3aed",
    matchType: CrmAttributionMatchType.PARAM_MATCH,
    matchParam: "utm_medium",
    matchValue: "paid_social,cpc,ppc,paid",
    secondaryParam: "utm_source",
    secondaryValue: "tiktok",
    activity: CrmActivityType.ONLINE,
    channelGroup: CrmChannelGroup.ADS,
    platform: "TikTok Ads",
    priority: 45,
    isActive: true,
  },
  {
    name: "Google Business Profile UTM",
    badgeLabel: "Google Business",
    badgeColor: "#059669",
    matchType: CrmAttributionMatchType.PARAM_MATCH,
    matchParam: "utm_source",
    matchValue: "google_business",
    secondaryParam: null,
    secondaryValue: null,
    activity: CrmActivityType.ONLINE,
    channelGroup: CrmChannelGroup.SEO,
    platform: "Google Business Profile",
    priority: 50,
    isActive: true,
  },
  {
    name: "Instagram Organik (Referrer / UTM)",
    badgeLabel: "Instagram",
    badgeColor: "#db2777",
    matchType: CrmAttributionMatchType.PARAM_MATCH,
    matchParam: "utm_source",
    matchValue: "instagram,ig",
    secondaryParam: null,
    secondaryValue: null,
    activity: CrmActivityType.ONLINE,
    channelGroup: CrmChannelGroup.SOCIAL_MEDIA,
    platform: "Instagram",
    priority: 55,
    isActive: true,
  },
  {
    name: "Instagram Referrer Host",
    badgeLabel: "Instagram",
    badgeColor: "#db2777",
    matchType: CrmAttributionMatchType.REFERRER_HOST,
    matchParam: null,
    matchValue: "instagram.",
    secondaryParam: null,
    secondaryValue: null,
    activity: CrmActivityType.ONLINE,
    channelGroup: CrmChannelGroup.SOCIAL_MEDIA,
    platform: "Instagram",
    priority: 56,
    isActive: true,
  },
  {
    name: "Facebook Click ID (fbclid)",
    badgeLabel: "Facebook",
    badgeColor: "#1d4ed8",
    matchType: CrmAttributionMatchType.PARAM_EXISTS,
    matchParam: "fbclid",
    matchValue: null,
    secondaryParam: null,
    secondaryValue: null,
    activity: CrmActivityType.ONLINE,
    channelGroup: CrmChannelGroup.SOCIAL_MEDIA,
    platform: "Facebook",
    priority: 60,
    isActive: true,
  },
  {
    name: "Facebook Organik (Referrer / UTM)",
    badgeLabel: "Facebook",
    badgeColor: "#1d4ed8",
    matchType: CrmAttributionMatchType.PARAM_MATCH,
    matchParam: "utm_source",
    matchValue: "facebook,fb",
    secondaryParam: null,
    secondaryValue: null,
    activity: CrmActivityType.ONLINE,
    channelGroup: CrmChannelGroup.SOCIAL_MEDIA,
    platform: "Facebook",
    priority: 61,
    isActive: true,
  },
  {
    name: "Facebook Referrer Host",
    badgeLabel: "Facebook",
    badgeColor: "#1d4ed8",
    matchType: CrmAttributionMatchType.REFERRER_HOST,
    matchParam: null,
    matchValue: "facebook.,fb.",
    secondaryParam: null,
    secondaryValue: null,
    activity: CrmActivityType.ONLINE,
    channelGroup: CrmChannelGroup.SOCIAL_MEDIA,
    platform: "Facebook",
    priority: 62,
    isActive: true,
  },
  {
    name: "TikTok Organik (Referrer / UTM)",
    badgeLabel: "TikTok",
    badgeColor: "#6d28d9",
    matchType: CrmAttributionMatchType.PARAM_MATCH,
    matchParam: "utm_source",
    matchValue: "tiktok",
    secondaryParam: null,
    secondaryValue: null,
    activity: CrmActivityType.ONLINE,
    channelGroup: CrmChannelGroup.SOCIAL_MEDIA,
    platform: "TikTok",
    priority: 65,
    isActive: true,
  },
  {
    name: "TikTok Referrer Host",
    badgeLabel: "TikTok",
    badgeColor: "#6d28d9",
    matchType: CrmAttributionMatchType.REFERRER_HOST,
    matchParam: null,
    matchValue: "tiktok.",
    secondaryParam: null,
    secondaryValue: null,
    activity: CrmActivityType.ONLINE,
    channelGroup: CrmChannelGroup.SOCIAL_MEDIA,
    platform: "TikTok",
    priority: 66,
    isActive: true,
  },
  {
    name: "LinkedIn Organik (Referrer / UTM)",
    badgeLabel: "LinkedIn",
    badgeColor: "#0369a1",
    matchType: CrmAttributionMatchType.PARAM_MATCH,
    matchParam: "utm_source",
    matchValue: "linkedin",
    secondaryParam: null,
    secondaryValue: null,
    activity: CrmActivityType.ONLINE,
    channelGroup: CrmChannelGroup.SOCIAL_MEDIA,
    platform: "LinkedIn",
    priority: 70,
    isActive: true,
  },
  {
    name: "LinkedIn Referrer Host",
    badgeLabel: "LinkedIn",
    badgeColor: "#0369a1",
    matchType: CrmAttributionMatchType.REFERRER_HOST,
    matchParam: null,
    matchValue: "linkedin.",
    secondaryParam: null,
    secondaryValue: null,
    activity: CrmActivityType.ONLINE,
    channelGroup: CrmChannelGroup.SOCIAL_MEDIA,
    platform: "LinkedIn",
    priority: 71,
    isActive: true,
  },
  {
    name: "Google Search Organik",
    badgeLabel: "Google Search",
    badgeColor: "#059669",
    matchType: CrmAttributionMatchType.REFERRER_HOST,
    matchParam: null,
    matchValue: "google.",
    secondaryParam: null,
    secondaryValue: null,
    activity: CrmActivityType.ONLINE,
    channelGroup: CrmChannelGroup.SEO,
    platform: "Google Search",
    priority: 80,
    isActive: true,
  },
  {
    name: "External Website Referral",
    badgeLabel: "Referral",
    badgeColor: "#7c3aed",
    matchType: CrmAttributionMatchType.REFERRER_HOST,
    matchParam: null,
    matchValue: "EXTERNAL",
    secondaryParam: null,
    secondaryValue: null,
    activity: CrmActivityType.ONLINE,
    channelGroup: CrmChannelGroup.REFERRAL,
    platform: "Other Sites",
    priority: 90,
    isActive: true,
  },
];

export function extractExternalAdReply(body: any): {
  ctwaClid: string | null;
  ctwaSourceId: string | null;
} {
  const msg = body?.payload || body?.data || body || {};
  const adReply =
    msg.externalAdReply ||
    msg._data?.contextInfo?.externalAdReply ||
    msg._data?.quotedMsg?.externalAdReply ||
    body?.externalAdReply ||
    null;

  if (!adReply || typeof adReply !== "object") {
    return { ctwaClid: null, ctwaSourceId: null };
  }

  const ctwaClid =
    typeof adReply.ctwaClid === "string" && adReply.ctwaClid.trim()
      ? adReply.ctwaClid.trim()
      : null;
  const rawSourceId = adReply.sourceId ?? adReply.sourceID;
  const ctwaSourceId =
    typeof rawSourceId === "string" && rawSourceId.trim()
      ? rawSourceId.trim()
      : null;

  return { ctwaClid, ctwaSourceId };
}

function getHostname(rawUrl?: string | null): string {
  if (!rawUrl || !rawUrl.trim()) return "";
  try {
    return new URL(rawUrl).hostname.toLowerCase();
  } catch {
    return rawUrl.trim().toLowerCase();
  }
}

export function isManualSourceAllowed(
  channelGroup: CrmChannelGroup,
  platform?: string | null,
): boolean {
  const entry = ALLOWED_MANUAL_SOURCES.find((item) => item.channelGroup === channelGroup);
  if (!entry) return false;
  if (!platform) return true;
  return entry.platforms.includes(platform);
}

function splitTokens(raw?: string | null): string[] {
  return (raw || "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

function matchesParamValue(
  params: Record<string, string | undefined>,
  paramKey?: string | null,
  expectedRaw?: string | null,
): boolean {
  const keys = splitTokens(paramKey);
  if (keys.length === 0) return false;
  const tokens = splitTokens(expectedRaw);

  for (const key of keys) {
    const val = (params[key] || "").toLowerCase().trim();
    if (!val) continue;
    if (tokens.length === 0) return true;
    if (tokens.some((tok) => val.includes(tok))) return true;
  }
  return false;
}

function matchesRule(
  rule: AttributionRuleConfig,
  params: Record<string, string | undefined>,
  host: string,
  hasCtwa: boolean,
): boolean {
  if (rule.matchType === CrmAttributionMatchType.CTWA) {
    return hasCtwa;
  }

  if (rule.matchType === CrmAttributionMatchType.PARAM_EXISTS) {
    const keys = splitTokens(rule.matchParam);
    const primaryOk = keys.some((k) => Boolean((params[k] || "").trim()));
    if (!primaryOk) return false;
    if (rule.secondaryParam) {
      return matchesParamValue(params, rule.secondaryParam, rule.secondaryValue);
    }
    return true;
  }

  if (rule.matchType === CrmAttributionMatchType.PARAM_MATCH) {
    if (!matchesParamValue(params, rule.matchParam, rule.matchValue)) {
      return false;
    }
    if (rule.secondaryParam) {
      return matchesParamValue(params, rule.secondaryParam, rule.secondaryValue);
    }
    return true;
  }

  if (rule.matchType === CrmAttributionMatchType.REFERRER_HOST) {
    if (!host) return false;
    const tokens = splitTokens(rule.matchValue);
    if (tokens.includes("external")) {
      return !host.includes("goenakan.id");
    }
    return tokens.some((tok) => host.includes(tok));
  }

  return false;
}

export function classifyLeadSource(
  input: LeadSourceClassificationInput,
  customRules?: AttributionRuleConfig[],
): LeadSourceClassificationResult {
  const pagePath = input.pagePath?.trim() || null;
  const hasCtwa = Boolean(input.ctwaClid || input.ctwaSourceId);
  const visit = input.attribution?.last || input.attribution?.first || null;
  const params = visit?.params || {};
  const utmCampaign = (params.utm_campaign || "").trim() || null;
  const host = getHostname(visit?.referrer);

  const rulesToUse = (
    customRules && customRules.length > 0 ? customRules : DEFAULT_ATTRIBUTION_RULES
  )
    .filter((r) => r.isActive !== false)
    .slice()
    .sort((a, b) => a.priority - b.priority);

  for (const rule of rulesToUse) {
    if (rule.matchType !== CrmAttributionMatchType.CTWA && !visit) {
      continue;
    }
    if (matchesRule(rule, params, host, hasCtwa)) {
      return {
        activity: rule.activity,
        channelGroup: rule.channelGroup,
        platform: rule.platform,
        badgeLabel: rule.badgeLabel,
        badgeColor: rule.badgeColor || "#2563eb",
        utmCampaign: rule.matchType === CrmAttributionMatchType.CTWA ? null : utmCampaign,
        websitePagePath: pagePath,
        isAutoAttributed: true,
      };
    }
  }

  if (hasCtwa) {
    return {
      activity: CrmActivityType.ONLINE,
      channelGroup: CrmChannelGroup.ADS,
      platform: "Meta Ads",
      badgeLabel: "Meta Ads (CTWA)",
      badgeColor: "#2563eb",
      utmCampaign: null,
      websitePagePath: pagePath,
      isAutoAttributed: true,
    };
  }

  if (visit) {
    return {
      activity: CrmActivityType.ONLINE,
      channelGroup: CrmChannelGroup.DIRECT,
      platform: "Direct",
      badgeLabel: "Direct",
      badgeColor: "#0ea5e9",
      utmCampaign,
      websitePagePath: pagePath,
      isAutoAttributed: true,
    };
  }

  if (input.hasPriorPaidOrder) {
    return {
      activity: CrmActivityType.OFFLINE,
      channelGroup: CrmChannelGroup.OFFLINE,
      platform: "Existing Customer",
      badgeLabel: "Existing Customer",
      badgeColor: "#059669",
      utmCampaign: null,
      websitePagePath: pagePath,
      isAutoAttributed: true,
    };
  }

  return {
    activity: null,
    channelGroup: CrmChannelGroup.NO_SOURCE,
    platform: null,
    badgeLabel: null,
    badgeColor: null,
    utmCampaign: null,
    websitePagePath: pagePath,
    isAutoAttributed: false,
  };
}
