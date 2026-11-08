import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { GameState } from '../domains/game/game.events.ts';
import { shouldPlayKill } from './game-effects.ts';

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
