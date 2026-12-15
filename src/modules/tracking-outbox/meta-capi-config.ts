/** Meta tracking is opt-in. Never put credentials in source or outbox payloads. */
export function isMetaCapiEnabled(): boolean {
  return process.env.META_CAPI_ENABLED === "true";
}

export function getMetaTestEventCode(): string | undefined {
  return process.env.META_TEST_EVENT_CODE?.trim() || undefined;
}

export function shouldEnqueueMetaPurchase(isTestTransaction: boolean): boolean {
  return isMetaCapiEnabled() &&
    typeof isTestTransaction === "boolean" &&
    (!isTestTransaction || Boolean(getMetaTestEventCode()));
}

export function getMetaCapiConfig() {
  const pixelId = process.env.META_PIXEL_ID?.trim();
  const token = process.env.META_CAPI_TOKEN?.trim();
  const version = process.env.META_GRAPH_API_VERSION?.trim() || "v27.0";
  if (!pixelId || !/^\d{5,30}$/.test(pixelId) || !token || /\s/.test(token) || !/^v\d{1,3}\.\d{1,2}$/.test(version)) {
    throw new Error("Meta CAPI configuration missing or invalid");
  }
  return { pixelId, token, version };
}
