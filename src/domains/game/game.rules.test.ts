import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { Role } from './game.config.ts';
import {
    canReceive,
    canSeeRole,
    checkWinner,
    resolveNight,
    tallyVotes,
    type RulesPlayer,
} from './game.rules.ts';

const p = (id: string, role: Role, alive = true): RulesPlayer => ({
    id,
    role,
    alive,
});

describe('resolveNight', () => {
    test('the target dies unless the doctor healed them', () => {
        assert.deepEqual(resolveNight(p('a', 'citizen'), 'b'), {
            killed: 'a',
            attempted: false,
        });
        assert.deepEqual(resolveNight(p('a', 'citizen'), 'a'), {
            killed: null,
            attempted: true,
        });
    });

    test('no target, or a target who already left, means nothing happens', () => {
        assert.deepEqual(resolveNight(null, null), {
            killed: null,
            attempted: false,
        });
        assert.deepEqual(resolveNight(p('a', 'citizen', false), null), {
            killed: null,
            attempted: false,
        });
    });
});

describe('tallyVotes', () => {
    const alive = new Set(['a', 'b', 'c', 'd']);

    test('the player with the most votes is out', () => {
        const votes = new Map([
            ['a', 'c'],
            ['b', 'c'],
            ['c', 'a'],
            ['d', null],
        ]);
        assert.deepEqual(tallyVotes(votes, alive), {
            out: 'c',
            reason: 'voted-out',
        });
    });

    test('a tie between players means nobody is out', () => {
        const votes = new Map([
            ['a', 'c'],
            ['b', 'd'],
        ]);
        assert.deepEqual(tallyVotes(votes, alive), {
            out: null,
            reason: 'tie',
        });
    });

    test('skip with the most votes means nobody is out; skip level with a player is a tie', () => {
        const votes = new Map<string, string | null>([
            ['a', null],
            ['b', null],
            ['c', 'a'],
        ]);
        assert.deepEqual(tallyVotes(votes, alive), {
            out: null,
            reason: 'skipped',
        });

        const even = new Map<string, string | null>([
            ['a', null],
            ['c', 'a'],
        ]);
        assert.deepEqual(tallyVotes(even, alive), { out: null, reason: 'tie' });
    });

    test('no votes at all means nobody is out', () => {
        assert.deepEqual(tallyVotes(new Map(), alive), {
            out: null,
            reason: 'no-votes',
        });
    });

    test('votes from or for players who are no longer alive do not count', () => {
        const votes = new Map([
            ['a', 'c'],
            ['x', 'b'], // x is dead
            ['y', 'b'], // y is dead
            ['b', 'z'], // z is dead
        ]);
        assert.equal(tallyVotes(votes, alive).out, 'c');
    });
});

describe('checkWinner', () => {
    test('citizens win when no mafia are alive', () => {
        assert.equal(
            checkWinner([p('a', 'mafia', false), p('b', 'citizen')]),
            'citizens'
        );
    });

    test('mafia win once they are at least as many as everyone else', () => {
        assert.equal(
            checkWinner([
                p('a', 'mafia'),
                p('b', 'doctor'),
                p('c', 'citizen', false),
            ]),
            'mafia'
        );
    });

    test('otherwise nobody has won yet', () => {
        assert.equal(
            checkWinner([p('a', 'mafia'), p('b', 'doctor'), p('c', 'citizen')]),
            null
        );
    });
});

describe('canSeeRole', () => {
    const mafia1 = p('m1', 'mafia');
    const mafia2 = p('m2', 'mafia');
    const doctor = p('d', 'doctor');
    const detective = p('t', 'detective');
    const deadCitizen = p('c', 'citizen', false);

    test('you see your own role, and mafia see mafia', () => {
        assert.equal(canSeeRole(doctor, doctor, 'day', null), true);
        assert.equal(canSeeRole(mafia1, mafia2, 'night', 'doctor'), true);
        assert.equal(canSeeRole(mafia1, doctor, 'night', 'doctor'), false);
        assert.equal(canSeeRole(doctor, mafia1, 'day', null), false);
    });

    test('the dead see no roles by day (except their own)', () => {
        for (const phase of [
            'dusk',
            'dawn',
            'morning',
            'day',
            'verdict',
        ] as const) {
            assert.equal(canSeeRole(deadCitizen, mafia1, phase, null), false);
            assert.equal(canSeeRole(deadCitizen, doctor, phase, null), false);
            assert.equal(
                canSeeRole(deadCitizen, deadCitizen, phase, null),
                true
            );
        }
    });

    test('at night the dead see the role of whoever is deciding, turn by turn', () => {
        assert.equal(canSeeRole(deadCitizen, mafia1, 'night', 'mafia'), true);
        assert.equal(canSeeRole(deadCitizen, doctor, 'night', 'mafia'), false);
        assert.equal(canSeeRole(deadCitizen, doctor, 'night', 'doctor'), true);
        assert.equal(canSeeRole(deadCitizen, mafia1, 'night', 'doctor'), false);
        assert.equal(
            canSeeRole(deadCitizen, detective, 'night', 'detective'),
            true
        );
    });

    test('everyone sees all roles when the game ends', () => {
        assert.equal(canSeeRole(undefined, mafia1, 'ended', null), true);
        assert.equal(canSeeRole(doctor, mafia1, 'ended', null), true);
        assert.equal(canSeeRole(undefined, mafia1, 'night', 'mafia'), false);
    });
});

describe('canReceive', () => {
    const mafia = p('m', 'mafia');
    const otherMafia = p('m2', 'mafia');
    const doctor = p('d', 'doctor');
    const detective = p('t', 'detective');
    const citizen = p('c', 'citizen');
    const otherCitizen = p('c2', 'citizen');
    const dead = p('x', 'citizen', false);
    const otherDead = p('y', 'doctor', false);

    test('waiting and after the game: everyone sees everyone', () => {
        assert.equal(canReceive('waiting', null, citizen, mafia), true);
        assert.equal(canReceive('ended', null, citizen, dead), true);
    });

    test('by day the living are live and the dead are frozen, for everyone', () => {
        for (const phase of ['morning', 'day', 'verdict'] as const) {
            for (const viewer of [mafia, citizen, dead]) {
                assert.equal(canReceive(phase, null, viewer, doctor), true);
                assert.equal(canReceive(phase, null, viewer, otherDead), false);
            }
        }
    });

    test('at night the living mafia see only each other', () => {
        assert.equal(canReceive('night', 'mafia', mafia, otherMafia), true);
        assert.equal(canReceive('night', 'mafia', mafia, doctor), false);
        assert.equal(canReceive('night', 'mafia', mafia, citizen), false);
        assert.equal(canReceive('night', 'mafia', mafia, dead), false);
    });

    test('at night other living players see nobody', () => {
        for (const viewer of [doctor, detective, citizen]) {
            for (const owner of [
                mafia,
                doctor,
                detective,
                otherCitizen,
                dead,
            ]) {
                if (viewer !== owner) {
                    assert.equal(
                        canReceive('night', 'mafia', viewer, owner),
                        false
                    );
                }
            }
        }
    });

    test('at night the dead see each other and whoever is deciding right now', () => {
        // the mafia's turn: the living mafia, not the doctor or detective
        assert.equal(canReceive('night', 'mafia', dead, mafia), true);
        assert.equal(canReceive('night', 'mafia', dead, doctor), false);
        assert.equal(canReceive('night', 'mafia', dead, detective), false);

        // the doctor's turn, then the detective's
        assert.equal(canReceive('night', 'doctor', dead, doctor), true);
        assert.equal(canReceive('night', 'doctor', dead, mafia), false);
        assert.equal(canReceive('night', 'detective', dead, detective), true);
        assert.equal(canReceive('night', 'detective', dead, doctor), false);

        // other dead players: always; living citizens: never
        assert.equal(canReceive('night', 'doctor', dead, otherDead), true);
        assert.equal(canReceive('night', 'mafia', dead, citizen), false);
    });
});
