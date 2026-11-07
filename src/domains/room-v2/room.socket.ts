import type { Namespace, Socket } from 'socket.io';
import type Logger from '../../lib/Log.ts';
import type {
    ClientToServerEvents,
    RoomSocket,
    ServerToClientEvents,
} from './room.events.ts';
import type { IRoomService } from './room.service.ts';
import type {
    AppData,
    DtlsParameters,
    MediaKind,
    RtpParameters,
} from 'mediasoup/types';

type RoomSocketDeps = {
    log: Logger;
    roomService: IRoomService;
};

export const registerRoomSocket = (
    io: Namespace<ClientToServerEvents, ServerToClientEvents>,
    { log, roomService }: RoomSocketDeps
) => {
    const handleJoinRoom = async (
        roomId: string,
        socket: Socket<ClientToServerEvents, ServerToClientEvents>,
        callback: Parameters<ClientToServerEvents['joinRoom']>[1]
    ) => {
        log.info(`Socket ${socket.id} has entering room ${roomId}.`);

        try {
            // create room, or join existing room
            const created = await roomService.createRoom(roomId, socket.id);
            if (!created) {
                const joined = await roomService.joinRoom(roomId, socket.id);

                if (!joined) {
                    throw Error('User was not able to join the room');
                }
            }

            await socket.join(roomId);

            socket.on('disconnect', () => handleDisconnect(roomId, socket));

            // @audit-info line
            const room = await roomService.getRoom(roomId);
            if (!room) {
                throw Error('Room not found');
            }

            callback(room.router.rtpCapabilities);

            // log.info(`Room ${roomId} size: ${room.users.size}`);
        } catch (err) {
            console.error(err);
            // @audit-issue what happens if there is an error, do we sent back the user info about it?
            /* socket.emit('errorJoiningRoom', {
                error: 'Unable to create or join room',
            }); */
        }
    };

    const handleCreateWebRtcTransports = async (
        roomId: string,
        socket: Socket<ClientToServerEvents, ServerToClientEvents>,
        callback: Parameters<ClientToServerEvents['createWebRtcTransports']>[1]
    ) => {
        log.info(
            `Socket ${socket.id} requesting WebRtcTransport creation for room ${roomId}.`
        );

        try {
            const transports = await roomService.createWebRtcTransports(
                roomId,
                socket.id
            );
            if (!transports) {
                throw Error('transport not found');
            }

            const sendTransport = transports.sendTransport;
            const receiveTransport = transports.receiveTransport;
            if (!sendTransport || !receiveTransport) {
                throw new Error(
                    'Either send or receive transports are not found to sent to client'
                );
            }

            const sendTranportData = {
                id: sendTransport.id,
                iceParameters: sendTransport.iceParameters,
                iceCandidates: sendTransport.iceCandidates,
                dtlsParameters: sendTransport.dtlsParameters,
            };

            const receiveTranportData = {
                id: receiveTransport.id,
                iceParameters: receiveTransport.iceParameters,
                iceCandidates: receiveTransport.iceCandidates,
                dtlsParameters: receiveTransport.dtlsParameters,
            };

            callback({
                sendTransportData: sendTranportData,
                receiveTransportData: receiveTranportData,
            });

            log.info(`Room ${roomId} has webRtcTransports created`);
        } catch (err) {
            console.error(err);
            // @audit-issue what happens if there is an error
            /* socket.emit('errorJoiningRoom', {
                error: 'Unable to create webRtcTransport',
            }); */
        }
    };

    const handleTransportConnect = async (
        socket: RoomSocket,
        data: {
            roomId: string;
            transportId: string;
            dtlsParameters: DtlsParameters;
        },
        callback: CallableFunction
    ): Promise<boolean> => {
        // @audit-issue move this to service method and fix this method up a bit
        const room = await roomService.getRoom(data.roomId);
        if (!room) {
            return false;
        }

        const user = room.users.get(socket.id);
        if (!user) {
            return false;
        }

        // connect whichever of the user's transports the client asked for (send or receive)
        const { sendTransport, receiveTransport } = user.transports;
        const transport = [sendTransport, receiveTransport].find(
            (t) => t?.id === data.transportId
        );
        if (!transport) {
            log.error(
                `Transport ${data.transportId} not found for socket ${socket.id}`
            );
            return false;
        }

        await transport.connect({
            dtlsParameters: { ...data.dtlsParameters },
        });

        callback();

        return true;
    };

    const handleMakeProducer = async (
        socket: RoomSocket,
        data: {
            roomId: string;
            parameters: {
                kind: MediaKind;
                rtpParameters: RtpParameters;
                appData: AppData;
            };
        },
        callback: CallableFunction
    ): Promise<boolean> => {
        // @audit-issue move this to service method and fix this method up a bit
        const room = await roomService.getRoom(data.roomId);
        if (!room) {
            return false;
        }

        const user = room.users.get(socket.id);

        // @todo handle this differentyl
        if (!user) {
            return false;
        }

        // creating users producer
        // @todo use method for this
        const producer = await user?.transports.sendTransport?.produce({
            kind: data.parameters.kind,
            rtpParameters: data.parameters.rtpParameters,
        });

        // @todo handle error in cabblack properly
        if (!producer) {
            return false;
        }

        // storing producers in the user object
        if (producer?.kind === 'video') {
            user.producers.video = producer;
        } else if (producer?.kind === 'audio') {
            user.producers.audio = producer;
        }

        callback({ id: producer.id });

        // let everyone else in the room know they can consume this producer
        socket.to(data.roomId).emit('newProducer', {
            producerId: producer.id,
            userId: socket.id,
            kind: producer.kind,
        });

        return true;
    };

    const handleGetProducers = async (
        roomId: string,
        socket: RoomSocket,
        callback: Parameters<ClientToServerEvents['getProducers']>[1]
    ) => {
        try {
            callback(await roomService.getProducers(roomId, socket.id));
        } catch (err) {
            console.error(err);
        }
    };

    const handleConsume = async (
        socket: RoomSocket,
        data: Parameters<ClientToServerEvents['consume']>[0],
        callback: Parameters<ClientToServerEvents['consume']>[1]
    ) => {
        try {
            // owner of the producer, so the client knows whose video this is
            const producers = await roomService.getProducers(
                data.roomId,
                socket.id
            );
            const producerInfo = producers.find(
                (p) => p.producerId === data.producerId
            );
            if (!producerInfo) {
                throw Error(`Producer ${data.producerId} not found`);
            }

            const consumer = await roomService.createConsumer(
                data.roomId,
                socket.id,
                data.producerId,
                data.rtpCapabilities
            );
            if (!consumer) {
                throw Error(`Unable to consume producer ${data.producerId}`);
            }

            callback({
                id: consumer.id,
                producerId: consumer.producerId,
                kind: consumer.kind,
                rtpParameters: consumer.rtpParameters,
                userId: producerInfo.userId,
            });
        } catch (err) {
            console.error(err);
        }
    };

    const handleResumeConsumer = async (
        socket: RoomSocket,
        data: Parameters<ClientToServerEvents['resumeConsumer']>[0],
        callback: Parameters<ClientToServerEvents['resumeConsumer']>[1]
    ) => {
        try {
            const resumed = await roomService.resumeConsumer(
                data.roomId,
                socket.id,
                data.consumerId
            );
            if (!resumed) {
                throw Error(`Consumer ${data.consumerId} not found`);
            }
            callback();
        } catch (err) {
            console.error(err);
        }
    };

    const handleDisconnect = async (roomId: string, socket: RoomSocket) => {
        log.info(`Socket ${socket.id} has disconnected from room ${roomId}`);

        try {
            const left = await roomService.leaveRoom(roomId, socket.id);
            if (!left) {
                throw Error('Unable to leave room');
            }

            // try to delete - won't happen if 1 user is left
            const deleted = await roomService.deleteRoom(roomId);

            // @todo debug lines
            if (deleted) {
                log.info(`Room ${roomId} has been deleted`);
            } else {
                log.info(`Room ${roomId} has NOT been deleted`);
            }

            socket.to(roomId).emit('removeUserVideo', socket.id); // @todo should this be here? Also might need to handle cleanup on server and with usesr
        } catch (err) {
            console.error(err);
            // @todo what happens if there is an error
        }
    };

    io.on('connection', (socket: RoomSocket) => {
        log.info(
            `Socket ${socket.id} has connected, but has not requested to join any rooms.`
        );

        socket.on('joinRoom', (roomId, callback) =>
            handleJoinRoom(roomId, socket, callback)
        );

        socket.on('createWebRtcTransports', (roomId, callback) =>
            handleCreateWebRtcTransports(roomId, socket, callback)
        );

        socket.on('transportConnect', (data, callback) => {
            handleTransportConnect(socket, data, callback);
        });

        socket.on('makeProducer', (data, callback) => {
            handleMakeProducer(socket, data, callback);
        });

        socket.on('getProducers', (roomId, callback) =>
            handleGetProducers(roomId, socket, callback)
        );

        socket.on('consume', (data, callback) =>
            handleConsume(socket, data, callback)
        );

        socket.on('resumeConsumer', (data, callback) =>
            handleResumeConsumer(socket, data, callback)
        );
    });
};
