import type { DefaultEventsMap, Namespace } from 'socket.io';
import type { RoomSummary as RoomServiceSummary } from '../room/room.service.ts';

// what the lobby shows about a room: the room's summary, plus whether
// joining it needs a password (shown as a lock)
export type RoomSummary = RoomServiceSummary & { hasPassword: boolean };

// Events the lobby page sends to the server (none yet)
export type LobbyClientToServerEvents = Record<string, never>;

// Events the server sends to the lobby page.
// 'rooms' is the full list, sent on every (re)connect; the others are changes after it.
export interface LobbyServerToClientEvents {
    rooms: (rooms: RoomSummary[]) => void;
    roomCreated: (room: RoomSummary) => void;
    roomUpdated: (room: RoomSummary) => void;
    roomDeleted: (roomId: string) => void;
}

export type LobbyNamespace = Namespace<
    LobbyClientToServerEvents,
    LobbyServerToClientEvents,
    DefaultEventsMap
>;
