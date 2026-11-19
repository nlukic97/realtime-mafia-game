import type { DefaultEventsMap, Server, Socket } from 'socket.io';
import type { TransportOptions } from 'mediasoup-client/types';
import type {
    AppData,
    DtlsParameters,
    MediaKind,
    RtpCapabilities,
    RtpParameters,
} from 'mediasoup/types';
import type { AckResponse } from '../../lib/socketAck.ts';
import type { SocketData } from '../room/room.events.ts';
import type { RoomProducer } from './media.service.ts';

type Ack<T = void> = (response: AckResponse<T>) => void;

// a producer the client can consume, with its owner's nickname for the tile label
export type ProducerInfo = RoomProducer & { nickname: string };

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

// Media events the browser sends, after joinRoom (the room is the socket's)
export interface MediaClientToServerEvents {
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

// Media events the server sends to the browser
export interface MediaServerToClientEvents {
    newProducer: (producer: ProducerInfo) => void;
}

// Shortcuts so other files don't repeat the generics
export type MediaServer = Server<
    MediaClientToServerEvents,
    MediaServerToClientEvents,
    DefaultEventsMap,
    SocketData
>;
export type MediaSocket = Socket<
    MediaClientToServerEvents,
    MediaServerToClientEvents,
    DefaultEventsMap,
    SocketData
>;
