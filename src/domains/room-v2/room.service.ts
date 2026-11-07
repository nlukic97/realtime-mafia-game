import { v6 as uuidv6 } from 'uuid';
import type { types as mediasoupTypes } from 'mediasoup';
import type {
    Consumer,
    DtlsParameters,
    MediaKind,
    Producer,
    RtpCapabilities,
    RtpParameters,
} from 'mediasoup/types';

type TransportsType = {
    sendTransport: mediasoupTypes.WebRtcTransport | undefined;
    receiveTransport: mediasoupTypes.WebRtcTransport | undefined;
};

type UserType = {
    userId: string;
    transports: TransportsType;
    producers: {
        video: Producer | undefined;
        audio: Producer | undefined;
    };
    // consumers this user receives on their receive transport, by consumer id
    consumers: Map<string, Consumer>;
};

export type ProducerInfo = {
    producerId: string;
    userId: string;
    kind: MediaKind;
};

type RoomType = {
    roomId: string;
    router: mediasoupTypes.Router;
    users: Map<string, UserType>;
};

type RoomServiceArgs = {
    worker: mediasoupTypes.Worker;
    webRtcServer: mediasoupTypes.WebRtcServer;
    mediaCodecs: mediasoupTypes.RouterRtpCodecCapability[];
};

export interface IRoomService {
    generateRandomRoomId: () => string;
    createRoom: (roomId: string, userId: string) => Promise<boolean>;
    createWebRtcTransports: (
        roomId: string,
        userId: string
    ) => Promise<TransportsType | null>;
    getWebRtcTransports: (
        roomId: string,
        userId: string
    ) => Promise<TransportsType | null>;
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
    getRoom: (roomId: string) => Promise<RoomType | null>;
    getUser: (roomId: string, userId: string) => Promise<UserType | null>;
    deleteRoom: (roomId: string) => Promise<boolean>;
    joinRoom: (roomId: string, userId: string) => Promise<boolean>;
    leaveRoom: (roomId: string, userId: string) => Promise<boolean>;
}

const MAX_USERS_PER_ROOM = 8; // @todo potentially configurable as the game goes alog

export const createRoomService = ({
    worker,
    webRtcServer,
    mediaCodecs,
}: RoomServiceArgs): IRoomService => {
    /** Map that stores the rooms.
     * Key: roomId, Value: roomData, currently map of users)
     */
    const rooms = new Map<string, Promise<RoomType>>();

    const _createNewUserData = (userId: string): UserType => {
        return {
            userId: userId,
            transports: {
                sendTransport: undefined,
                receiveTransport: undefined,
            },
            producers: {
                video: undefined,
                audio: undefined,
            },
            consumers: new Map(),
        };
    };

    const _createNewRoomData = async (roomId: string): Promise<RoomType> => {
        // @todo error handling
        const router = await worker.createRouter({ mediaCodecs });
        return {
            roomId: roomId,
            router: router,
            users: new Map(),
        };
    };

    const generateRandomRoomId = (): string => {
        return uuidv6();
    };

    // returns true if room was created, false if not (meaning it already exists)
    const createRoom = async (
        roomId: string,
        userId: string
    ): Promise<boolean> => {
        // if room exists, return false
        if (rooms.has(roomId)) {
            return false;
        }

        // create new room with empty users map
        const roomPromise = _createNewRoomData(roomId);
        rooms.set(roomId, roomPromise);

        // create and add new user entry inside room.users map
        const newUserData = _createNewUserData(userId);

        try {
            const room = await roomPromise;
            room.users.set(userId, newUserData);

            console.log(`Room size`, room.users.size);

            return true;
        } catch (err) {
            rooms.delete(roomId);
            throw err;
        }
    };

    const createWebRtcTransports = async (
        roomId: string,
        userId: string
    ): Promise<TransportsType | null> => {
        const room = await getRoom(roomId);
        if (!room) {
            return null;
        }

        const user = room.users.get(userId);
        if (!user) {
            return null;
        }

        // asked again (e.g. a retry): don't leak the previous transports
        user.transports.sendTransport?.close();
        user.transports.receiveTransport?.close();

        const sendTransport = await room.router.createWebRtcTransport({
            webRtcServer,
            enableUdp: true,
            enableTcp: false,
        });

        const receiveTransport = await room.router.createWebRtcTransport({
            webRtcServer,
            enableUdp: true,
            enableTcp: false,
        });

        user.transports.sendTransport = sendTransport;
        user.transports.receiveTransport = receiveTransport;

        return { sendTransport, receiveTransport };
    };

    const getWebRtcTransports = async (
        roomId: string,
        userId: string
    ): Promise<TransportsType | null> => {
        const user = await getUser(roomId, userId);
        if (!user) {
            return null;
        }

        const transports = user.transports;

        return transports;
    };

    // connects the user's send or receive transport, whichever has this id
    const connectTransport = async (
        roomId: string,
        userId: string,
        transportId: string,
        dtlsParameters: DtlsParameters
    ): Promise<boolean> => {
        const user = await getUser(roomId, userId);
        if (!user) {
            return false;
        }

        const { sendTransport, receiveTransport } = user.transports;
        const transport = [sendTransport, receiveTransport].find(
            (t) => t?.id === transportId
        );
        if (!transport) {
            return false;
        }

        await transport.connect({ dtlsParameters });
        return true;
    };

    // creates a producer on the user's send transport and stores it by kind
    const createProducer = async (
        roomId: string,
        userId: string,
        kind: MediaKind,
        rtpParameters: RtpParameters
    ): Promise<Producer | null> => {
        const user = await getUser(roomId, userId);
        const sendTransport = user?.transports.sendTransport;
        if (!user || !sendTransport) {
            return null;
        }

        // one producer per kind: replace an existing one instead of leaking it
        user.producers[kind]?.close();

        const producer = await sendTransport.produce({ kind, rtpParameters });
        user.producers[kind] = producer;

        return producer;
    };

    // producers of every user in the room except `exceptUserId` (the user asking)
    const getProducers = async (
        roomId: string,
        exceptUserId: string
    ): Promise<ProducerInfo[]> => {
        const room = await rooms.get(roomId);
        if (!room) {
            return [];
        }

        const producers: ProducerInfo[] = [];
        for (const user of room.users.values()) {
            if (user.userId === exceptUserId) {
                continue;
            }
            for (const producer of [
                user.producers.video,
                user.producers.audio,
            ]) {
                if (producer && !producer.closed) {
                    producers.push({
                        producerId: producer.id,
                        userId: user.userId,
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
        const room = await rooms.get(roomId);
        const user = room?.users.get(userId);
        const receiveTransport = user?.transports.receiveTransport;
        if (!room || !user || !receiveTransport) {
            return null;
        }

        // can this user's device decode the producer's codec?
        if (!room.router.canConsume({ producerId, rtpCapabilities })) {
            return null;
        }

        // paused until the client has created its side and asks to resume
        const consumer = await receiveTransport.consume({
            producerId,
            rtpCapabilities,
            paused: true,
        });

        // drop our reference once mediasoup closes the consumer itself
        user.consumers.set(consumer.id, consumer);
        consumer.on('transportclose', () => user.consumers.delete(consumer.id));
        consumer.on('producerclose', () => user.consumers.delete(consumer.id));

        return consumer;
    };

    const resumeConsumer = async (
        roomId: string,
        userId: string,
        consumerId: string
    ): Promise<boolean> => {
        const user = await getUser(roomId, userId);
        const consumer = user?.consumers.get(consumerId);
        if (!consumer) {
            return false;
        }

        await consumer.resume();
        return true;
    };

    const getRoom = async (roomId: string): Promise<RoomType | null> => {
        return (await rooms.get(roomId)) ?? null;
    };

    const getUser = async (
        roomId: string,
        userId: string
    ): Promise<UserType | null> => {
        const room = await rooms.get(roomId);

        if (!room || !room.users.has(userId)) {
            return null;
        }

        return room.users.get(userId) ?? null;
    };

    const deleteRoom = async (roomId: string): Promise<boolean> => {
        const room = await rooms.get(roomId);

        if (!room || room.users.size >= 1) {
            return false;
        }
        room.router.close();

        rooms.delete(roomId);
        return true;
    };

    // returns true if user was added, false if not (meaning room does not exist)
    const joinRoom = async (
        roomId: string,
        userId: string
    ): Promise<boolean> => {
        const room = await rooms.get(roomId);

        if (!room || room.users.has(userId)) {
            return false;
        }

        // Not allowing more users than the
        if (room.users.size + 1 > MAX_USERS_PER_ROOM) {
            return false;
        }

        const newUserData = _createNewUserData(userId);

        room.users.set(userId, newUserData);

        console.log(`Room size`, room.users.size);
        return true;
    };

    // returns true if user was added, false if not (meaning room does not exist)
    const leaveRoom = async (
        roomId: string,
        userId: string
    ): Promise<boolean> => {
        const room = await rooms.get(roomId);

        const user = room?.users.get(userId);

        // if user doesn't exist, false
        if (!room || !user) {
            return false;
        }

        // closing the transports closes this user's producers and consumers;
        // other users' consumers of these producers then fire 'producerclose'
        user.transports.sendTransport?.close();
        user.transports.receiveTransport?.close();

        room.users.delete(userId);
        return true;
    };

    return {
        generateRandomRoomId,
        createRoom,
        createWebRtcTransports,
        getWebRtcTransports,
        connectTransport,
        createProducer,
        getProducers,
        createConsumer,
        resumeConsumer,
        getRoom,
        getUser,
        deleteRoom,
        joinRoom,
        leaveRoom,
    };
};
