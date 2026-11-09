// Pure game rules: no state, no timers, no sockets. Easy to test on their own.

import type { NightTurn, Phase, Role, Winner } from './game.config.ts';

export type RulesPlayer = { id: string; role: Role; alive: boolean };

// the mafia's target dies unless the doctor healed exactly them
export const resolveNight = (
    target: RulesPlayer | null,
    healedId: string | null
): { killed: string | null; attempted: boolean } => {
    if (!target || !target.alive) {
        return { killed: null, attempted: false }; // e.g. the target left the game
    }
    if (target.id === healedId) {
        return { killed: null, attempted: true };
    }
    return { killed: target.id, attempted: false };
};

// the day's result, and why (so the page can say it)
export type Verdict = {
    out: string | null;
    reason: 'voted-out' | 'tie' | 'skipped' | 'no-votes';
};

/**
 * Who is voted out: the player with strictly the most votes, and more than "skip".
 * Skip having the most votes, a tie (between players, or a player and skip),
 * or no votes at all means nobody. Votes from or for players who are no longer
 * alive don't count. `null` = a skip vote.
 */
export const tallyVotes = (
    votes: Map<string, string | null>,
    alive: Set<string>
): Verdict => {
    let skips = 0;
    const counts = new Map<string, number>();

    for (const [voter, target] of votes) {
        if (!alive.has(voter)) {
            continue;
        }
        if (target === null) {
            skips++;
        } else if (alive.has(target)) {
            counts.set(target, (counts.get(target) ?? 0) + 1);
        }
    }

    let best: string | null = null;
    let bestCount = 0;
    let tie = false;
    for (const [target, count] of counts) {
        if (count > bestCount) {
            best = target;
            bestCount = count;
            tie = false;
        } else if (count === bestCount) {
            tie = true;
        }
    }

    if (!best && skips === 0) {
        return { out: null, reason: 'no-votes' };
    }
    if (skips > bestCount) {
        return { out: null, reason: 'skipped' };
    }
    if (!best || tie || bestCount === skips) {
        return { out: null, reason: 'tie' };
    }
    return { out: best, reason: 'voted-out' };
};

// citizens win when no mafia are left; mafia win once they can't be outvoted
export const checkWinner = (players: RulesPlayer[]): Winner | null => {
    const living = players.filter((p) => p.alive);
    const mafia = living.filter((p) => p.role === 'mafia').length;
    const others = living.length - mafia;

    if (mafia === 0) {
        return 'citizens';
    }
    if (mafia >= others) {
        return 'mafia';
    }
    return null;
};

/**
 * Whether `viewer` may know `player`'s role: their own; mafia know mafia;
 * the dead only learn roles by watching the night: during each turn they see
 * the role of whoever is deciding. Everyone learns all roles when the game ends.
 */
export const canSeeRole = (
    viewer: RulesPlayer | undefined,
    player: RulesPlayer,
    phase: Phase,
    turn: NightTurn | null
): boolean => {
    if (phase === 'ended') {
        return true;
    }
    if (!viewer) {
        return false;
    }
    if (viewer.id === player.id) {
        return true;
    }
    if (!viewer.alive) {
        return phase === 'night' && player.role === turn;
    }
    return viewer.role === 'mafia' && player.role === 'mafia';
};

/**
 * Whether `viewer` may receive `owner`'s video and audio right now.
 * By day everyone sees the living; the dead are frozen and silent.
 * At night the living mafia see each other and nobody else; other living
 * players see nobody; the dead see each other and whoever is deciding right
 * now (the role whose turn it is), everyone else frozen.
 */
export const canReceive = (
    phase: Phase,
    turn: NightTurn | null,
    viewer: RulesPlayer | undefined,
    owner: RulesPlayer | undefined
): boolean => {
    if (phase === 'waiting' || phase === 'ended' || !owner) {
        return true;
    }
    if (phase !== 'night') {
        return owner.alive;
    }
    if (!viewer) {
        return false;
    }
    if (!viewer.alive) {
        return !owner.alive || owner.role === turn;
    }
    return viewer.role === 'mafia' && owner.alive && owner.role === 'mafia';
};

export const randomItem = <T>(
    items: T[],
    random: () => number
): T | undefined => items[Math.floor(random() * items.length)];

export const randomBetween = (
    min: number,
    max: number,
    random: () => number
): number => min + Math.floor(random() * (max - min + 1));
