import { beforeEach, describe, test, mock } from 'node:test';
import assert from 'node:assert/strict';
import type { types as mediasoupTypes } from 'mediasoup';
import { mediaCodecs } from '../../config/mediasoup.ts';
import { createRoomService, type IRoomService } from '../room/room.service.ts';
import {
    DEAD_TURN_MS,
    DUSK_MS,
    NIGHT_TURN_MS,
    ROLE_TABLE,
    type Role,
} from './game.config.ts';
import {
    assignRoles,
    createGameService,
    type IGameService,
} from './game.service.ts';

const ROOM = 'room-1';

describe('assignRoles', () => {
    test('gives the role counts from the table for 5-8 players', () => {
        for (const count of [5, 6, 7, 8]) {
            const roles = assignRoles(count);
            const table = ROLE_TABLE[count]!;
            const countOf = (role: string) =>
                roles.filter((r) => r === role).length;

            assert.equal(roles.length, count);
            assert.equal(countOf('mafia'), table.mafia);
            assert.equal(countOf('doctor'), table.doctor);
            assert.equal(countOf('detective'), table.detective);
            assert.equal(
                countOf('citizen'),
                count - table.mafia - table.doctor - table.detective
            );
        }
    });

    test('has no table for fewer than 5 or more than 8 players', () => {
        assert.throws(() => assignRoles(4));
        assert.throws(() => assignRoles(9));
    });
});

// a fake clock: timers only run when the test says so
const createFakeClock = () => {
    let time = 0;
    let timers: { at: number; ms: number; run: () => void }[] = [];

    return {
        now: () => time,
        schedule: (run: () => void, ms: number) => {
            const timer = { at: time + ms, ms, run };
            timers.push(timer);
            return () => {
                timers = timers.filter((t) => t !== timer);
            };
        },
        // the delay of the timer that would run next
        nextDelay: () => [...timers].sort((a, b) => a.at - b.at)[0]?.ms,
        // run the next timer (e.g. "the turn ran out of time")
        runNext: () => {
            const next = [...timers].sort((a, b) => a.at - b.at)[0];
            assert.ok(next, 'no timer is pending');
            timers = timers.filter((t) => t !== next);
            time = next.at;
            next.run();
        },
    };
};

describe('GameService tests', () => {
    let roomService: IRoomService;
    let gameService: IGameService;
    let clock: ReturnType<typeof createFakeClock>;

    beforeEach(() => {
        const fakeRouter = { close: mock.fn() };
        const fakeWorker = { createRouter: async () => fakeRouter };
        roomService = createRoomService({
            worker: fakeWorker as unknown as mediasoupTypes.Worker,
            mediaCodecs,
        });
        clock = createFakeClock();
        gameService = createGameService({
            roomService,
            random: () => 0, // predictable shuffles and random picks
            schedule: clock.schedule,
            now: clock.now,
        });
    });

    // users u1..uN join in order; u1 is the host
    const fillRoom = async (count: number) => {
        await roomService.createRoom(ROOM, 'u1', {
            nickname: 'n1',
            playerId: 'p1',
        });
        await Promise.all(
            Array.from({ length: count - 1 }, (_, i) =>
                roomService.joinRoom(ROOM, `u${i + 2}`, {
                    nickname: `n${i + 2}`,
                    playerId: `p${i + 2}`,
                })
            )
        );
    };

    const state = (userId: string) => gameService.getStateFor(ROOM, userId);

    // a player leaves the room mid-game (what the socket layer does on disconnect)
    const leave = async (userId: string) => {
        await roomService.leaveRoom(ROOM, userId);
        await gameService.playerLeft(ROOM, userId);
    };

    // starts a game with `count` players and returns who has which role
    const startWith = async (count: number) => {
        await fillRoom(count);
        assert.equal(await gameService.startGame(ROOM, 'u1'), 'started');

        // "The city goes to sleep...", then the first night
        assert.equal((await state('u1')).phase, 'dusk');
        clock.runNext();

        const ids = Array.from({ length: count }, (_, i) => `u${i + 1}`);
        const roles = new Map<string, Role>();
        await Promise.all(
            ids.map(async (id) => roles.set(id, (await state(id)).myRole!))
        );
        const all = (role: Role) => ids.filter((id) => roles.get(id) === role);
        return {
            mafia: all('mafia'),
            doctor: all('doctor')[0]!,
            detective: all('detective')[0]!,
            citizens: all('citizen'),
        };
    };

    // ---- starting

    test('only the host can start, and only with enough players', async () => {
        await fillRoom(4);
        assert.equal(
            await gameService.startGame(ROOM, 'u1'),
            'not-enough-players'
        );

        await roomService.joinRoom(ROOM, 'u5', {
            nickname: 'n5',
            playerId: 'p5',
        });
        assert.equal(await gameService.startGame(ROOM, 'u2'), 'not-host');
        assert.equal(await gameService.startGame(ROOM, 'u1'), 'started');
    });

    test('a game starts only once, even with two clicks at the same time', async () => {
        await fillRoom(5);
        const results = await Promise.all([
            gameService.startGame(ROOM, 'u1'),
            gameService.startGame(ROOM, 'u1'),
        ]);
        assert.deepEqual(results.sort(), ['already-started', 'started']);
    });

    test('starting locks the room and begins the first night with the mafia', async () => {
        const { mafia } = await startWith(5);

        assert.equal(
            await roomService.joinRoom(ROOM, 'u6', {
                nickname: 'n6',
                playerId: 'p6',
            }),
            'game-in-progress'
        );
        const s = await state(mafia[0]!); // the mafia decides, so they see the timer
        assert.equal(s.phase, 'night');
        assert.equal(s.round, 1);
        assert.equal(s.turn, 'mafia');
        assert.equal(s.deadline, DUSK_MS + NIGHT_TURN_MS);
    });

    test('while waiting, the first member is the host, and the next one takes over', async () => {
        await fillRoom(3);
        let s = await state('u2');
        assert.equal(s.phase, 'waiting');
        assert.equal(s.hostUserId, 'u1');

        await roomService.leaveRoom(ROOM, 'u1');
        s = await state('u2');
        assert.equal(s.hostUserId, 'u2');
    });

    // ---- a whole round

    test('a full round: kill, heal, check, morning, votes, and the citizens win', async () => {
        const { mafia, doctor, detective, citizens } = await startWith(5);
        const [killer] = mafia;
        const [victim, other] = citizens;

        // a lone mafia's proposal locks immediately → doctor's turn
        assert.equal(gameService.proposeKill(ROOM, killer!, victim!), 'ok');
        assert.equal((await state(doctor)).turn, 'doctor');

        assert.equal(gameService.heal(ROOM, doctor, other!), 'ok');
        assert.equal((await state(detective)).turn, 'detective');

        assert.equal(gameService.check(ROOM, detective, killer!), 'ok');

        // a short pause: the detective reads the result, the others see the turn go on
        assert.equal((await state(detective)).turn, 'detective');
        assert.equal((await state(detective)).night.checked?.isMafia, true);
        assert.equal((await state(other!)).night.checked, undefined);
        assert.equal(
            gameService.check(ROOM, detective, other!),
            'already-done'
        );
        clock.runNext();

        // dawn: everyone is awake, nothing is revealed yet (the victim still alive)
        let s = await state(detective);
        assert.equal(s.phase, 'dawn');
        assert.equal(s.lastNight, null);
        assert.ok(s.players.every((p) => p.alive));

        // morning: the victim died (the doctor healed someone else)
        clock.runNext();
        s = await state(detective);
        assert.equal(s.phase, 'morning');
        assert.deepEqual(s.lastNight, {
            killedUserId: victim,
            attempted: false,
        });
        assert.deepEqual(s.night.checked, {
            targetUserId: killer,
            isMafia: true,
        });

        // day: everyone left alive votes the mafia out → verdict straight away
        clock.runNext();
        assert.equal((await state(doctor)).phase, 'day');
        for (const voter of [doctor, detective, other!]) {
            assert.equal(gameService.vote(ROOM, voter, killer!), 'ok');
        }
        assert.equal(gameService.vote(ROOM, killer!, doctor), 'ok');

        // the verdict is shown in full first: "voted out", role still unknown
        s = await state(doctor);
        assert.equal(s.phase, 'verdict');
        assert.deepEqual(s.lastVerdict, {
            outUserId: killer,
            reason: 'voted-out',
        });
        assert.equal(s.winner, null);
        assert.equal(s.players.find((p) => p.userId === killer)?.role, null);

        // only then: the citizens win
        clock.runNext();
        s = await state(doctor);
        assert.equal(s.phase, 'ended');
        assert.equal(s.winner, 'citizens');

        // the end: every role revealed, the room open again, a new game possible
        assert.ok(s.players.every((p) => p.role !== null));
        await new Promise((resolve) => setImmediate(resolve)); // unlock runs async
        assert.equal(
            await roomService.joinRoom(ROOM, 'u6', {
                nickname: 'n6',
                playerId: 'p6',
            }),
            'joined'
        );
        assert.equal(await gameService.startGame(ROOM, 'u1'), 'started');
    });

    test('a doctor save means "attempted murder" and nobody dies', async () => {
        const { mafia, doctor, detective, citizens } = await startWith(5);
        gameService.proposeKill(ROOM, mafia[0]!, citizens[0]!);
        gameService.heal(ROOM, doctor, citizens[0]!);
        gameService.check(ROOM, detective, doctor);
        clock.runNext(); // the detective's pause → dawn
        clock.runNext(); // dawn → morning

        const s = await state(doctor);
        assert.deepEqual(s.lastNight, { killedUserId: null, attempted: true });
        assert.ok(s.players.every((p) => p.alive));
    });

    // ---- the mafia's turn

    test('two mafia: a rejected proposal can be replaced, and accepting locks it', async () => {
        const { mafia, citizens } = await startWith(7);
        const [a, b] = mafia as [string, string];

        assert.equal(gameService.proposeKill(ROOM, a, citizens[0]!), 'ok');
        // you can't accept your own proposal
        assert.equal(gameService.respondKill(ROOM, a, true), 'not-allowed');
        assert.equal(gameService.respondKill(ROOM, b, false), 'ok');
        assert.equal((await state(a)).night.proposal, null);

        assert.equal(gameService.proposeKill(ROOM, b, citizens[1]!), 'ok');
        assert.equal(gameService.respondKill(ROOM, a, true), 'ok');

        const s = await state(a);
        assert.equal(s.turn, 'doctor');
        assert.equal(s.night.targetUserId, citizens[1]);
    });

    test('mafia cannot target mafia, and no agreement in time means a random non-mafia', async () => {
        const { mafia, doctor } = await startWith(7);
        assert.equal(
            gameService.proposeKill(ROOM, mafia[0]!, mafia[1]!),
            'invalid-target'
        );

        clock.runNext(); // the mafia's 25s run out
        const s = await state(mafia[0]!);
        assert.equal(s.turn, 'doctor');
        assert.ok(s.night.targetUserId);
        assert.ok(!mafia.includes(s.night.targetUserId!));

        // the doctor and detective don't act either; dawn, then morning: someone died
        clock.runNext();
        clock.runNext();
        clock.runNext();
        const morning = await state(doctor);
        assert.equal(morning.phase, 'morning');
        assert.equal(morning.lastNight?.killedUserId, s.night.targetUserId);
    });

    // ---- doctor and detective

    test("a dead role's turn still runs, for a random time", async () => {
        const { mafia, doctor, citizens } = await startWith(6);
        await leave(doctor);

        gameService.proposeKill(ROOM, mafia[0]!, citizens[0]!);
        const s = await state(mafia[0]!);
        assert.equal(s.turn, 'doctor'); // shown as usual
        assert.equal(clock.nextDelay(), DEAD_TURN_MS.min); // random() = 0
    });

    test('the detective cannot check themselves; the doctor may heal themselves', async () => {
        const { mafia, doctor, detective, citizens } = await startWith(5);
        gameService.proposeKill(ROOM, mafia[0]!, citizens[0]!);

        assert.equal(gameService.heal(ROOM, doctor, doctor), 'ok');
        assert.equal(
            gameService.check(ROOM, detective, detective),
            'invalid-target'
        );
        assert.equal(gameService.check(ROOM, detective, citizens[1]!), 'ok');
        assert.equal((await state(detective)).night.checked?.isMafia, false);
    });

    test('actions out of turn are refused', async () => {
        const { mafia, doctor, citizens } = await startWith(5);
        assert.equal(
            gameService.heal(ROOM, doctor, citizens[0]!),
            'wrong-phase'
        );
        assert.equal(
            gameService.proposeKill(ROOM, citizens[0]!, citizens[1]!),
            'not-allowed'
        );
        assert.equal(
            gameService.vote(ROOM, mafia[0]!, citizens[0]!),
            'wrong-phase'
        );
    });

    // ---- the day

    test('votes: once each, not yourself, skip allowed; skip winning means nobody is out', async () => {
        const { mafia, doctor, detective, citizens } = await startWith(5);
        gameService.proposeKill(ROOM, mafia[0]!, citizens[0]!);
        gameService.heal(ROOM, doctor, citizens[0]!); // saved: all 5 alive
        gameService.check(ROOM, detective, doctor);
        clock.runNext(); // the detective's pause → dawn
        clock.runNext(); // dawn → morning
        clock.runNext(); // morning → day

        assert.equal(gameService.vote(ROOM, doctor, doctor), 'invalid-target');
        assert.equal(gameService.vote(ROOM, doctor, detective), 'ok');
        assert.equal(gameService.vote(ROOM, doctor, mafia[0]!), 'already-done');
        assert.equal(gameService.vote(ROOM, detective, doctor), 'ok');
        assert.equal(gameService.vote(ROOM, citizens[0]!, null), 'ok'); // skip

        // votes are public
        const s = await state(citizens[1]!);
        assert.equal(s.votes.length, 3);

        // the rest skip: 1 vote each for doctor and detective, 3 skips → nobody out
        gameService.vote(ROOM, citizens[1]!, null);
        gameService.vote(ROOM, mafia[0]!, null);
        const verdict = await state(doctor);
        assert.equal(verdict.phase, 'verdict');
        assert.deepEqual(verdict.lastVerdict, {
            outUserId: null,
            reason: 'skipped', // 3 skips beat 1 vote each
        });

        clock.runNext(); // → dusk
        assert.equal((await state(doctor)).phase, 'dusk');
        clock.runNext(); // → night 2
        assert.equal((await state(doctor)).round, 2);
    });

    // ---- winning and leaving

    test('leaving counts as dying and can hand the mafia the win', async () => {
        const { doctor, detective, citizens } = await startWith(5);
        // 1 mafia vs 4: three of the others leave → 1 vs 1
        await leave(citizens[0]!);
        await leave(citizens[1]!);
        assert.equal((await state(doctor)).phase, 'night'); // 1 vs 2: not yet
        await leave(detective);
        const s = await state(doctor);
        assert.equal(s.phase, 'ended');
        assert.equal(s.winner, 'mafia');
    });

    // ---- who sees what

    test('a living citizen sees no roles or night actions; mafia see mafia; the dead only watch the night', async () => {
        const { mafia, citizens } = await startWith(7);
        gameService.proposeKill(ROOM, mafia[0]!, citizens[0]!);

        const citizen = await state(citizens[1]!);
        assert.deepEqual(
            citizen.players.filter((p) => p.role).map((p) => p.userId),
            [citizens[1]]
        );
        assert.equal(citizen.night.proposal, undefined);
        assert.equal(citizen.night.healedUserId, undefined);

        const m = await state(mafia[0]!);
        assert.deepEqual(
            m.players
                .filter((p) => p.role)
                .map((p) => p.userId)
                .sort(),
            [...mafia].sort()
        );
        assert.equal(m.night.proposal?.targetUserId, citizens[0]);
        assert.equal(m.night.healedUserId, undefined);

        // a player who leaves is dead: at night they watch whoever is deciding
        // (the mafia's roles light up now) and see the night's actions
        await leave(citizens[2]!);
        let dead = await state(citizens[2]!);
        assert.deepEqual(
            dead.players
                .filter((p) => p.role && p.userId !== citizens[2])
                .map((p) => p.userId)
                .sort(),
            [...mafia].sort()
        );
        assert.equal(dead.night.proposal?.targetUserId, citizens[0]);
        assert.equal(dead.night.healedUserId, null);

        // the doctor's turn: now the doctor lights up instead of the mafia
        gameService.respondKill(ROOM, mafia[1]!, true);
        dead = await state(citizens[2]!);
        assert.deepEqual(
            dead.players
                .filter((p) => p.role && p.userId !== citizens[2])
                .map((p) => p.role),
            ['doctor']
        );

        // by day the dead know no more than anyone: no roles, no night actions
        clock.runNext(); // doctor's turn runs out
        clock.runNext(); // detective's turn runs out
        clock.runNext(); // dawn → morning
        dead = await state(citizens[2]!);
        assert.equal(dead.phase, 'morning');
        assert.deepEqual(
            dead.players.filter((p) => p.role).map((p) => p.userId),
            [citizens[2]]
        );
        assert.deepEqual(dead.night, {});
    });

    // ---- who receives whose media

    test('media: at night only mafia ↔ mafia (and the dead watch whoever decides); by day all live, the dead frozen', async () => {
        const { mafia, doctor, detective, citizens } = await startWith(7);
        const [m1, m2] = mafia as [string, string];
        const citizen = citizens[0]!;
        const can = (viewer: string, owner: string) =>
            gameService.canReceive(ROOM, viewer, owner);

        // night 1
        assert.equal(can(m1, m2), true);
        assert.equal(can(m1, citizen), false);
        assert.equal(can(citizen, m1), false);
        assert.equal(can(doctor, detective), false);

        // the state tells the page which tiles go dark
        const forCitizen = await state(citizen);
        assert.ok(
            forCitizen.players
                .filter((p) => p.userId !== citizen)
                .every((p) => !p.receiving)
        );

        // the citizen is killed; the others act → morning: everyone live, the dead frozen
        gameService.proposeKill(ROOM, m1, citizen);
        gameService.respondKill(ROOM, m2, true);
        gameService.heal(ROOM, doctor, doctor);
        gameService.check(ROOM, detective, m1);
        clock.runNext(); // the detective's pause

        // dawn: everyone wakes up, the victim too (not revealed yet)
        assert.equal((await state(doctor)).phase, 'dawn');
        assert.equal(can(doctor, citizen), true);

        clock.runNext(); // → morning
        assert.equal((await state(doctor)).phase, 'morning');
        assert.equal(can(doctor, m1), true);
        assert.equal(can(doctor, citizen), false); // dead: frozen
        assert.equal(can(citizen, doctor), true); // the dead watch the living by day

        // night 2: the dead citizen watches whoever is deciding, turn by turn
        clock.runNext(); // → day
        for (const voter of [m1, m2, doctor, detective, ...citizens.slice(1)]) {
            gameService.vote(ROOM, voter, null); // everyone skips → verdict
        }
        clock.runNext(); // → dusk
        clock.runNext(); // → night 2
        assert.equal((await state(doctor)).phase, 'night');

        // the mafia's turn: the dead see the mafia, nobody else
        assert.equal(can(citizen, m1), true);
        assert.equal(can(citizen, doctor), false);
        assert.equal(can(citizen, citizens[1]!), false);
        assert.equal(
            (await state(citizen)).players.find((p) => p.userId === m1)
                ?.receiving,
            true
        );

        // the doctor's turn: now the doctor, no longer the mafia
        gameService.proposeKill(ROOM, m1, citizens[1]!);
        gameService.respondKill(ROOM, m2, true);
        assert.equal((await state(doctor)).turn, 'doctor');
        assert.equal(can(citizen, doctor), true);
        assert.equal(can(citizen, m1), false);
        assert.equal(can(doctor, citizen), false); // the dead stay frozen for the doctor
    });

    test('at night only whoever is deciding (and the dead) see the countdown', async () => {
        const { mafia, doctor, citizens } = await startWith(5);
        const [killer] = mafia as [string];

        // the mafia's turn: the mafia sees it, nobody else does
        assert.ok((await state(killer)).deadline);
        assert.equal((await state(doctor)).deadline, null);
        assert.equal((await state(citizens[0]!)).deadline, null);

        // the doctor's turn: now the doctor, not the mafia; the dead always
        await leave(citizens[1]!);
        gameService.proposeKill(ROOM, killer, citizens[0]!);
        assert.ok((await state(doctor)).deadline);
        assert.equal((await state(killer)).deadline, null);
        assert.ok((await state(citizens[1]!)).deadline);
    });
});
