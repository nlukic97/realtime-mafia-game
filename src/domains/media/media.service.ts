import type {
    Consumer,
    DtlsParameters,
    MediaKind,
    Producer,
    Router,
    RouterRtpCodecCapability,
    RtpCapabilities,
    RtpParameters,
    WebRtcServer,
    WebRtcTransport,
    Worker,
} from 'mediasoup/types';

// Everything mediasoup, per room: the room's router, and per user two
// transports, a producer per kind, and the consumers of everyone else.
// Knows nothing about membership: the socket handlers check that first.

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

// a producer someone else in the room has, so the client can consume it
export type RoomProducer = {
    producerId: string;
    userId: string; // whose producer it is
    kind: MediaKind;
};

type MediaServiceArgs = {
    worker: Worker;
    mediaCodecs: RouterRtpCodecCapability[];
    webRtcServer: WebRtcServer;
    // who may receive whose media; without one, everyone receives everyone
    canReceive?: ReceivePolicy;
};

export interface IMediaService {
    // the room's router: created once, however many ask at the same time
    createRouter: (roomId: string) => Promise<Router>;
    getRouter: (roomId: string) => Promise<Router | null>;
    // closing the router also closes everything created on it
    closeRouter: (roomId: string) => void;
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
    getProducers: (roomId: string, exceptUserId: string) => RoomProducer[];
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
    // pause / resume every ready consumer in the room to match the policy
    applyPolicy: (roomId: string) => Promise<void>;
}

export const createMediaService = ({
    worker,
    mediaCodecs,
    webRtcServer,
    canReceive = () => true,
}: MediaServiceArgs): IMediaService => {
    /** roomId → the room's router. A promise, stored before any await,
     * so two users creating the same room at once get the same router
     */
    const routers = new Map<string, Promise<Router>>();
    // roomId → userId → that user's media
    const rooms = new Map<string, Map<string, UserMedia>>();

    const createRouter = (roomId: string): Promise<Router> => {
        const existing = routers.get(roomId);
        if (existing) {
            return existing;
        }

        const router = worker.createRouter({ mediaCodecs });
        routers.set(roomId, router);
        // failed: forget it, so the next attempt can try again
        router.catch(() => routers.delete(roomId));
        return router;
    };

    const getRouter = async (roomId: string): Promise<Router | null> => {
        try {
            return (await routers.get(roomId)) ?? null;
        } catch {
            return null; // its creation failed
        }
    };

    const closeRouter = (roomId: string) => {
        const router = routers.get(roomId);
        routers.delete(roomId);
        rooms.delete(roomId);
        // closes it even if it's still being created
        router?.then((r) => r.close()).catch(() => {});
    };

    const getUserMedia = (roomId: string, userId: string) =>
        rooms.get(roomId)?.get(userId);

    const createWebRtcTransports = async (roomId: string, userId: string) => {
        const router = await getRouter(roomId);
        if (!router) {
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
    const getProducers = (
        roomId: string,
        exceptUserId: string
    ): RoomProducer[] => {
        const producers: RoomProducer[] = [];

        for (const [userId, media] of rooms.get(roomId) ?? []) {
            if (userId === exceptUserId) {
                continue;
            }
            for (const producer of media.producers.values()) {
                if (!producer.closed) {
                    producers.push({
                        producerId: producer.id,
                        userId,
                        kind: producer.kind,
                    });
                }
            }
        }
        return producers;
    };

    // creates a paused consumer of `producerId` on the user's receive transport
    const createConsumer = async (
        roomId: string,
        userId: string,
        producerId: string,
        rtpCapabilities: RtpCapabilities
    ): Promise<Consumer | null> => {
        const router = await getRouter(roomId);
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
        if (canReceive(roomId, userId, entry.ownerUserId)) {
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
                const allowed = canReceive(roomId, viewerUserId, ownerUserId);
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
        createRouter,
        getRouter,
        closeRouter,
        createWebRtcTransports,
        connectTransport,
        createProducer,
        getProducers,
        createConsumer,
        resumeConsumer,
        closeUser,
        applyPolicy,
    };
};
