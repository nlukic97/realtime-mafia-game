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

/**
 * The user id to play the "VOTED OUT" stamp for, or null.
 * Only on a live change from day to verdict where someone was voted out, once
 * per round (no stamp for a tie, a skip, or a reloaded verdict).
 */
export const shouldPlayVoteOut = (
    previous: GameState | null,
    next: GameState,
    lastPlayedRound: number
): string | null => {
    if (
        previous?.phase !== 'day' ||
        next.phase !== 'verdict' ||
        next.round === lastPlayedRound ||
        next.lastVerdict?.reason !== 'voted-out'
    ) {
        return null;
    }
    return next.lastVerdict.outUserId;
};

export type TileLook = {
    dead?: boolean; // greyscale
    blackout?: boolean; // faded to black
    centerLabel?: string; // "Dead" / "Sleeping", big across the tile
};

/**
 * How `player`'s tile looks to the viewer (`myUserId`) during a game:
 * - dead, to the living: black + "Dead" (the server sends nothing)
 * - dead, to the dead: greyscale at night (they see each other), black by day;
 *   the viewer's own tile too
 * - living but not sent to the viewer (night): frozen + "Sleeping" to the
 *   living, black + "Sleeping" to the dead
 * While a death effect plays on a tile (`dying`), it stays as it was.
 */
export const tileLook = (
    s: GameState,
    player: GameState['players'][number],
    myUserId: string | undefined,
    dying: Set<string>
): TileLook => {
    const inGame = s.phase !== 'waiting' && s.phase !== 'ended';
    if (!inGame || dying.has(player.userId)) {
        return {};
    }
    const me = s.players.find((p) => p.userId === myUserId);
    const meDead = !!me && !me.alive;
    const isMe = player.userId === myUserId;
    const receiving = isMe || player.receiving;

    if (!player.alive) {
        const blackout = isMe ? s.phase !== 'night' : !receiving;
        return {
            dead: true,
            blackout,
            centerLabel: blackout ? 'Dead' : undefined,
        };
    }
    if (!receiving) {
        return { blackout: meDead, centerLabel: 'Sleeping' };
    }
    return {};
};
