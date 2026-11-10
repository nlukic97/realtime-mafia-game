import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

// Room passwords. A room's password is set once, by its creator, and only its
// hash is kept. Knowing the password gets you a join token (kept in an
// httpOnly cookie by the browser); joining a password room needs a valid token.

const scryptAsync = promisify(scrypt) as (
    password: string,
    salt: Buffer,
    keyLength: number
) => Promise<Buffer>;

const KEY_LENGTH = 32;
const RESERVATION_MS = 10 * 60_000; // a created room has 10 minutes to get its first player
const MAX_FAILED_ATTEMPTS = 5; // wrong passwords per client...
const ATTEMPT_WINDOW_MS = 60_000; // ...per minute

export const MIN_PASSWORD_LENGTH = 4;
export const MAX_PASSWORD_LENGTH = 64;

// the cookie that carries a room's join token
export const accessCookieName = (roomId: string) => `room_${roomId}`;

export type UnlockResult =
    | { ok: true; token: string }
    | {
          ok: false;
          reason: 'no-password' | 'wrong-password' | 'too-many-attempts';
      };

export interface IRoomAccess {
    // remember a new room's password (before anyone has joined it); returns
    // the creator's join token
    reserve: (roomId: string, password: string) => Promise<string>;
    isReserved: (roomId: string) => boolean;
    // the room now exists (its first player joined): keep its password for good
    claim: (roomId: string) => void;
    hasPassword: (roomId: string) => boolean;
    // the password → a join token, or why not (`clientKey`: e.g. the IP, for the limit)
    unlock: (
        roomId: string,
        password: string,
        clientKey: string
    ) => Promise<UnlockResult>;
    // may someone with this token join? (always yes for rooms without a password)
    canJoin: (roomId: string, token: string | undefined) => boolean;
    hasValidToken: (roomId: string, token: string | undefined) => boolean;
    // the room is gone: forget its password and tokens
    forget: (roomId: string) => void;
}

const hashPassword = async (password: string): Promise<string> => {
    const salt = randomBytes(16);
    const hash = await scryptAsync(password, salt, KEY_LENGTH);
    return `${salt.toString('hex')}:${hash.toString('hex')}`;
};

const verifyPassword = async (
    password: string,
    stored: string
): Promise<boolean> => {
    const [saltHex, hashHex] = stored.split(':');
    const expected = Buffer.from(hashHex ?? '', 'hex');
    const actual = await scryptAsync(
        password,
        Buffer.from(saltHex ?? '', 'hex'),
        KEY_LENGTH
    );
    // compares in constant time, so the timing gives nothing away
    return (
        expected.length === actual.length && timingSafeEqual(expected, actual)
    );
};

export const createRoomAccess = ({
    now = Date.now,
}: { now?: () => number } = {}): IRoomAccess => {
    const passwords = new Map<string, string>(); // roomId → "salt:hash"
    const tokens = new Map<string, Set<string>>(); // roomId → join tokens
    const reservations = new Map<string, ReturnType<typeof setTimeout>>();
    const failures = new Map<string, { count: number; since: number }>();

    const issueToken = (roomId: string): string => {
        const token = randomBytes(24).toString('base64url');
        const roomTokens = tokens.get(roomId) ?? new Set<string>();
        roomTokens.add(token);
        tokens.set(roomId, roomTokens);
        return token;
    };

    const forget = (roomId: string) => {
        passwords.delete(roomId);
        tokens.delete(roomId);
        clearTimeout(reservations.get(roomId));
        reservations.delete(roomId);
    };

    const reserve = async (roomId: string, password: string) => {
        passwords.set(roomId, await hashPassword(password));

        // nobody joined in time: drop it (once someone joins, claim() keeps it)
        const timer = setTimeout(() => forget(roomId), RESERVATION_MS);
        timer.unref?.(); // don't keep the process alive for it
        reservations.set(roomId, timer);

        return issueToken(roomId);
    };

    // a few wrong guesses per client per minute, then wait
    const tooManyAttempts = (clientKey: string) => {
        const entry = failures.get(clientKey);
        if (!entry || now() - entry.since > ATTEMPT_WINDOW_MS) {
            failures.delete(clientKey);
            return false;
        }
        return entry.count >= MAX_FAILED_ATTEMPTS;
    };

    const recordFailure = (clientKey: string) => {
        const entry = failures.get(clientKey);
        if (!entry || now() - entry.since > ATTEMPT_WINDOW_MS) {
            failures.set(clientKey, { count: 1, since: now() });
        } else {
            entry.count++;
        }
    };

    const unlock = async (
        roomId: string,
        password: string,
        clientKey: string
    ): Promise<UnlockResult> => {
        const stored = passwords.get(roomId);
        if (!stored) {
            return { ok: false, reason: 'no-password' };
        }
        if (tooManyAttempts(clientKey)) {
            return { ok: false, reason: 'too-many-attempts' };
        }
        if (!(await verifyPassword(password, stored))) {
            recordFailure(clientKey);
            return { ok: false, reason: 'wrong-password' };
        }
        return { ok: true, token: issueToken(roomId) };
    };

    const hasValidToken = (roomId: string, token: string | undefined) =>
        !!token && !!tokens.get(roomId)?.has(token);

    return {
        reserve,
        isReserved: (roomId) => reservations.has(roomId),
        claim: (roomId) => {
            clearTimeout(reservations.get(roomId));
            reservations.delete(roomId);
        },
        hasPassword: (roomId) => passwords.has(roomId),
        unlock,
        canJoin: (roomId, token) =>
            !passwords.has(roomId) || hasValidToken(roomId, token),
        hasValidToken,
        forget,
    };
};
