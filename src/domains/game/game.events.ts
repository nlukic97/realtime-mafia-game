import type { DefaultEventsMap, Server, Socket } from 'socket.io';
import type { AckResponse } from '../../lib/socketAck.ts';
import type { SocketData } from '../room/room.events.ts';
import type { GameState } from './game.service.ts';

export type { GameState };
export type { Role } from './game.config.ts';

type Ack<T = void> = (response: AckResponse<T>) => void;

// Game events travel on the same sockets as the call (the default namespace);
// the room the socket joined (socket.data.roomId) is the game's room.
export interface GameClientToServerEvents {
    startGame: (data: Record<string, never>, callback: Ack) => void;
    getGameState: (
        data: Record<string, never>,
        callback: Ack<GameState>
    ) => void;
}

export interface GameServerToClientEvents {
    // sent to each player separately, so it only holds what they may know
    gameState: (state: GameState) => void;
}

export type GameServer = Server<
    GameClientToServerEvents,
    GameServerToClientEvents,
    DefaultEventsMap,
    SocketData
>;
export type GameSocket = Socket<
    GameClientToServerEvents,
    GameServerToClientEvents,
    DefaultEventsMap,
    SocketData
>;
