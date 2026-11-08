import { beforeEach, describe, test, mock } from 'node:test';
import assert from 'node:assert/strict';
import type { types as mediasoupTypes } from 'mediasoup';
import { createRoomService, type IRoomService } from './room.service.ts';
import {
    createRoomMediaService,
    type IRoomMediaService,
} from './room.media.ts';
import { mediaCodecs } from '../../config/mediasoup.ts';

const users = {
    ALICE: 'Alice',
    BOB: 'Bob',
};

// a room member; the user id doubles as the playerId in these tests
const member = (nickname: string, playerId: string) => ({ nickname, playerId });

const dtlsParameters = { fingerprints: [] };
const rtpParameters = { codecs: [], headerExtensions: [] };

// just enough of a mediasoup transport / producer for the media service
let nextId = 0;
const createFakeTransport = () => ({
    id: `transport-${++nextId}`,
    close: mock.fn(),
    connect: mock.fn(async () => {}),
    produce: mock.fn(async ({ kind }: { kind: string }) => ({
        id: `producer-${++nextId}`,
        kind,
        closed: false,
        close: mock.fn(),
    })),
});
type FakeTransport = ReturnType<typeof createFakeTransport>;

describe('RoomMediaService tests', () => {
    let roomService: IRoomService;
    let mediaService: IRoomMediaService;

    beforeEach(() => {
        const fakeRouter = {
            close: mock.fn(),
            createWebRtcTransport: async () => createFakeTransport(),
        };
        const fakeWorker = { createRouter: async () => fakeRouter };

        roomService = createRoomService({
            worker: fakeWorker as unknown as mediasoupTypes.Worker,
            mediaCodecs,
        });
        mediaService = createRoomMediaService({
            roomService,
            webRtcServer: {} as mediasoupTypes.WebRtcServer,
        });
    });

    // the fake transports the service created, typed so we can inspect the mocks
    const createTransports = async (roomId: string, userId: string) =>
        (await mediaService.createWebRtcTransports(
            roomId,
            userId
        )) as unknown as {
            sendTransport: FakeTransport;
            receiveTransport: FakeTransport;
        } | null;

    test('transports are only created for users in the room', async () => {
        // no room
        assert.equal(await createTransports('1', users.ALICE), null);

        // room exists, but Bob isn't in it
        await roomService.createRoom(
            '1',
            users.ALICE,
            member(users.ALICE, users.ALICE)
        );
        assert.equal(await createTransports('1', users.BOB), null);

        // Alice is in it: two different transports
        const transports = await createTransports('1', users.ALICE);
        assert.ok(transports);
        assert.notEqual(
            transports.sendTransport.id,
            transports.receiveTransport.id
        );
    });

    test('creating transports again closes the previous ones', async () => {
        await roomService.createRoom(
            '1',
            users.ALICE,
            member(users.ALICE, users.ALICE)
        );
        const first = await createTransports('1', users.ALICE);
        assert.ok(first);

        await createTransports('1', users.ALICE);
        assert.equal(first.sendTransport.close.mock.callCount(), 1);
        assert.equal(first.receiveTransport.close.mock.callCount(), 1);
    });

    test('connectTransport connects the transport with that id', async () => {
        await roomService.createRoom(
            '1',
            users.ALICE,
            member(users.ALICE, users.ALICE)
        );

        // no transports yet
        assert.equal(
            await mediaService.connectTransport(
                '1',
                users.ALICE,
                'transport-x',
                dtlsParameters
            ),
            false
        );

        const transports = await createTransports('1', users.ALICE);
        assert.ok(transports);

        // unknown id
        assert.equal(
            await mediaService.connectTransport(
                '1',
                users.ALICE,
                'transport-x',
                dtlsParameters
            ),
            false
        );

        // the receive transport's id connects the receive transport only
        assert.equal(
            await mediaService.connectTransport(
                '1',
                users.ALICE,
                transports.receiveTransport.id,
                dtlsParameters
            ),
            true
        );
        assert.equal(transports.receiveTransport.connect.mock.callCount(), 1);
        assert.equal(transports.sendTransport.connect.mock.callCount(), 0);
    });

    test('producers are listed for everyone except their owner', async () => {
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

        // no send transport yet
        assert.equal(
            await mediaService.createProducer(
                '1',
                users.ALICE,
                'video',
                rtpParameters
            ),
            null
        );

        await createTransports('1', users.ALICE);
        const producer = await mediaService.createProducer(
            '1',
            users.ALICE,
            'video',
            rtpParameters
        );
        assert.ok(producer);

        // Bob sees Alice's producer, Alice doesn't see her own
        assert.deepEqual(await mediaService.getProducers('1', users.BOB), [
            {
                producerId: producer.id,
                userId: users.ALICE,
                nickname: users.ALICE,
                kind: 'video',
            },
        ]);
        assert.deepEqual(await mediaService.getProducers('1', users.ALICE), []);
    });

    test('closeUser closes transports and removes their producers', async () => {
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

        const transports = await createTransports('1', users.ALICE);
        assert.ok(transports);
        await mediaService.createProducer(
            '1',
            users.ALICE,
            'audio',
            rtpParameters
        );
        assert.equal(
            (await mediaService.getProducers('1', users.BOB)).length,
            1
        );

        mediaService.closeUser('1', users.ALICE);

        assert.equal(transports.sendTransport.close.mock.callCount(), 1);
        assert.equal(transports.receiveTransport.close.mock.callCount(), 1);
        assert.deepEqual(await mediaService.getProducers('1', users.BOB), []);
    });
});
