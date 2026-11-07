import type { Server, Socket } from 'socket.io';
import type { types as mediasoupTypes } from 'mediasoup';
import type { TransportOptions } from 'mediasoup-client/types';
import type {
    AppData,
    DtlsParameters,
    MediaKind,
    RtpParameters,
} from 'mediasoup/types';
import type { CallbackFunction } from 'node:ffi';
import type { ProducerInfo } from './room.service.ts';

export type { ProducerInfo };

// what the server sends back so the client can create its side of a consumer
export type ConsumerData = {
    id: string;
    producerId: string;
    kind: MediaKind;
    rtpParameters: RtpParameters;
    userId: string; // the user who owns the consumed producer
};

// Events browser sends to the server
export interface ClientToServerEvents {
    joinRoom: (
        roomId: string,
        callback: (rtpCapabilities: mediasoupTypes.RtpCapabilities) => void
    ) => void;
    createWebRtcTransports: (
        roomId: string,
        callback: (transports: {
            sendTransportData: TransportOptions;
            receiveTransportData: TransportOptions;
        }) => void
    ) => void;
    transportConnect: (
        {
            roomId,
            transportId,
            dtlsParameters,
        }: {
            roomId: string;
            transportId: string;
            dtlsParameters: DtlsParameters;
        },
        callback: CallbackFunction
    ) => void;
    makeProducer: (
        {
            roomId,
            parameters,
        }: {
            roomId: string;
            parameters: {
                kind: MediaKind;
                rtpParameters: RtpParameters;
                appData: AppData;
            };
        },
        callback: CallbackFunction
    ) => void;
    getProducers: (
        roomId: string,
        callback: (producers: ProducerInfo[]) => void
    ) => void;
    consume: (
        data: {
            roomId: string;
            producerId: string;
            rtpCapabilities: mediasoupTypes.RtpCapabilities;
        },
        callback: (consumer: ConsumerData) => void
    ) => void;
    resumeConsumer: (
        data: { roomId: string; consumerId: string },
        callback: () => void
    ) => void;
}

// Events server sends to the browser
export interface ServerToClientEvents {
    newProducer: (producer: ProducerInfo) => void;
    removeUserVideo: (socketId: string) => void;
}

// Shortcuts so other files don't repeat the generics
export type RoomServer = Server<ClientToServerEvents, ServerToClientEvents>;
export type RoomSocket = Socket<ClientToServerEvents, ServerToClientEvents>;
