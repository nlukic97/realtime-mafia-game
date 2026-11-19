import type Logger from '../../lib/Log.ts';
import { createRespond } from '../../lib/socketAck.ts';
import type { IRoomService } from '../room/room.service.ts';
import type {
    MediaClientToServerEvents,
    MediaServer,
    MediaSocket,
} from './media.events.ts';
import type { IMediaService } from './media.service.ts';

type MediaSocketDeps = {
    log: Logger;
    roomService: IRoomService; // membership checks and nicknames
    mediaService: IMediaService;
};

export const registerMediaSocket = (
    io: MediaServer,
    { log, roomService, mediaService }: MediaSocketDeps
) => {
    const respond = createRespond(log);

    // the room this socket joined (joinRoom sets it); media events act on it
    const requireRoomId = (socket: MediaSocket): string => {
        const { roomId } = socket.data;
        if (!roomId) {
            throw Error('Not in a room');
        }
        return roomId;
    };

    const handleCreateWebRtcTransports = async (socket: MediaSocket) => {
        const roomId = requireRoomId(socket);
        if (!(await roomService.isInRoom(roomId, socket.id))) {
            throw Error('Not in this room');
        }

        const transports = await mediaService.createWebRtcTransports(
            roomId,
            socket.id
        );
        if (!transports) {
            throw Error('Unable to create transports');
        }

        // the user left while we were waiting: don't keep anything
        if (!(await roomService.isInRoom(roomId, socket.id))) {
            mediaService.closeUser(roomId, socket.id);
            throw Error('Left the room');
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
        socket: MediaSocket,
        data: Parameters<MediaClientToServerEvents['transportConnect']>[0]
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
        socket: MediaSocket,
        data: Parameters<MediaClientToServerEvents['makeProducer']>[0]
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

    // everyone else's producers, with each owner's nickname for the tile label
    const handleGetProducers = async (socket: MediaSocket) => {
        const roomId = requireRoomId(socket);
        return Promise.all(
            mediaService
                .getProducers(roomId, socket.id)
                .map(async (producer) => ({
                    ...producer,
                    nickname:
                        (await roomService.getNickname(
                            roomId,
                            producer.userId
                        )) ?? '',
                }))
        );
    };

    const handleConsume = async (
        socket: MediaSocket,
        data: Parameters<MediaClientToServerEvents['consume']>[0]
    ) => {
        const roomId = requireRoomId(socket);

        // owner of the producer, so the client knows whose video this is
        const producer = mediaService
            .getProducers(roomId, socket.id)
            .find((p) => p.producerId === data.producerId);
        if (!producer) {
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
            userId: producer.userId,
        };
    };

    const handleResumeConsumer = async (
        socket: MediaSocket,
        data: Parameters<MediaClientToServerEvents['resumeConsumer']>[0]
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

    io.on('connection', (socket: MediaSocket) => {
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
    });
};
