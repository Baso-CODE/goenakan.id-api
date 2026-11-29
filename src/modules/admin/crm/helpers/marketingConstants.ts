import { CrmActivityType, CrmChannelGroup } from "@prisma/client";

export const LOST_REASONS = [
  { key: "HARGA", label: "Harga" },
  { key: "WAKTU_PRODUKSI", label: "Waktu Produksi" },
  { key: "MINIMUM_ORDER", label: "Minimum Order" },
  { key: "TIDAK_MEMBALAS", label: "Tidak Membalas" },
  { key: "PILIH_VENDOR_LAIN", label: "Pilih Vendor Lain" },
  { key: "LAINNYA", label: "Lainnya" },
] as const;

export const ALLOWED_MANUAL_SOURCES: Array<{
  channelGroup: CrmChannelGroup;
  activity: CrmActivityType;
  label: string;
  platforms: string[];
}> = [
  {
    channelGroup: CrmChannelGroup.SOCIAL_MEDIA,
    activity: CrmActivityType.ONLINE,
    label: "Social Media",
    platforms: ["Instagram", "Facebook", "TikTok", "LinkedIn"],
  },
  {
    channelGroup: CrmChannelGroup.SEO,
    activity: CrmActivityType.ONLINE,
    label: "SEO",
    platforms: ["Google Search", "Google Business Profile"],
  },
  {
    channelGroup: CrmChannelGroup.REFERRAL,
    activity: CrmActivityType.ONLINE,
    label: "Referral",
    platforms: ["Other Sites"],
  },
  {
    channelGroup: CrmChannelGroup.OFFLINE,
    activity: CrmActivityType.OFFLINE,
    label: "Offline",
    platforms: [
      "Referral by Person",
      "Existing Customer",
      "Event / Exhibition",
      "Other",
    ],
  },
];

export const MARKETING_PLATFORMS = [
  "Google Ads",
  "Meta Ads",
  "TikTok Ads",
  "Instagram",
  "Facebook",
  "TikTok",
  "LinkedIn",
  "Google Search",
  "Google Business Profile",
  "Other Sites",
  "Direct",
  "Referral by Person",
  "Existing Customer",
  "Event / Exhibition",
  "Other",
] as const;
