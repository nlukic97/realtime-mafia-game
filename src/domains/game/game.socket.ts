import type Logger from '../../lib/Log.ts';
import { createRespond } from '../../lib/socketAck.ts';
import type { IRoomMediaService } from '../room/room.media.ts';
import type { IRoomService, RoomChange } from '../room/room.service.ts';
import type { GameServer, GameSocket } from './game.events.ts';
import {
    createGameService,
    type ActionResult,
    type StartResult,
} from './game.service.ts';

type GameSocketDeps = {
    log: Logger;
    roomService: IRoomService;
    // who sees and hears whom follows the game (night, dead players)
    mediaService: IRoomMediaService;
    // the lobby hides a room while its game runs, and lists it again after
    notifyLobby: (change: RoomChange) => void;
};

// what the player sees when an action is refused
const startErrors: Record<Exclude<StartResult, 'started'>, string> = {
    'not-host': 'Only the host can start the game',
    'already-started': 'The game has already started',
    'not-enough-players': 'Not enough players to start',
};
const actionErrors: Record<Exclude<ActionResult, 'ok'>, string> = {
    'no-game': 'No game is running',
    'wrong-phase': "You can't do that right now",
    'not-allowed': "You can't do that",
    'invalid-target': "You can't choose that player",
    'already-done': 'You already did that',
};

const isString = (value: unknown): value is string =>
    typeof value === 'string' && value.length > 0 && value.length <= 64;

export const registerGameSocket = (
    io: GameServer,
    { log, roomService, mediaService, notifyLobby }: GameSocketDeps
) => {
    const respond = createRespond(log);

    // every member gets their own view of the game (only what they may know)
    const sendGameState = async (roomId: string) => {
        const members = await roomService.getMembers(roomId);
        await Promise.all(
            members.map(async ({ userId }) => {
                const state = await gameService.getStateFor(roomId, userId);
                io.to(userId).emit('gameState', state); // a socket's own id is also a room
            })
        );
    };

    const gameService = createGameService({
        roomService,
        // after every phase change or action (including timer-driven ones):
        // first who receives whose media, then everyone's new state
        onChange: (roomId) => {
            mediaService
                .applyPolicy(roomId)
                .then(() => sendGameState(roomId))
                .catch((err) =>
                    log.error(`[game] updating room ${roomId}: ${err}`)
                );
        },
        // the room is unlocked again: the lobby may list it
        onEnded: async (roomId) => {
            log.info(`Game ended in room ${roomId}`);
            const summary = await roomService.getRoomSummary(roomId);
            if (summary) {
                notifyLobby({ type: 'created', room: summary });
            }
        },
    });

    // the media service pauses/resumes consumers by the game's rules
    mediaService.setReceivePolicy(gameService.canReceive);

    const requireRoomId = (socket: GameSocket): string => {
        const { roomId } = socket.data;
        if (!roomId) {
            throw Error('Not in a room');
        }
        return roomId;
    };

    // runs a game action and turns a refusal into an error for the ack
    const act = (result: ActionResult) => {
        if (result !== 'ok') {
            throw Error(actionErrors[result]);
        }
    };

    const requireTarget = (data: { targetUserId?: unknown } | undefined) => {
        if (!isString(data?.targetUserId)) {
            throw Error('Invalid target');
        }
        return data.targetUserId;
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
            })
        );

        socket.on('getGameState', (_data, callback) =>
            respond('getGameState', socket, callback, () =>
                gameService.getStateFor(requireRoomId(socket), socket.id)
            )
        );

        socket.on('proposeKill', (data, callback) =>
            respond('proposeKill', socket, callback, async () =>
                act(
                    gameService.proposeKill(
                        requireRoomId(socket),
                        socket.id,
                        requireTarget(data)
                    )
                )
            )
        );

        socket.on('respondKill', (data, callback) =>
            respond('respondKill', socket, callback, async () => {
                if (typeof data?.accept !== 'boolean') {
                    throw Error('Invalid answer');
                }
                act(
                    gameService.respondKill(
                        requireRoomId(socket),
                        socket.id,
                        data.accept
                    )
                );
            })
        );

        socket.on('heal', (data, callback) =>
            respond('heal', socket, callback, async () =>
                act(
                    gameService.heal(
                        requireRoomId(socket),
                        socket.id,
                        requireTarget(data)
                    )
                )
            )
        );

        socket.on('check', (data, callback) =>
            respond('check', socket, callback, async () =>
                act(
                    gameService.check(
                        requireRoomId(socket),
                        socket.id,
                        requireTarget(data)
                    )
                )
            )
        );

        socket.on('vote', (data, callback) =>
            respond('vote', socket, callback, async () => {
                const target = data?.targetUserId;
                if (target !== null && !isString(target)) {
                    throw Error('Invalid target');
                }
                act(gameService.vote(requireRoomId(socket), socket.id, target));
            })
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
            await mediaService.applyPolicy(roomId); // a death changes who sees whom
            await sendGameState(roomId); // new host, count, or someone died
        } catch (err) {
            const error = err instanceof Error ? err.message : String(err);
            log.error(`[game] room ${roomId}: ${error}`);
        }
    };

    return { onMembersChanged };
};
