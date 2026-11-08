import { beforeEach, describe, test, mock } from 'node:test';
import assert from 'node:assert/strict';
import type { types as mediasoupTypes } from 'mediasoup';
import { mediaCodecs } from '../../config/mediasoup.ts';
import { createRoomService, type IRoomService } from '../room/room.service.ts';
import { ROLE_TABLE } from './game.config.ts';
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

describe('GameService tests', () => {
    let roomService: IRoomService;
    let gameService: IGameService;

    beforeEach(() => {
        const fakeRouter = { close: mock.fn() };
        const fakeWorker = { createRouter: async () => fakeRouter };
        roomService = createRoomService({
            worker: fakeWorker as unknown as mediasoupTypes.Worker,
            mediaCodecs,
        });
        // random() = 0 makes the shuffle predictable
        gameService = createGameService({ roomService, random: () => 0 });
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

    test('starting locks the room', async () => {
        await fillRoom(5);
        await gameService.startGame(ROOM, 'u1');

        assert.equal(
            await roomService.joinRoom(ROOM, 'u6', {
                nickname: 'n6',
                playerId: 'p6',
            }),
            'game-in-progress'
        );
    });

    test('everyone gets a role, but only sees their own (and mafia see mafia)', async () => {
        await fillRoom(7); // 2 mafia
        await gameService.startGame(ROOM, 'u1');

        const states = await Promise.all(
            [1, 2, 3, 4, 5, 6, 7].map((i) =>
                gameService.getStateFor(ROOM, `u${i}`)
            )
        );

        // every player has a role, and the counts match the table
        const roles = states.map((s) => s.myRole);
        assert.equal(roles.filter((r) => r === 'mafia').length, 2);
        assert.ok(roles.every((r) => r !== null));

        states.forEach((state, i) => {
            const userId = `u${i + 1}`;
            // the public player list never includes roles
            assert.ok(state.players.every((p) => !('role' in p)));

            if (state.myRole === 'mafia') {
                // a mafia player sees exactly the other mafia player
                const otherMafia = states
                    .map((s, j) => ({ s, id: `u${j + 1}` }))
                    .filter(
                        ({ s, id }) => s.myRole === 'mafia' && id !== userId
                    )
                    .map(({ id }) => id);
                assert.deepEqual(state.mafiaTeammates, otherMafia);
            } else {
                assert.deepEqual(state.mafiaTeammates, []);
            }
        });
    });

    test('while waiting, the first member is the host, and the next one takes over', async () => {
        await fillRoom(3);
        let state = await gameService.getStateFor(ROOM, 'u2');
        assert.equal(state.phase, 'waiting');
        assert.equal(state.hostUserId, 'u1');
        assert.equal(state.myRole, null);
        assert.equal(state.players.length, 3);

        await roomService.leaveRoom(ROOM, 'u1');
        state = await gameService.getStateFor(ROOM, 'u2');
        assert.equal(state.hostUserId, 'u2');
    });

    test('leaving during a game counts as dying', async () => {
        await fillRoom(5);
        await gameService.startGame(ROOM, 'u1');

        await roomService.leaveRoom(ROOM, 'u3');
        await gameService.playerLeft(ROOM, 'u3');

        const state = await gameService.getStateFor(ROOM, 'u1');
        assert.equal(state.phase, 'playing');
        assert.equal(state.players.length, 5); // still listed
        assert.equal(
            state.players.find((p) => p.userId === 'u3')?.alive,
            false
        );
        assert.equal(state.players.filter((p) => p.alive).length, 4);
    });
});
