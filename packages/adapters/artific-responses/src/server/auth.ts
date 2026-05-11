type CachedToken = {
  accessToken: string;
  expiresAtMs: number;
};

const tokenCache = new Map<string, Promise<CachedToken>>();

function cacheKey(baseUrl: string, orgApiKey: string, userId: string): string {
  return `${baseUrl}::${orgApiKey}::${userId}`;
}

async function fetchToken(input: {
  baseUrl: string;
  orgApiKey: string;
  userId: string;
}): Promise<CachedToken> {
  const url = `${input.baseUrl.replace(/\/+$/, "")}/auth/login`;
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ api_key: input.orgApiKey, user_id: input.userId }),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`Artific /auth/login failed: ${res.status} ${res.statusText} ${text}`);
  }
  const json = (await res.json()) as {
    access_token: string;
    expires_in: number;
  };
  // Refresh slightly early to avoid edge expiry.
  const expiresAtMs = Date.now() + Math.max(30, json.expires_in - 30) * 1000;
  return { accessToken: json.access_token, expiresAtMs };
}

export async function getAccessToken(input: {
  baseUrl: string;
  orgApiKey: string;
  userId: string;
}): Promise<string> {
  const key = cacheKey(input.baseUrl, input.orgApiKey, input.userId);
  const cached = tokenCache.get(key);
  if (cached) {
    const resolved = await cached;
    if (resolved.expiresAtMs > Date.now()) return resolved.accessToken;
    tokenCache.delete(key);
  }
  const pending = fetchToken(input).catch((err) => {
    tokenCache.delete(key);
    throw err;
  });
  tokenCache.set(key, pending);
  const resolved = await pending;
  return resolved.accessToken;
}
