// src/domains/room/room.service.test.ts
import { beforeEach, describe, test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { createRoomService, type IRoomService } from './room.service.ts';
import { mediaCodecs } from '../../config/mediasoup.ts';
import type { types as mediasoupTypes } from 'mediasoup';

const users = {
    ALICE: 'Alice',
    BOB: 'Bob',
};

// a room member; the user id doubles as the playerId in these tests
const member = (nickname: string, playerId: string) => ({ nickname, playerId });

describe('RoomService tests', () => {
    let roomService: IRoomService;

    const close = mock.fn();
    const fakeRouter = { close };

    const fakeWorker = { createRouter: async () => fakeRouter };

    beforeEach(() => {
        close.mock.resetCalls(); // must be here

        roomService = createRoomService({
            worker: fakeWorker as unknown as mediasoupTypes.Worker,
            mediaCodecs,
        });
    });

    test('creating room creates expected object', async () => {
        await roomService.createRoom(
            '1',
            users.ALICE,
            member(users.ALICE, users.ALICE)
        );
        const room = await roomService.getRoom('1');

        assert.equal(room?.roomId, '1');
        assert.equal(room?.router, fakeRouter);
        assert.equal(room?.users.has(users.ALICE), true);
    });

    test('User can create room and is first member', async () => {
        // room and user don't exist
        assert.equal(await roomService.getRoom('1'), null);
        assert.equal(await roomService.isInRoom('1', users.ALICE), false);

        // creating room
        assert.equal(
            await roomService.createRoom(
                '1',
                users.ALICE,
                member(users.ALICE, users.ALICE)
            ),
            true
        );

        assert.notEqual(await roomService.getRoom('1'), null);
        assert.equal(await roomService.isInRoom('1', users.ALICE), true);
    });

    test('Room with an id can only be created once', async () => {
        // room does not exist
        assert.equal(await roomService.getRoom('1'), null);

        // creating room
        assert.equal(
            await roomService.createRoom(
                '1',
                users.ALICE,
                member(users.ALICE, users.ALICE)
            ),
            true
        );
        assert.notEqual(await roomService.getRoom('1'), null);

        // unable to create room
        assert.equal(
            await roomService.createRoom(
                '1',
                users.BOB,
                member(users.BOB, users.BOB)
            ),
            false
        );

        // Bob is not in the room, Alice still is
        assert.equal(await roomService.isInRoom('1', users.BOB), false);
        assert.equal(await roomService.isInRoom('1', users.ALICE), true);
    });

    test('joining room that does not exist returns no-room', async () => {
        assert.equal(
            await roomService.joinRoom(
                '1',
                users.BOB,
                member(users.BOB, users.BOB)
            ),
            'no-room'
        );
    });

    test('same user can not join the same room if they are already in it', async () => {
        // Alice creates and joins room 1
        assert.equal(
            await roomService.createRoom(
                '1',
                users.ALICE,
                member(users.ALICE, users.ALICE)
            ),
            true
        );

        // Alice tries to join same room again
        assert.equal(
            await roomService.joinRoom(
                '1',
                users.ALICE,
                member(users.ALICE, users.ALICE)
            ),
            'already-in-room'
        );

        // Bob joins room
        assert.equal(
            await roomService.joinRoom(
                '1',
                users.BOB,
                member(users.BOB, users.BOB)
            ),
            'joined'
        );

        // Bob can't re-join room
        assert.equal(
            await roomService.joinRoom(
                '1',
                users.BOB,
                member(users.BOB, users.BOB)
            ),
            'already-in-room'
        );
    });

    test('user can leave room after joining', async () => {
        // user creates room (and joins is), and Bob joins - 2 users in room
        assert.equal(
            await roomService.createRoom(
                '1',
                users.ALICE,
                member(users.ALICE, users.ALICE)
            ),
            true
        );
        assert.equal(
            await roomService.joinRoom(
                '1',
                users.BOB,
                member(users.BOB, users.BOB)
            ),
            'joined'
        );
        const room = await roomService.getRoom('1');
        assert.equal(room?.users.size, 2);

        // Alice leaves room, 1 member left
        assert.equal(await roomService.leaveRoom('1', users.ALICE), true);

        assert.equal(room?.users.size, 1);

        // Bob leaves room, 0 member left
        assert.equal(await roomService.leaveRoom('1', users.BOB), true);
        assert.equal(room?.users.size, 0);
    });

    test('room can only be deleted when it exists and all users left', async () => {
        // room can't be deleted if it wasn't made
        assert.equal(await roomService.deleteRoom('1'), false);

        // alice creates room, and is only member
        assert.equal(
            await roomService.createRoom(
                '1',
                users.ALICE,
                member(users.ALICE, users.ALICE)
            ),
            true
        );
        const room = await roomService.getRoom('1');
        assert.equal(room?.users.size, 1);

        // deleting room should fail
        assert.equal(await roomService.deleteRoom('1'), false);

        // alice leaves room, no users are left, but router not destroyed
        await roomService.leaveRoom('1', users.ALICE);
        assert.equal(room?.users.size, 0);
        assert.equal(close.mock.callCount(), 0); // router not closed yet

        // deleting room
        assert.equal(await roomService.deleteRoom('1'), true);
        assert.equal(close.mock.callCount(), 1); // router will be

        assert.equal(await roomService.getRoom('1'), null);
    });

    test('listRooms shows each room with its user count', async () => {
        assert.deepEqual(await roomService.listRooms(), []);

        await roomService.createRoom(
            '1',
            users.ALICE,
            member(users.ALICE, users.ALICE)
        );
        await roomService.joinRoom(
            '1',
            users.BOB,
            member(users.BOB, users.BOB)
        );
        await roomService.createRoom(
            '2',
            users.BOB,
            member(users.BOB, users.BOB)
        );

        assert.deepEqual(await roomService.listRooms(), [
            { roomId: '1', userCount: 2, maxUsers: 8, locked: false },
            { roomId: '2', userCount: 1, maxUsers: 8, locked: false },
        ]);

        assert.deepEqual(await roomService.getRoomSummary('1'), {
            roomId: '1',
            userCount: 2,
            maxUsers: 8,
            locked: false,
        });
        assert.equal(await roomService.getRoomSummary('nope'), null);

        await roomService.leaveRoom('2', users.BOB);
        await roomService.deleteRoom('2');
        assert.deepEqual(await roomService.listRooms(), [
            { roomId: '1', userCount: 2, maxUsers: 8, locked: false },
        ]);
    });

    test('a nickname can only be used once per room', async () => {
        await roomService.createRoom(
            '1',
            users.ALICE,
            member('Neo', users.ALICE)
        );

        // same nickname, also with different case or spaces
        assert.equal(
            await roomService.joinRoom(
                '1',
                users.BOB,
                member('Neo', users.BOB)
            ),
            'nickname-taken'
        );
        assert.equal(
            await roomService.joinRoom(
                '1',
                users.BOB,
                member('  neo ', users.BOB)
            ),
            'nickname-taken'
        );
        assert.equal(await roomService.isInRoom('1', users.BOB), false);

        // a different nickname works, and the same one is fine in another room
        assert.equal(
            await roomService.joinRoom(
                '1',
                users.BOB,
                member('Trinity', users.BOB)
            ),
            'joined'
        );
        assert.equal(
            await roomService.createRoom(
                '2',
                users.BOB,
                member('Neo', users.BOB)
            ),
            true
        );

        // once Neo leaves, the nickname is free again
        await roomService.leaveRoom('1', users.ALICE);
        assert.equal(
            await roomService.joinRoom('1', 'Carol', member('Neo', 'Carol')),
            'joined'
        );
    });

    test('a full room rejects the 9th user', async () => {
        await roomService.createRoom(
            '1',
            'user-0',
            member('player-0', 'user-0')
        );
        const results = await Promise.all(
            [1, 2, 3, 4, 5, 6, 7].map((i) =>
                roomService.joinRoom(
                    '1',
                    `user-${i}`,
                    member(`player-${i}`, `user-${i}`)
                )
            )
        );
        assert.ok(results.every((result) => result === 'joined'));
        assert.equal(
            await roomService.joinRoom(
                '1',
                'user-8',
                member('player-8', 'user-8')
            ),
            'room-full'
        );
    });

    test('getNickname returns the nickname a user joined with', async () => {
        await roomService.createRoom(
            '1',
            users.ALICE,
            member('Neo', users.ALICE)
        );
        assert.equal(await roomService.getNickname('1', users.ALICE), 'Neo');
        assert.equal(await roomService.getNickname('1', users.BOB), null);
        assert.equal(await roomService.getNickname('2', users.ALICE), null);
    });

    test('the same player (playerId) cannot join a room twice', async () => {
        await roomService.createRoom(
            '1',
            'socket-1',
            member('Neo', 'player-1')
        );

        // another socket (e.g. a second tab) with the same playerId
        assert.equal(
            await roomService.joinRoom(
                '1',
                'socket-2',
                member('Trinity', 'player-1')
            ),
            'already-in-room'
        );
    });

    test('members come back in join order', async () => {
        await roomService.createRoom('1', users.ALICE, member('Neo', 'p1'));
        await roomService.joinRoom('1', users.BOB, member('Trinity', 'p2'));

        assert.deepEqual(await roomService.getMembers('1'), [
            { userId: users.ALICE, nickname: 'Neo', playerId: 'p1' },
            { userId: users.BOB, nickname: 'Trinity', playerId: 'p2' },
        ]);
        assert.deepEqual(await roomService.getMembers('nope'), []);
    });

    test('a locked room rejects new members', async () => {
        assert.equal(await roomService.lockRoom('1'), null); // no room

        await roomService.createRoom('1', users.ALICE, member('Neo', 'p1'));
        const members = await roomService.lockRoom('1');
        assert.deepEqual(
            members?.map((m) => m.userId),
            [users.ALICE]
        );

        assert.equal(
            await roomService.joinRoom('1', users.BOB, member('Trinity', 'p2')),
            'game-in-progress'
        );
    });

    test('locked rooms are left out of the room list', async () => {
        await roomService.createRoom('1', users.ALICE, member('Neo', 'p1'));
        await roomService.createRoom('2', users.BOB, member('Trinity', 'p2'));
        await roomService.lockRoom('1');

        assert.deepEqual(
            (await roomService.listRooms()).map((room) => room.roomId),
            ['2']
        );
        assert.equal((await roomService.getRoomSummary('1'))?.locked, true);
    });

    test('room ids are 6-letter codes, without I or O', () => {
        const codes = new Set(
            Array.from({ length: 200 }, () =>
                roomService.generateRandomRoomId()
            )
        );
        for (const code of codes) {
            assert.match(code, /^[A-HJ-NP-Z]{6}$/);
        }
        assert.ok(codes.size > 190); // practically never the same twice
    });
});
