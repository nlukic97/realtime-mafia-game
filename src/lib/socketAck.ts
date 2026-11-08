import type Logger from './Log.ts';

// every ack reply: either the data, or an error message the client can show/log
export type AckResponse<T = void> =
    | { ok: true; data: T }
    | { ok: false; error: string };

/**
 * Returns `respond`, which runs a handler and always answers the client's ack:
 * { ok: true, data } on success, { ok: false, error } if the handler throws.
 * Handlers just return data or throw, so no reply can be forgotten.
 */
export const createRespond =
    (log: Logger) =>
    async <T>(
        event: string,
        socket: { id: string },
        callback: ((response: AckResponse<T>) => void) | undefined,
        handler: () => Promise<T>
    ) => {
        // a client could emit without an ack; there's no one to answer then
        if (typeof callback !== 'function') {
            log.warn(`[${event}] socket ${socket.id} sent no ack callback`);
            return;
        }

        try {
            callback({ ok: true, data: await handler() });
        } catch (err) {
            const error = err instanceof Error ? err.message : String(err);
            log.error(`[${event}] socket ${socket.id}: ${error}`);
            callback({ ok: false, error });
        }
    };
