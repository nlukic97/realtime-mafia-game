import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { GameState } from '../domains/game/game.events.ts';
import { shouldPlayKill, shouldPlayVoteOut, tileLook } from './game-effects.ts';

// a game state with just the fields shouldPlayKill looks at
const state = (
    phase: GameState['phase'],
    round: number,
    lastNight: GameState['lastNight'] = null,
    lastVerdict: GameState['lastVerdict'] = null
): GameState => ({
    phase,
    round,
    turn: null,
    deadline: null,
    serverTime: 0,
    hostUserId: null,
    minPlayers: 5,
    players: [],
    myRole: null,
    night: {},
    lastNight,
    votes: [],
    lastVerdict,
    winner: null,
});

const killed = { killedUserId: 'neo', attempted: false };

describe('shouldPlayKill', () => {
    test('dawn → morning with someone killed: play it for them', () => {
        assert.equal(
            shouldPlayKill(state('dawn', 1), state('morning', 1, killed), 0),
            'neo'
        );
    });

    test('an attempted murder plays nothing', () => {
        assert.equal(
            shouldPlayKill(
                state('dawn', 1),
                state('morning', 1, { killedUserId: null, attempted: true }),
                0
            ),
            null
        );
    });

    test('a repeated or reloaded morning state does not replay it', () => {
        assert.equal(
            shouldPlayKill(
                state('morning', 1, killed),
                state('morning', 1, killed),
                0
            ),
            null
        );
        assert.equal(
            shouldPlayKill(null, state('morning', 1, killed), 0),
            null
        );
    });

    test('the same round never plays twice', () => {
        assert.equal(
            shouldPlayKill(state('dawn', 1), state('morning', 1, killed), 1),
            null
        );
    });

    test('being voted out in the day plays nothing', () => {
        assert.equal(
            shouldPlayKill(
                state('day', 1, killed),
                state('verdict', 1, killed, {
                    outUserId: 'trinity',
                    reason: 'voted-out',
                }),
                0
            ),
            null
        );
    });
});

describe('shouldPlayVoteOut', () => {
    const out = (outUserId: string | null, reason = 'voted-out') =>
        ({ outUserId, reason }) as GameState['lastVerdict'];

    test('day → verdict with someone voted out: stamp them', () => {
        assert.equal(
            shouldPlayVoteOut(
                state('day', 2),
                state('verdict', 2, null, out('trinity')),
                0
            ),
            'trinity'
        );
    });

    test('a tie, a skip or no votes: no stamp', () => {
        for (const reason of ['tie', 'skipped', 'no-votes']) {
            assert.equal(
                shouldPlayVoteOut(
                    state('day', 2),
                    state('verdict', 2, null, out(null, reason)),
                    0
                ),
                null
            );
        }
    });

    test('a reloaded verdict, or the same round again: no stamp', () => {
        assert.equal(
            shouldPlayVoteOut(
                null,
                state('verdict', 2, null, out('trinity')),
                0
            ),
            null
        );
        assert.equal(
            shouldPlayVoteOut(
                state('day', 2),
                state('verdict', 2, null, out('trinity')),
                2
            ),
            null
        );
    });
});

describe('tileLook', () => {
    // a game with me (alive or dead) and others; `receiving` is what the
    // server says it sends me (the media rules)
    const player = (
        userId: string,
        alive: boolean,
        receiving: boolean
    ): GameState['players'][number] => ({
        userId,
        nickname: userId,
        alive,
        role: null,
        receiving,
    });
    const game = (
        phase: GameState['phase'],
        players: GameState['players']
    ): GameState => ({ ...state(phase, 1), players });
    const none = new Set<string>();

    test('alive, by day: living normal, dead black + "Dead"', () => {
        const s = game('day', [
            player('me', true, true),
            player('ann', true, true),
            player('bob', false, false),
        ]);
        assert.deepEqual(tileLook(s, s.players[1]!, 'me', none), {});
        assert.deepEqual(tileLook(s, s.players[2]!, 'me', none), {
            dead: true,
            blackout: true,
            centerLabel: 'Dead',
        });
    });

    test('alive, at night: sleeping players frozen + "Sleeping", dead black', () => {
        const s = game('night', [
            player('me', true, true),
            player('ann', true, false),
            player('bob', false, false),
        ]);
        assert.deepEqual(tileLook(s, s.players[1]!, 'me', none), {
            blackout: false,
            centerLabel: 'Sleeping',
        });
        assert.equal(tileLook(s, s.players[2]!, 'me', none).blackout, true);
    });

    test('dead, by day: the living normal; the dead, me included, black', () => {
        const s = game('day', [
            player('me', false, true),
            player('ann', true, true),
            player('bob', false, false),
        ]);
        assert.deepEqual(tileLook(s, s.players[1]!, 'me', none), {});
        assert.equal(tileLook(s, s.players[0]!, 'me', none).blackout, true);
        assert.equal(tileLook(s, s.players[2]!, 'me', none).blackout, true);
    });

    test('dead, at night: the dead (me too) greyscale, deciders live, others black', () => {
        const s = game('night', [
            player('me', false, true),
            player('decider', true, true),
            player('sleeper', true, false),
            player('bob', false, true),
        ]);
        assert.deepEqual(tileLook(s, s.players[0]!, 'me', none), {
            dead: true,
            blackout: false,
            centerLabel: undefined,
        });
        assert.deepEqual(tileLook(s, s.players[1]!, 'me', none), {});
        assert.deepEqual(tileLook(s, s.players[2]!, 'me', none), {
            blackout: true,
            centerLabel: 'Sleeping',
        });
        assert.equal(tileLook(s, s.players[3]!, 'me', none).blackout, false);
    });

    test('while a death effect plays, the tile stays as it was; no styling outside a game', () => {
        const s = game('morning', [
            player('me', true, true),
            player('bob', false, false),
        ]);
        assert.deepEqual(
            tileLook(s, s.players[1]!, 'me', new Set(['bob'])),
            {}
        );

        const ended = game('ended', [
            player('me', true, true),
            player('bob', false, true),
        ]);
        assert.deepEqual(tileLook(ended, ended.players[1]!, 'me', none), {});
    });
});
