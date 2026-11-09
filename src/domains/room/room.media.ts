import type {
    Consumer,
    DtlsParameters,
    MediaKind,
    Producer,
    RtpCapabilities,
    RtpParameters,
    WebRtcServer,
    WebRtcTransport,
} from 'mediasoup/types';
import type { IRoomService } from './room.service.ts';

// Per-user mediasoup objects: two transports, a producer per kind, and the
// consumers of everyone else. Uses the room service for the router and membership.

// a consumer, plus whose media it carries and whether its client is ready for it
type ConsumerEntry = {
    consumer: Consumer;
    ownerUserId: string; // the user whose producer this consumes
    ready: boolean; // the client created its side and asked to resume
};

type UserMedia = {
    sendTransport: WebRtcTransport;
    receiveTransport: WebRtcTransport;
    producers: Map<MediaKind, Producer>;
    // consumers this user receives on their receive transport, by consumer id
    consumers: Map<string, ConsumerEntry>;
};

// may `viewerUserId` receive `ownerUserId`'s media right now? (e.g. the game's rules)
export type ReceivePolicy = (
    roomId: string,
    viewerUserId: string,
    ownerUserId: string
) => boolean;

export type ProducerInfo = {
    producerId: string;
    userId: string;
    nickname: string; // the producer owner's, for the video tile label
    kind: MediaKind;
};

type RoomMediaServiceArgs = {
    roomService: IRoomService;
    webRtcServer: WebRtcServer;
};

export interface IRoomMediaService {
    createWebRtcTransports: (
        roomId: string,
        userId: string
    ) => Promise<{
        sendTransport: WebRtcTransport;
        receiveTransport: WebRtcTransport;
    } | null>;
    connectTransport: (
        roomId: string,
        userId: string,
        transportId: string,
        dtlsParameters: DtlsParameters
    ) => Promise<boolean>;
    createProducer: (
        roomId: string,
        userId: string,
        kind: MediaKind,
        rtpParameters: RtpParameters
    ) => Promise<Producer | null>;
    getProducers: (
        roomId: string,
        exceptUserId: string
    ) => Promise<ProducerInfo[]>;
    createConsumer: (
        roomId: string,
        userId: string,
        producerId: string,
        rtpCapabilities: RtpCapabilities
    ) => Promise<Consumer | null>;
    resumeConsumer: (
        roomId: string,
        userId: string,
        consumerId: string
    ) => Promise<boolean>;
    closeUser: (roomId: string, userId: string) => void;
    // who may receive whose media; consumers follow it from now on
    setReceivePolicy: (policy: ReceivePolicy) => void;
    // pause / resume every ready consumer in the room to match the policy
    applyPolicy: (roomId: string) => Promise<void>;
}

export const createRoomMediaService = ({
    roomService,
    webRtcServer,
}: RoomMediaServiceArgs): IRoomMediaService => {
    // roomId → userId → that user's media
    const rooms = new Map<string, Map<string, UserMedia>>();

    // without a policy (no game), everyone receives everyone
    let policy: ReceivePolicy = () => true;
    const setReceivePolicy = (newPolicy: ReceivePolicy) => {
        policy = newPolicy;
    };

    const getUserMedia = (roomId: string, userId: string) =>
        rooms.get(roomId)?.get(userId);

    const createWebRtcTransports = async (roomId: string, userId: string) => {
        const router = await roomService.getRouter(roomId);
        if (!router || !(await roomService.isInRoom(roomId, userId))) {
            return null;
        }

        // UDP is faster; TCP (same port 3001) for networks that block UDP
        const options = {
            webRtcServer,
            enableUdp: true,
            enableTcp: true,
            preferUdp: true,
        };
        const sendTransport = await router.createWebRtcTransport(options);
        const receiveTransport = await router.createWebRtcTransport(options);

        // the user left while we were waiting: don't keep anything
        if (!(await roomService.isInRoom(roomId, userId))) {
            sendTransport.close();
            receiveTransport.close();
            return null;
        }

        // asked again (e.g. a retry): close the previous transports, don't leak them
        closeUser(roomId, userId);

        const roomMedia = rooms.get(roomId) ?? new Map<string, UserMedia>();
        rooms.set(roomId, roomMedia);
        roomMedia.set(userId, {
            sendTransport,
            receiveTransport,
            producers: new Map(),
            consumers: new Map(),
        });

        return { sendTransport, receiveTransport };
    };

    // connects the user's send or receive transport, whichever has this id
    const connectTransport = async (
        roomId: string,
        userId: string,
        transportId: string,
        dtlsParameters: DtlsParameters
    ): Promise<boolean> => {
        const media = getUserMedia(roomId, userId);
        const transport = [media?.sendTransport, media?.receiveTransport].find(
            (t) => t?.id === transportId
        );
        if (!transport) {
            return false;
        }

        await transport.connect({ dtlsParameters });
        return true;
    };

    // creates a producer on the user's send transport, one per kind
    const createProducer = async (
        roomId: string,
        userId: string,
        kind: MediaKind,
        rtpParameters: RtpParameters
    ): Promise<Producer | null> => {
        const media = getUserMedia(roomId, userId);
        if (!media) {
            return null;
        }

        // replace an existing producer of this kind instead of leaking it
        media.producers.get(kind)?.close();

        const producer = await media.sendTransport.produce({
            kind,
            rtpParameters,
        });
        media.producers.set(kind, producer);

        return producer;
    };

    // producers of every user in the room except `exceptUserId` (the user asking)
    const getProducers = async (
        roomId: string,
        exceptUserId: string
    ): Promise<ProducerInfo[]> => {
        const producers: { userId: string; producer: Producer }[] = [];

        for (const [userId, media] of rooms.get(roomId) ?? []) {
            if (userId === exceptUserId) {
                continue;
            }
            for (const producer of media.producers.values()) {
                if (!producer.closed) {
                    producers.push({ userId, producer });
                }
            }
        }

        // add each owner's nickname (membership lives in the room service)
        return Promise.all(
            producers.map(async ({ userId, producer }) => ({
                producerId: producer.id,
                userId,
                nickname: (await roomService.getNickname(roomId, userId)) ?? '',
                kind: producer.kind,
            }))
        );
    };

    // creates a paused consumer of `producerId` on the user's receive transport
    const createConsumer = async (
        roomId: string,
        userId: string,
        producerId: string,
        rtpCapabilities: RtpCapabilities
    ): Promise<Consumer | null> => {
        const router = await roomService.getRouter(roomId);
        const media = getUserMedia(roomId, userId);
        if (!router || !media) {
            return null;
        }

        // whose producer is this? (the policy decides per owner)
        const ownerUserId = [...(rooms.get(roomId) ?? [])].find(([, m]) =>
            [...m.producers.values()].some((p) => p.id === producerId)
        )?.[0];
        if (!ownerUserId) {
            return null;
        }

        // can this user's device decode the producer's codec?
        if (!router.canConsume({ producerId, rtpCapabilities })) {
            return null;
        }

        // paused until the client has created its side and asks to resume
        const consumer = await media.receiveTransport.consume({
            producerId,
            rtpCapabilities,
            paused: true,
        });

        // drop our reference once mediasoup closes the consumer itself
        media.consumers.set(consumer.id, {
            consumer,
            ownerUserId,
            ready: false,
        });
        consumer.on('transportclose', () =>
            media.consumers.delete(consumer.id)
        );
        consumer.on('producerclose', () => media.consumers.delete(consumer.id));

        return consumer;
    };

    const resumeConsumer = async (
        roomId: string,
        userId: string,
        consumerId: string
    ): Promise<boolean> => {
        const entry = getUserMedia(roomId, userId)?.consumers.get(consumerId);
        if (!entry) {
            return false;
        }

        // the client is ready; whether media actually flows is the policy's call.
        // Asking to resume can't get around it: if not allowed, it stays paused
        entry.ready = true;
        if (policy(roomId, userId, entry.ownerUserId)) {
            await entry.consumer.resume();
        }
        return true;
    };

    const applyPolicy = async (roomId: string) => {
        const changes: Promise<void>[] = [];

        for (const [viewerUserId, media] of rooms.get(roomId) ?? []) {
            for (const {
                consumer,
                ownerUserId,
                ready,
            } of media.consumers.values()) {
                if (!ready || consumer.closed) {
                    continue; // resumeConsumer applies the policy once it's ready
                }
                const allowed = policy(roomId, viewerUserId, ownerUserId);
                if (allowed && consumer.paused) {
                    changes.push(consumer.resume()); // also asks for a fresh keyframe
                } else if (!allowed && !consumer.paused) {
                    changes.push(consumer.pause());
                }
            }
        }

        const results = await Promise.allSettled(changes);
        for (const result of results) {
            if (result.status === 'rejected') {
                console.error(
                    'Pausing/resuming a consumer failed',
                    result.reason
                );
            }
        }
    };

    // closing the transports closes this user's producers and consumers;
    // other users' consumers of these producers then fire 'producerclose'
    const closeUser = (roomId: string, userId: string) => {
        const roomMedia = rooms.get(roomId);
        const media = roomMedia?.get(userId);
        if (!roomMedia || !media) {
            return;
        }

        media.sendTransport.close();
        media.receiveTransport.close();

        roomMedia.delete(userId);
        if (roomMedia.size === 0) {
            rooms.delete(roomId);
        }
    };

    return {
        createWebRtcTransports,
        connectTransport,
        createProducer,
        getProducers,
        createConsumer,
        resumeConsumer,
        closeUser,
        setReceivePolicy,
        applyPolicy,
    };
};
