import { beforeEach, describe, test, mock } from 'node:test';
import assert from 'node:assert/strict';
import type { types as mediasoupTypes } from 'mediasoup';
import {
    createMediaService,
    type IMediaService,
    type ReceivePolicy,
} from './media.service.ts';
import { mediaCodecs } from '../../config/mediasoup.ts';

const users = {
    ALICE: 'Alice',
    BOB: 'Bob',
};

const dtlsParameters = { fingerprints: [] };
const rtpParameters = { codecs: [], headerExtensions: [] };

// just enough of a mediasoup consumer: paused/resumed, with mocks to inspect
const createFakeConsumer = (producerId: string) => {
    const consumer = {
        id: `consumer-${++nextId}`,
        producerId,
        paused: true, // consumers are created paused
        closed: false,
        on: mock.fn(),
        pause: mock.fn(async () => {
            consumer.paused = true;
        }),
        resume: mock.fn(async () => {
            consumer.paused = false;
        }),
    };
    return consumer;
};
type FakeConsumer = ReturnType<typeof createFakeConsumer>;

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
    consume: mock.fn(async ({ producerId }: { producerId: string }) =>
        createFakeConsumer(producerId)
    ),
});
type FakeTransport = ReturnType<typeof createFakeTransport>;

describe('MediaService tests', () => {
    let mediaService: IMediaService;
    let createRouter: ReturnType<typeof mock.fn>;
    // the policy the media service follows; tests change it (e.g. night falls)
    let policy: ReceivePolicy;

    beforeEach(() => {
        policy = () => true;
        createRouter = mock.fn(async () => ({
            close: mock.fn(),
            createWebRtcTransport: async () => createFakeTransport(),
            canConsume: () => true,
        }));

        mediaService = createMediaService({
            worker: { createRouter } as unknown as mediasoupTypes.Worker,
            mediaCodecs,
            webRtcServer: {} as mediasoupTypes.WebRtcServer,
            canReceive: (...args) => policy(...args),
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

    test('a room gets one router, even when two ask at the same time', async () => {
        const [first, second] = await Promise.all([
            mediaService.createRouter('1'),
            mediaService.createRouter('1'),
        ]);
        assert.equal(first, second);
        assert.equal(createRouter.mock.callCount(), 1);
        assert.equal(await mediaService.getRouter('1'), first);
    });

    test('closeRouter closes the router and forgets the room', async () => {
        const router = (await mediaService.createRouter('1')) as unknown as {
            close: ReturnType<typeof mock.fn>;
        };

        mediaService.closeRouter('1');
        await Promise.resolve(); // closing waits for the router's promise

        assert.equal(router.close.mock.callCount(), 1);
        assert.equal(await mediaService.getRouter('1'), null);
    });

    test('transports need the room to have a router', async () => {
        // no router yet
        assert.equal(await createTransports('1', users.ALICE), null);

        // with a router: two different transports
        await mediaService.createRouter('1');
        const transports = await createTransports('1', users.ALICE);
        assert.ok(transports);
        assert.notEqual(
            transports.sendTransport.id,
            transports.receiveTransport.id
        );
    });

    test('creating transports again closes the previous ones', async () => {
        await mediaService.createRouter('1');
        const first = await createTransports('1', users.ALICE);
        assert.ok(first);

        await createTransports('1', users.ALICE);
        assert.equal(first.sendTransport.close.mock.callCount(), 1);
        assert.equal(first.receiveTransport.close.mock.callCount(), 1);
    });

    test('connectTransport connects the transport with that id', async () => {
        await mediaService.createRouter('1');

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
        await mediaService.createRouter('1');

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
        assert.deepEqual(mediaService.getProducers('1', users.BOB), [
            {
                producerId: producer.id,
                userId: users.ALICE,
                kind: 'video',
            },
        ]);
        assert.deepEqual(mediaService.getProducers('1', users.ALICE), []);
    });

    test('closeUser closes transports and removes their producers', async () => {
        await mediaService.createRouter('1');

        const transports = await createTransports('1', users.ALICE);
        assert.ok(transports);
        await mediaService.createProducer(
            '1',
            users.ALICE,
            'audio',
            rtpParameters
        );
        assert.equal(mediaService.getProducers('1', users.BOB).length, 1);

        mediaService.closeUser('1', users.ALICE);

        assert.equal(transports.sendTransport.close.mock.callCount(), 1);
        assert.equal(transports.receiveTransport.close.mock.callCount(), 1);
        assert.deepEqual(mediaService.getProducers('1', users.BOB), []);
    });

    // Alice produces video; Bob gets a consumer of it (paused, client not ready yet)
    const bobConsumesAlice = async () => {
        await mediaService.createRouter('1');
        await createTransports('1', users.ALICE);
        await createTransports('1', users.BOB);
        const producer = await mediaService.createProducer(
            '1',
            users.ALICE,
            'video',
            rtpParameters
        );
        const consumer = (await mediaService.createConsumer(
            '1',
            users.BOB,
            producer!.id,
            { codecs: [] }
        )) as unknown as FakeConsumer;
        assert.ok(consumer);
        return consumer;
    };

    test('when allowed, resuming a consumer just resumes it', async () => {
        const consumer = await bobConsumesAlice();
        assert.equal(
            await mediaService.resumeConsumer('1', users.BOB, consumer.id),
            true
        );
        assert.equal(consumer.paused, false);
    });

    test('a consumer the policy forbids stays paused, even when the client asks', async () => {
        const consumer = await bobConsumesAlice();
        const forbid = mock.fn(() => false);
        policy = forbid;

        assert.equal(
            await mediaService.resumeConsumer('1', users.BOB, consumer.id),
            true // the client still gets an OK reply
        );
        assert.equal(consumer.paused, true);
        assert.deepEqual(forbid.mock.calls[0]?.arguments, [
            '1',
            users.BOB, // viewer
            users.ALICE, // owner
        ]);
    });

    test('applyPolicy pauses and resumes ready consumers as the rule changes', async () => {
        const consumer = await bobConsumesAlice();
        let allowed = true;
        policy = () => allowed;
        await mediaService.resumeConsumer('1', users.BOB, consumer.id);
        assert.equal(consumer.paused, false);

        allowed = false; // e.g. night falls
        await mediaService.applyPolicy('1');
        assert.equal(consumer.paused, true);

        allowed = true; // e.g. morning
        await mediaService.applyPolicy('1');
        assert.equal(consumer.paused, false);
        assert.equal(consumer.resume.mock.callCount(), 2);
    });

    test('applyPolicy never resumes a consumer whose client is not ready yet', async () => {
        const consumer = await bobConsumesAlice();

        await mediaService.applyPolicy('1');
        assert.equal(consumer.paused, true);
        assert.equal(consumer.resume.mock.callCount(), 0);
    });
});
