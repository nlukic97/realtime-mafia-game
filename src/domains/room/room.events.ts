import type { DefaultEventsMap, Server, Socket } from 'socket.io';
import type { RtpCapabilities } from 'mediasoup/types';
import type { AckResponse } from '../../lib/socketAck.ts';

export type { AckResponse };

type Ack<T = void> = (response: AckResponse<T>) => void;

// Events browser sends to the server.
// Only joinRoom takes a roomId; after that the server uses the room stored on the socket.
// (The call's media events are in media/media.events.ts.)
export interface ClientToServerEvents {
    // replies with the room router's RTP capabilities, to set up the client's device
    joinRoom: (
        data: { roomId: string; nickname: string; playerId: string },
        callback: Ack<RtpCapabilities>
    ) => void;
}

// Events server sends to the browser
export interface ServerToClientEvents {
    removeUserVideo: (socketId: string) => void;
}

// per-socket data the server keeps (set on joinRoom)
export type SocketData = {
    roomId?: string;
    nickname?: string;
    playerId?: string;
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
