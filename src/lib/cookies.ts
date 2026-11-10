// Reading and writing cookies by hand (only a few, so no extra dependency).

// "a=1; b=2" → { a: '1', b: '2' }
export const parseCookies = (
    header: string | undefined
): Record<string, string> => {
    const cookies: Record<string, string> = {};
    for (const part of (header ?? '').split(';')) {
        const index = part.indexOf('=');
        if (index === -1) {
            continue;
        }
        const name = part.slice(0, index).trim();
        const value = part.slice(index + 1).trim();
        if (name) {
            try {
                cookies[name] = decodeURIComponent(value);
            } catch {
                cookies[name] = value; // not URL-encoded: keep as is
            }
        }
    }
    return cookies;
};

type CookieOptions = {
    maxAgeSeconds: number;
    secure: boolean; // only sent over HTTPS (off for local http development)
};

// a cookie JavaScript can't read (HttpOnly), never sent from other sites (SameSite)
export const serializeCookie = (
    name: string,
    value: string,
    { maxAgeSeconds, secure }: CookieOptions
): string =>
    [
        `${name}=${encodeURIComponent(value)}`,
        'Path=/',
        `Max-Age=${maxAgeSeconds}`,
        'HttpOnly',
        'SameSite=Strict',
        ...(secure ? ['Secure'] : []),
    ].join('; ');
