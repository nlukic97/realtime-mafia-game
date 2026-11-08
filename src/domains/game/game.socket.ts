import type Logger from '../../lib/Log.ts';
import { createRespond } from '../../lib/socketAck.ts';
import type { IRoomService, RoomChange } from '../room/room.service.ts';
import type { GameServer, GameSocket } from './game.events.ts';
import type { IGameService, StartResult } from './game.service.ts';

type GameSocketDeps = {
    log: Logger;
    gameService: IGameService;
    roomService: IRoomService;
    // the lobby stops listing a room once its game starts
    notifyLobby: (change: RoomChange) => void;
};

// what the host sees when starting fails
const startErrors: Record<Exclude<StartResult, 'started'>, string> = {
    'not-host': 'Only the host can start the game',
    'already-started': 'The game has already started',
    'not-enough-players': 'Not enough players to start',
};

export const registerGameSocket = (
    io: GameServer,
    { log, gameService, roomService, notifyLobby }: GameSocketDeps
) => {
    const respond = createRespond(log);

    const requireRoomId = (socket: GameSocket): string => {
        const { roomId } = socket.data;
        if (!roomId) {
            throw Error('Not in a room');
        }
        return roomId;
    };

    // every member gets their own view of the game (their role only)
    const sendGameState = async (roomId: string) => {
        const members = await roomService.getMembers(roomId);
        await Promise.all(
            members.map(async ({ userId }) => {
                const state = await gameService.getStateFor(roomId, userId);
                io.to(userId).emit('gameState', state); // a socket's own id is also a room
            })
        );
    };

    io.on('connection', (socket: GameSocket) => {
        socket.on('startGame', (_data, callback) =>
            respond('startGame', socket, callback, async () => {
                const roomId = requireRoomId(socket);
                const result = await gameService.startGame(roomId, socket.id);
                if (result !== 'started') {
                    throw Error(startErrors[result]);
                }
                log.info(`Game started in room ${roomId}`);
                notifyLobby({ type: 'deleted', roomId });
                await sendGameState(roomId);
            })
        );

        socket.on('getGameState', (_data, callback) =>
            respond('getGameState', socket, callback, () =>
                gameService.getStateFor(requireRoomId(socket), socket.id)
            )
        );
    });

    // called by the room's socket handlers after someone joined or left
    const onMembersChanged = async (
        roomId: string,
        change: { type: 'joined' | 'left'; userId: string }
    ) => {
        try {
            if (change.type === 'left') {
                await gameService.playerLeft(roomId, change.userId);
            }
            await sendGameState(roomId); // new host, count, or someone died
        } catch (err) {
            const error = err instanceof Error ? err.message : String(err);
            log.error(`[game] room ${roomId}: ${error}`);
        }
    };

    return { onMembersChanged };
};
