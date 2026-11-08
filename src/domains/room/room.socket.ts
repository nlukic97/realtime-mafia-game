import type Logger from '../../lib/Log.ts';
import type {
    AckResponse,
    ClientToServerEvents,
    RoomServer,
    RoomSocket,
} from './room.events.ts';
import type { IRoomMediaService } from './room.media.ts';
import type { IRoomService, JoinResult, RoomChange } from './room.service.ts';

const MAX_NICKNAME_LENGTH = 20;

type RoomSocketDeps = {
    log: Logger;
    roomService: IRoomService;
    mediaService: IRoomMediaService;
    // tells the lobby a room was created, changed size or was deleted
    notifyLobby: (change: RoomChange) => void;
};

export const registerRoomSocket = (
    io: RoomServer,
    { log, roomService, mediaService, notifyLobby }: RoomSocketDeps
) => {
    /**
     * Runs a handler and always answers the client's ack:
     * { ok: true, data } on success, { ok: false, error } if the handler throws.
     * Handlers just return data or throw, so no reply can be forgotten.
     */
    const respond = async <T>(
        event: string,
        socket: RoomSocket,
        callback: ((response: AckResponse<T>) => void) | undefined,
        handler: () => Promise<T>
    ) => {
        // a client could emit without an ack; there's no one to answer then
        if (typeof callback !== 'function') {
            log.warn(`[${event}] socket ${socket.id} sent no ack callback`);
            return;
        }

        try {
            callback({ ok: true, data: await handler() });
        } catch (err) {
            const error = err instanceof Error ? err.message : String(err);
            log.error(`[${event}] socket ${socket.id}: ${error}`);
            callback({ ok: false, error });
        }
    };

    // the room this socket joined; every event after joinRoom acts on it
    const requireRoomId = (socket: RoomSocket): string => {
        const { roomId } = socket.data;
        if (!roomId) {
            throw Error('Not in a room');
        }
        return roomId;
    };

    // what the user sees when joining fails
    const joinErrors: Record<Exclude<JoinResult, 'joined'>, string> = {
        'no-room': 'Room not found',
        'already-in-room': 'Already in this room',
        'room-full': 'The room is full',
        'nickname-taken': 'That nickname is already taken in this room',
    };

    const handleJoinRoom = async (
        socket: RoomSocket,
        data: { roomId?: unknown; nickname?: unknown } | undefined
    ) => {
        const roomId = data?.roomId;
        if (typeof roomId !== 'string' || !roomId) {
            throw Error('Invalid room id');
        }

        const nickname =
            typeof data?.nickname === 'string' ? data.nickname.trim() : '';
        if (!nickname || nickname.length > MAX_NICKNAME_LENGTH) {
            throw Error(
                `Nickname must be 1-${MAX_NICKNAME_LENGTH} characters long`
            );
        }

        if (socket.data.roomId) {
            throw Error('Already in a room');
        }

        log.info(
            `Socket ${socket.id} (${nickname}) is entering room ${roomId}.`
        );

        // create room, or join existing room (which checks the nickname)
        const created = await roomService.createRoom(
            roomId,
            socket.id,
            nickname
        );
        if (!created) {
            const result = await roomService.joinRoom(
                roomId,
                socket.id,
                nickname
            );
            if (result !== 'joined') {
                throw Error(joinErrors[result]);
            }
        }

        const router = await roomService.getRouter(roomId);
        if (!router) {
            throw Error('Room not found');
        }

        socket.data.roomId = roomId;
        socket.data.nickname = nickname;
        await socket.join(roomId);

        const summary = await roomService.getRoomSummary(roomId);
        if (summary) {
            notifyLobby({
                type: created ? 'created' : 'updated',
                room: summary,
            });
        }

        return router.rtpCapabilities;
    };

    const handleCreateWebRtcTransports = async (socket: RoomSocket) => {
        const roomId = requireRoomId(socket);

        const transports = await mediaService.createWebRtcTransports(
            roomId,
            socket.id
        );
        if (!transports) {
            throw Error('Unable to create transports');
        }
        const { sendTransport, receiveTransport } = transports;

        log.info(`Socket ${socket.id} has transports in room ${roomId}`);

        // only what the client needs to create its copy of each transport
        return {
            sendTransportData: {
                id: sendTransport.id,
                iceParameters: sendTransport.iceParameters,
                iceCandidates: sendTransport.iceCandidates,
                dtlsParameters: sendTransport.dtlsParameters,
            },
            receiveTransportData: {
                id: receiveTransport.id,
                iceParameters: receiveTransport.iceParameters,
                iceCandidates: receiveTransport.iceCandidates,
                dtlsParameters: receiveTransport.dtlsParameters,
            },
        };
    };

    const handleTransportConnect = async (
        socket: RoomSocket,
        data: Parameters<ClientToServerEvents['transportConnect']>[0]
    ) => {
        const roomId = requireRoomId(socket);

        const connected = await mediaService.connectTransport(
            roomId,
            socket.id,
            data.transportId,
            data.dtlsParameters
        );
        if (!connected) {
            throw Error(`Transport ${data.transportId} not found`);
        }
    };

    const handleMakeProducer = async (
        socket: RoomSocket,
        data: Parameters<ClientToServerEvents['makeProducer']>[0]
    ) => {
        const roomId = requireRoomId(socket);

        if (data.kind !== 'audio' && data.kind !== 'video') {
            throw Error(`Invalid producer kind ${String(data.kind)}`);
        }

        const producer = await mediaService.createProducer(
            roomId,
            socket.id,
            data.kind,
            data.rtpParameters
        );
        if (!producer) {
            throw Error('Unable to create producer');
        }

        // let everyone else in the room know they can consume this producer
        socket.to(roomId).emit('newProducer', {
            producerId: producer.id,
            userId: socket.id,
            nickname: socket.data.nickname ?? '',
            kind: producer.kind,
        });

        return { id: producer.id };
    };

    const handleGetProducers = async (socket: RoomSocket) => {
        const roomId = requireRoomId(socket);
        return mediaService.getProducers(roomId, socket.id);
    };

    const handleConsume = async (
        socket: RoomSocket,
        data: Parameters<ClientToServerEvents['consume']>[0]
    ) => {
        const roomId = requireRoomId(socket);

        // owner of the producer, so the client knows whose video this is
        const producers = await mediaService.getProducers(roomId, socket.id);
        const producerInfo = producers.find(
            (p) => p.producerId === data.producerId
        );
        if (!producerInfo) {
            throw Error(`Producer ${data.producerId} not found`);
        }

        const consumer = await mediaService.createConsumer(
            roomId,
            socket.id,
            data.producerId,
            data.rtpCapabilities
        );
        if (!consumer) {
            throw Error(`Unable to consume producer ${data.producerId}`);
        }

        return {
            id: consumer.id,
            producerId: consumer.producerId,
            kind: consumer.kind,
            rtpParameters: consumer.rtpParameters,
            userId: producerInfo.userId,
        };
    };

    const handleResumeConsumer = async (
        socket: RoomSocket,
        data: Parameters<ClientToServerEvents['resumeConsumer']>[0]
    ) => {
        const roomId = requireRoomId(socket);

        const resumed = await mediaService.resumeConsumer(
            roomId,
            socket.id,
            data.consumerId
        );
        if (!resumed) {
            throw Error(`Consumer ${data.consumerId} not found`);
        }
    };

    const handleDisconnect = async (socket: RoomSocket) => {
        const { roomId } = socket.data;
        if (!roomId) {
            return; // never joined a room, nothing to clean up
        }

        log.info(`Socket ${socket.id} has disconnected from room ${roomId}`);

        try {
            // media first (closes transports → producers/consumers), then membership
            mediaService.closeUser(roomId, socket.id);
            const left = await roomService.leaveRoom(roomId, socket.id);
            if (!left) {
                throw Error('User was not in the room');
            }

            // tell the others to remove this user's video and consumers
            socket.to(roomId).emit('removeUserVideo', socket.id);

            // deleted only if this was the last user
            if (await roomService.deleteRoom(roomId)) {
                log.info(`Room ${roomId} has been deleted`);
                notifyLobby({ type: 'deleted', roomId });
            } else {
                const summary = await roomService.getRoomSummary(roomId);
                if (summary) {
                    notifyLobby({ type: 'updated', room: summary });
                }
            }
        } catch (err) {
            const error = err instanceof Error ? err.message : String(err);
            log.error(`[disconnect] socket ${socket.id}: ${error}`);
        }
    };

    io.on('connection', (socket: RoomSocket) => {
        log.info(`Socket ${socket.id} has connected.`);

        socket.on('joinRoom', (data, callback) =>
            respond('joinRoom', socket, callback, () =>
                handleJoinRoom(socket, data)
            )
        );

        socket.on('createWebRtcTransports', (_data, callback) =>
            respond('createWebRtcTransports', socket, callback, () =>
                handleCreateWebRtcTransports(socket)
            )
        );

        socket.on('transportConnect', (data, callback) =>
            respond('transportConnect', socket, callback, () =>
                handleTransportConnect(socket, data)
            )
        );

        socket.on('makeProducer', (data, callback) =>
            respond('makeProducer', socket, callback, () =>
                handleMakeProducer(socket, data)
            )
        );

        socket.on('getProducers', (_data, callback) =>
            respond('getProducers', socket, callback, () =>
                handleGetProducers(socket)
            )
        );

        socket.on('consume', (data, callback) =>
            respond('consume', socket, callback, () =>
                handleConsume(socket, data)
            )
        );

        socket.on('resumeConsumer', (data, callback) =>
            respond('resumeConsumer', socket, callback, () =>
                handleResumeConsumer(socket, data)
            )
        );

        // registered once per socket, so it can't run twice
        socket.on('disconnect', () => handleDisconnect(socket));
    });
};
