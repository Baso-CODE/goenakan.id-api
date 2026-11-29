import { CrmActivityType, CrmAttributionMatchType, CrmChannelGroup } from "@prisma/client";
import {
  classifyLeadSource,
  extractExternalAdReply,
  isManualSourceAllowed,
} from "./leadSourceClassifier";

describe("leadSourceClassifier", () => {
  it("classifies CTWA externalAdReply as ONLINE / ADS / Meta Ads", () => {
    const ad = extractExternalAdReply({
      payload: {
        _data: {
          contextInfo: {
            externalAdReply: { ctwaClid: "ctwa-123", sourceId: "meta-post-9" },
          },
        },
      },
    });
    expect(ad).toEqual({ ctwaClid: "ctwa-123", ctwaSourceId: "meta-post-9" });

    const res = classifyLeadSource({ ctwaClid: ad.ctwaClid, ctwaSourceId: ad.ctwaSourceId });
    expect(res).toMatchObject({
      activity: CrmActivityType.ONLINE,
      channelGroup: CrmChannelGroup.ADS,
      platform: "Meta Ads",
      isAutoAttributed: true,
    });
  });

  it("classifies Google Ads via gclid/gbraid/wbraid and preserves utmCampaign", () => {
    const res = classifyLeadSource({
      attribution: {
        last: {
          params: { gclid: "EAIaIQ", utm_campaign: "123456789" },
          referrer: "https://google.com",
        },
      },
      pagePath: "/products/tumbler",
    });
    expect(res).toMatchObject({
      activity: CrmActivityType.ONLINE,
      channelGroup: CrmChannelGroup.ADS,
      platform: "Google Ads",
      utmCampaign: "123456789",
      websitePagePath: "/products/tumbler",
      isAutoAttributed: true,
    });
  });

  it("classifies Meta Ads, TikTok Ads, Social, SEO, GBP, Referral, Direct, Existing Customer, and No Source", () => {
    expect(
      classifyLeadSource({
        attribution: { last: { params: { utm_medium: "paid_social", utm_source: "instagram" } } },
      }).platform,
    ).toBe("Meta Ads");

    expect(
      classifyLeadSource({
        attribution: { last: { params: { ttclid: "tt-9" } } },
      }).platform,
    ).toBe("TikTok Ads");

    expect(
      classifyLeadSource({
        attribution: { last: { params: { utm_source: "google_business", utm_medium: "organic" } } },
      }),
    ).toMatchObject({ channelGroup: CrmChannelGroup.SEO, platform: "Google Business Profile" });

    expect(
      classifyLeadSource({
        attribution: { last: { params: {}, referrer: "https://www.instagram.com/goenakan" } },
      }),
    ).toMatchObject({ channelGroup: CrmChannelGroup.SOCIAL_MEDIA, platform: "Instagram" });

    expect(
      classifyLeadSource({
        attribution: { last: { params: {}, referrer: "https://www.google.com/search?q=tumbler" } },
      }),
    ).toMatchObject({ channelGroup: CrmChannelGroup.SEO, platform: "Google Search" });

    expect(
      classifyLeadSource({
        attribution: { last: { params: {}, referrer: "https://partner-blog.example/review" } },
      }),
    ).toMatchObject({ channelGroup: CrmChannelGroup.REFERRAL, platform: "Other Sites" });

    expect(
      classifyLeadSource({
        attribution: { last: { params: {}, referrer: "" } },
      }),
    ).toMatchObject({ channelGroup: CrmChannelGroup.DIRECT, platform: "Direct" });

    expect(classifyLeadSource({ hasPriorPaidOrder: true })).toMatchObject({
      activity: CrmActivityType.OFFLINE,
      channelGroup: CrmChannelGroup.OFFLINE,
      platform: "Existing Customer",
    });

    expect(classifyLeadSource({})).toMatchObject({
      activity: null,
      channelGroup: CrmChannelGroup.NO_SOURCE,
      platform: null,
    });
  });

  it("blocks ADS for manual admin selection and permits Social/SEO/Referral/Offline", () => {
    expect(isManualSourceAllowed(CrmChannelGroup.ADS, "Meta Ads")).toBe(false);
    expect(isManualSourceAllowed(CrmChannelGroup.OFFLINE, "Event / Exhibition")).toBe(true);
    expect(isManualSourceAllowed(CrmChannelGroup.SOCIAL_MEDIA, "Instagram")).toBe(true);
  });

  it("evaluates custom attribution rules by priority and applies custom badgeLabel and badgeColor", () => {
    const customRules = [
      {
        id: "r-fb-paid",
        name: "Meta Paid",
        badgeLabel: "Meta Paid Ads",
        badgeColor: "#2563eb",
        matchType: CrmAttributionMatchType.PARAM_MATCH,
        matchParam: "utm_medium",
        matchValue: "paid_social,cpc,paid",
        secondaryParam: "utm_source",
        secondaryValue: "facebook,instagram,fb,ig,meta",
        activity: CrmActivityType.ONLINE,
        channelGroup: CrmChannelGroup.ADS,
        platform: "Meta Ads",
        priority: 20,
        isActive: true,
      },
      {
        id: "r-fbclid-custom",
        name: "Facebook Click ID",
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
        priority: 50,
        isActive: true,
      },
    ];

    const fbClickOnly = classifyLeadSource(
      {
        attribution: { last: { params: { fbclid: "IwAR123" } } },
      },
      customRules,
    );
    expect(fbClickOnly).toMatchObject({
      activity: CrmActivityType.ONLINE,
      channelGroup: CrmChannelGroup.SOCIAL_MEDIA,
      platform: "Facebook",
      badgeLabel: "Facebook",
      badgeColor: "#1d4ed8",
    });

    const fbPaidOverride = classifyLeadSource(
      {
        attribution: {
          last: {
            params: {
              fbclid: "IwAR123",
              utm_medium: "paid_social",
              utm_source: "facebook",
            },
          },
        },
      },
      customRules,
    );
    expect(fbPaidOverride).toMatchObject({
      channelGroup: CrmChannelGroup.ADS,
      platform: "Meta Ads",
      badgeLabel: "Meta Paid Ads",
    });
  });
});
