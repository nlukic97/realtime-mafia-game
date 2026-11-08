import type { DefaultEventsMap, Server, Socket } from 'socket.io';
import type { TransportOptions } from 'mediasoup-client/types';
import type {
    AppData,
    DtlsParameters,
    MediaKind,
    RtpCapabilities,
    RtpParameters,
} from 'mediasoup/types';
import type { ProducerInfo } from './room.media.ts';

export type { ProducerInfo };

// every ack reply: either the data, or an error message the client can show/log
export type AckResponse<T = void> =
    | { ok: true; data: T }
    | { ok: false; error: string };

type Ack<T = void> = (response: AckResponse<T>) => void;

export type TransportsData = {
    sendTransportData: TransportOptions;
    receiveTransportData: TransportOptions;
};

// what the server sends back so the client can create its side of a consumer
export type ConsumerData = {
    id: string;
    producerId: string;
    kind: MediaKind;
    rtpParameters: RtpParameters;
    userId: string; // the user who owns the consumed producer
};

// Events browser sends to the server.
// Only joinRoom takes a roomId; after that the server uses the room stored on the socket.
export interface ClientToServerEvents {
    joinRoom: (
        data: { roomId: string; nickname: string },
        callback: Ack<RtpCapabilities>
    ) => void;
    createWebRtcTransports: (
        data: Record<string, never>,
        callback: Ack<TransportsData>
    ) => void;
    transportConnect: (
        data: { transportId: string; dtlsParameters: DtlsParameters },
        callback: Ack
    ) => void;
    makeProducer: (
        data: {
            kind: MediaKind;
            rtpParameters: RtpParameters;
            appData: AppData;
        },
        callback: Ack<{ id: string }>
    ) => void;
    getProducers: (
        data: Record<string, never>,
        callback: Ack<ProducerInfo[]>
    ) => void;
    consume: (
        data: { producerId: string; rtpCapabilities: RtpCapabilities },
        callback: Ack<ConsumerData>
    ) => void;
    resumeConsumer: (data: { consumerId: string }, callback: Ack) => void;
}

// Events server sends to the browser
export interface ServerToClientEvents {
    newProducer: (producer: ProducerInfo) => void;
    removeUserVideo: (socketId: string) => void;
}

// per-socket data the server keeps (set on joinRoom)
export type SocketData = {
    roomId?: string;
    nickname?: string;
};

// Shortcuts so other files don't repeat the generics
export type RoomServer = Server<
    ClientToServerEvents,
    ServerToClientEvents,
    DefaultEventsMap,
    SocketData
>;
export type RoomSocket = Socket<
    ClientToServerEvents,
    ServerToClientEvents,
    DefaultEventsMap,
    SocketData
>;
