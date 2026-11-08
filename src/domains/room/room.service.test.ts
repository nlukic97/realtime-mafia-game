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
        await roomService.createRoom('1', users.ALICE, users.ALICE);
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
            await roomService.createRoom('1', users.ALICE, users.ALICE),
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
            await roomService.createRoom('1', users.ALICE, users.ALICE),
            true
        );
        assert.notEqual(await roomService.getRoom('1'), null);

        // unable to create room
        assert.equal(
            await roomService.createRoom('1', users.BOB, users.BOB),
            false
        );

        // Bob is not in the room, Alice still is
        assert.equal(await roomService.isInRoom('1', users.BOB), false);
        assert.equal(await roomService.isInRoom('1', users.ALICE), true);
    });

    test('joining room that does not exist returns no-room', async () => {
        assert.equal(
            await roomService.joinRoom('1', users.BOB, users.BOB),
            'no-room'
        );
    });

    test('same user can not join the same room if they are already in it', async () => {
        // Alice creates and joins room 1
        assert.equal(
            await roomService.createRoom('1', users.ALICE, users.ALICE),
            true
        );

        // Alice tries to join same room again
        assert.equal(
            await roomService.joinRoom('1', users.ALICE, users.ALICE),
            'already-in-room'
        );

        // Bob joins room
        assert.equal(
            await roomService.joinRoom('1', users.BOB, users.BOB),
            'joined'
        );

        // Bob can't re-join room
        assert.equal(
            await roomService.joinRoom('1', users.BOB, users.BOB),
            'already-in-room'
        );
    });

    test('user can leave room after joining', async () => {
        // user creates room (and joins is), and Bob joins - 2 users in room
        assert.equal(
            await roomService.createRoom('1', users.ALICE, users.ALICE),
            true
        );
        assert.equal(
            await roomService.joinRoom('1', users.BOB, users.BOB),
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
            await roomService.createRoom('1', users.ALICE, users.ALICE),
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

        await roomService.createRoom('1', users.ALICE, users.ALICE);
        await roomService.joinRoom('1', users.BOB, users.BOB);
        await roomService.createRoom('2', users.BOB, users.BOB);

        assert.deepEqual(await roomService.listRooms(), [
            { roomId: '1', userCount: 2, maxUsers: 8 },
            { roomId: '2', userCount: 1, maxUsers: 8 },
        ]);

        assert.deepEqual(await roomService.getRoomSummary('1'), {
            roomId: '1',
            userCount: 2,
            maxUsers: 8,
        });
        assert.equal(await roomService.getRoomSummary('nope'), null);

        await roomService.leaveRoom('2', users.BOB);
        await roomService.deleteRoom('2');
        assert.deepEqual(await roomService.listRooms(), [
            { roomId: '1', userCount: 2, maxUsers: 8 },
        ]);
    });

    test('a nickname can only be used once per room', async () => {
        await roomService.createRoom('1', users.ALICE, 'Neo');

        // same nickname, also with different case or spaces
        assert.equal(
            await roomService.joinRoom('1', users.BOB, 'Neo'),
            'nickname-taken'
        );
        assert.equal(
            await roomService.joinRoom('1', users.BOB, '  neo '),
            'nickname-taken'
        );
        assert.equal(await roomService.isInRoom('1', users.BOB), false);

        // a different nickname works, and the same one is fine in another room
        assert.equal(
            await roomService.joinRoom('1', users.BOB, 'Trinity'),
            'joined'
        );
        assert.equal(await roomService.createRoom('2', users.BOB, 'Neo'), true);

        // once Neo leaves, the nickname is free again
        await roomService.leaveRoom('1', users.ALICE);
        assert.equal(await roomService.joinRoom('1', 'Carol', 'Neo'), 'joined');
    });

    test('a full room rejects the 9th user', async () => {
        await roomService.createRoom('1', 'user-0', 'player-0');
        const results = await Promise.all(
            [1, 2, 3, 4, 5, 6, 7].map((i) =>
                roomService.joinRoom('1', `user-${i}`, `player-${i}`)
            )
        );
        assert.ok(results.every((result) => result === 'joined'));
        assert.equal(
            await roomService.joinRoom('1', 'user-8', 'player-8'),
            'room-full'
        );
    });

    test('getNickname returns the nickname a user joined with', async () => {
        await roomService.createRoom('1', users.ALICE, 'Neo');
        assert.equal(await roomService.getNickname('1', users.ALICE), 'Neo');
        assert.equal(await roomService.getNickname('1', users.BOB), null);
        assert.equal(await roomService.getNickname('2', users.ALICE), null);
    });
});
