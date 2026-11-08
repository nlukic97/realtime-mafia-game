import type { DefaultEventsMap, Server, Socket } from 'socket.io';
import type { AckResponse } from '../../lib/socketAck.ts';
import type { SocketData } from '../room/room.events.ts';
import type { GameState } from './game.service.ts';

export type { GameState };
export type { NightTurn, Phase, Role, Winner } from './game.config.ts';

type Ack<T = void> = (response: AckResponse<T>) => void;

// Game events travel on the same sockets as the call (the default namespace);
// the room the socket joined (socket.data.roomId) is the game's room.
// Targets are user ids (socket ids), as shown in GameState.players.
export interface GameClientToServerEvents {
    startGame: (data: Record<string, never>, callback: Ack) => void;
    getGameState: (
        data: Record<string, never>,
        callback: Ack<GameState>
    ) => void;
    // night, mafia: propose a target; the other mafia accepts or rejects
    proposeKill: (data: { targetUserId: string }, callback: Ack) => void;
    respondKill: (data: { accept: boolean }, callback: Ack) => void;
    // night, doctor / detective
    heal: (data: { targetUserId: string }, callback: Ack) => void;
    check: (data: { targetUserId: string }, callback: Ack) => void;
    // day: vote someone out, or null to skip
    vote: (data: { targetUserId: string | null }, callback: Ack) => void;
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
