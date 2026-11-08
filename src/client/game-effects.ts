// When to play game effects. Pure (no DOM), so it can be tested in Node.

import type { GameState } from '../domains/game/game.events.ts';

/**
 * The user id to play the gunshot for, or null.
 * Only on a live change from dawn to morning with someone killed, and only
 * once per round: a reload or a repeated state during the morning doesn't replay it.
 */
export const shouldPlayKill = (
    previous: GameState | null,
    next: GameState,
    lastPlayedRound: number
): string | null => {
    if (
        previous?.phase !== 'dawn' ||
        next.phase !== 'morning' ||
        next.round === lastPlayedRound
    ) {
        return null;
    }
    return next.lastNight?.killedUserId ?? null;
};
