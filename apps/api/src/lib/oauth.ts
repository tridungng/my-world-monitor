/**
 * Minimal OAuth2 access-token provider: caches the token until shortly before it
 * expires and shares a single in-flight request between concurrent callers.
 */

interface TokenResponse {
    access_token: string;
    expires_in?: number; // seconds
}

export interface TokenProvider {
    get(): Promise<string>;
    invalidate(): void;
}

const EXPIRY_MARGIN_S = 60;

export function createTokenProvider(
    name: string,
    tokenUrl: string,
    form: Record<string, string>,
    defaultExpiresInS = 1800,
): TokenProvider {
    let token: string | null = null;
    let expiresAt = 0;
    let pending: Promise<string> | null = null;

    async function request(): Promise<string> {
        const res = await fetch(tokenUrl, {
            method: "POST",
            headers: {"Content-Type": "application/x-www-form-urlencoded"},
            body: new URLSearchParams(form),
            signal: AbortSignal.timeout(10_000),
        });
        if (!res.ok) throw new Error(`${name} token request failed: ${res.status} ${res.statusText}`);
        const json = await res.json() as TokenResponse;
        if (!json.access_token) throw new Error(`${name} token response has no access_token`);
        token = json.access_token;
        expiresAt = Date.now() + Math.max(0, (json.expires_in ?? defaultExpiresInS) - EXPIRY_MARGIN_S) * 1000;
        return token;
    }

    return {
        async get() {
            if (token && Date.now() < expiresAt) return token;
            pending ??= request().finally(() => {
                pending = null;
            });
            return pending;
        },
        invalidate() {
            token = null;
            expiresAt = 0;
        },
    };
}

/** fetch() with a Bearer token; on 401 the token is refreshed and the request retried once. */
export async function fetchWithToken(
    provider: TokenProvider,
    url: string,
    init: RequestInit = {},
): Promise<Response> {
    const send = async () => fetch(url, {
        ...init,
        headers: {...init.headers, Authorization: `Bearer ${await provider.get()}`},
    });
    const res = await send();
    if (res.status !== 401) return res;
    provider.invalidate();
    return send();
}
