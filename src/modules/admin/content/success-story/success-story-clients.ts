import { ApiError } from "../../../../utils/api-error";

export const MAX_STORY_CLIENTS = 100;

export interface ClientSelection {
  kind: "all" | "legacy";
  ids: string[];
}

/** New API uses ordered clientIds. Legacy callers can still submit one clientId. */
export function parseStoryClientSelection(
  data: { clientIds?: unknown; clientId?: unknown },
  required: boolean,
): ClientSelection | undefined {
  const hasList = data.clientIds !== undefined;
  const hasLegacy = data.clientId !== undefined;
  if (hasList && hasLegacy) {
    throw new ApiError("Kirim hanya clientIds atau clientId, bukan keduanya", 400);
  }
  if (!hasList && !hasLegacy) {
    if (required) throw new ApiError("Pilih minimal satu klien", 400);
    return undefined;
  }
  const ids = hasList ? data.clientIds : [data.clientId];
  if (!Array.isArray(ids) || ids.length < 1 || ids.length > MAX_STORY_CLIENTS ||
      !ids.every((id: unknown) => typeof id === "string" &&
        id.length > 0 && id.length <= 191 && id === id.trim() && !/\s/.test(id))) {
    throw new ApiError("Pilih 1–100 klien yang valid", 400);
  }
  if (new Set(ids).size !== ids.length) {
    throw new ApiError("Klien tidak boleh dipilih lebih dari satu kali", 400);
  }
  return { kind: hasList ? "all" : "legacy", ids: ids as string[] };
}

export function assertStoryClientsExist(ids: string[], found: { id: string }[]) {
  const known = new Set(found.map((client) => client.id));
  // Exact comparison also rejects casing aliases accepted by case-insensitive DB collation.
  if (ids.some((id) => !known.has(id))) {
    throw new ApiError("Salah satu klien tidak ditemukan", 400);
  }
}

export const storyClientsInclude = {
  client: {
    select: {
      id: true,
      b2b: { select: { companyName: true } },
      b2c: { select: { name: true } },
    },
  },
  additionalClients: {
    orderBy: { position: "asc" as const },
    select: {
      client: {
        select: {
          id: true,
          b2b: { select: { companyName: true } },
          b2c: { select: { name: true } },
        },
      },
    },
  },
};

type NameSource = {
  id: string;
  b2b: { companyName: string } | null;
  b2c: { name: string } | null;
};

export function storyClientFields(story: {
  clientId: string;
  client: NameSource | null;
  additionalClients: { client: NameSource }[];
}) {
  const clients: { id: string; name: string }[] = [];
  const seen = new Set<string>();
  function add(id: string, client: NameSource | null) {
    if (seen.has(id)) return;
    seen.add(id);
    clients.push({ id, name: client?.b2b?.companyName || client?.b2c?.name || "-" });
  }
  add(story.clientId, story.client);
  story.additionalClients.forEach(({ client }) => add(client.id, client));
  return {
    clientId: story.clientId, // primary: legacy contract
    clientIds: clients.map((client) => client.id),
    clients,
    clientName: clients.map((client) => client.name).join(", "),
  };
}

export function storyByClientWhere(clientId: string) {
  return { OR: [{ clientId }, { additionalClients: { some: { clientId } } }] };
}

export function storyClientSearchWhere(search: string) {
  const clientName = {
    OR: [
      { b2b: { is: { companyName: { contains: search } } } },
      { b2c: { is: { name: { contains: search } } } },
    ],
  };
  return {
    OR: [
      { titleId: { contains: search } },
      { client: clientName },
      { additionalClients: { some: { client: clientName } } },
    ],
  };
}

export function extraStoryClients(ids: string[]) {
  return ids.slice(1).map((clientId, index) => ({ clientId, position: index + 1 }));
}
