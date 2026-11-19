import type Logger from '../../lib/Log.ts';
import { parseCookies } from '../../lib/cookies.ts';
import { createRespond } from '../../lib/socketAck.ts';
import { accessCookieName, type IRoomAccess } from './room.access.ts';
import type { RoomServer, RoomSocket } from './room.events.ts';
import type { IMediaService } from '../media/media.service.ts';
import type { IRoomService, JoinResult, RoomChange } from './room.service.ts';

const MAX_NICKNAME_LENGTH = 20;
// the browser's random id (e.g. crypto.randomUUID()); letters, digits and dashes
const PLAYER_ID_PATTERN = /^[A-Za-z0-9-]{8,64}$/;

type RoomSocketDeps = {
    log: Logger;
    roomService: IRoomService;
    mediaService: IMediaService; // the room's router, and closing a user's media
    roomAccess: IRoomAccess; // room passwords and join tokens
    // tells the lobby a room was created, changed size or was deleted
    notifyLobby: (change: RoomChange) => void;
    // tells the game someone joined or left (host, player count, deaths)
    onMembersChanged: (
        roomId: string,
        change: { type: 'joined' | 'left'; userId: string }
    ) => void;
};

export const registerRoomSocket = (
    io: RoomServer,
    {
        log,
        roomService,
        mediaService,
        roomAccess,
        notifyLobby,
        onMembersChanged,
    }: RoomSocketDeps
) => {
    const respond = createRespond(log);

    // what the user sees when joining fails
    const joinErrors: Record<Exclude<JoinResult, 'joined'>, string> = {
        'no-room': 'Room not found',
        'already-in-room': 'Already in this room',
        'game-in-progress': 'A game is in progress in this room',
        'room-full': 'The room is full',
        'nickname-taken': 'That nickname is already taken in this room',
    };

    const handleJoinRoom = async (
        socket: RoomSocket,
        data:
            | { roomId?: unknown; nickname?: unknown; playerId?: unknown }
            | undefined
    ) => {
        const roomId = data?.roomId;
        if (typeof roomId !== 'string' || !roomId) {
            throw Error('Invalid room id');
        }

        const nickname =
            typeof data?.nickname === 'string' ? data.nickname.trim() : '';
        if (!nickname || nickname.length > MAX_NICKNAME_LENGTH) {
            throw Error(
                `Nickname must be 1-${MAX_NICKNAME_LENGTH} characters long`
            );
        }

        const playerId = data?.playerId;
        if (typeof playerId !== 'string' || !PLAYER_ID_PATTERN.test(playerId)) {
            throw Error('Invalid player id');
        }

        if (socket.data.roomId) {
            throw Error('Already in a room');
        }

        // a password room: the browser must have the join cookie (set when the
        // password was entered over HTTP). Checked once, here
        const cookies = parseCookies(socket.handshake.headers.cookie);
        if (!roomAccess.canJoin(roomId, cookies[accessCookieName(roomId)])) {
            throw Error('This room needs a password');
        }

        log.info(
            `Socket ${socket.id} (${nickname}) is entering room ${roomId}.`
        );

        // create room, or join existing room (which checks the nickname)
        const member = { nickname, playerId };
        const created = await roomService.createRoom(roomId, socket.id, member);
        if (created) {
            roomAccess.claim(roomId); // it's a real room now: keep its password
        } else {
            const result = await roomService.joinRoom(
                roomId,
                socket.id,
                member
            );
            if (result !== 'joined') {
                throw Error(joinErrors[result]);
            }
        }

        // the room's media router: the creator makes it, everyone else uses it
        // (if it's still being made, getRouter waits for it)
        const router = created
            ? await mediaService.createRouter(roomId).catch(async (err) => {
                  // no media for this room: undo the room, don't leave it half made
                  await roomService.leaveRoom(roomId, socket.id);
                  await roomService.deleteRoom(roomId);
                  throw err;
              })
            : await mediaService.getRouter(roomId);
        if (!router) {
            await roomService.leaveRoom(roomId, socket.id);
            throw Error('Room not found');
        }

        socket.data.roomId = roomId;
        socket.data.nickname = nickname;
        socket.data.playerId = playerId;
        await socket.join(roomId);

        const summary = await roomService.getRoomSummary(roomId);
        if (summary) {
            notifyLobby({
                type: created ? 'created' : 'updated',
                room: summary,
            });
        }
        onMembersChanged(roomId, { type: 'joined', userId: socket.id });

        return router.rtpCapabilities;
    };

    const handleDisconnect = async (socket: RoomSocket) => {
        const { roomId } = socket.data;
        if (!roomId) {
            return; // never joined a room, nothing to clean up
        }

        log.info(`Socket ${socket.id} has disconnected from room ${roomId}`);

        try {
            // media first (closes transports → producers/consumers), then membership
            mediaService.closeUser(roomId, socket.id);
            const left = await roomService.leaveRoom(roomId, socket.id);
            if (!left) {
                throw Error('User was not in the room');
            }

            // tell the others to remove this user's video and consumers
            socket.to(roomId).emit('removeUserVideo', socket.id);

            // deleted only if this was the last user
            if (await roomService.deleteRoom(roomId)) {
                log.info(`Room ${roomId} has been deleted`);
                mediaService.closeRouter(roomId);
                roomAccess.forget(roomId);
                notifyLobby({ type: 'deleted', roomId });
            } else {
                const summary = await roomService.getRoomSummary(roomId);
                if (summary) {
                    notifyLobby({ type: 'updated', room: summary });
                }
            }
            onMembersChanged(roomId, { type: 'left', userId: socket.id });
        } catch (err) {
            const error = err instanceof Error ? err.message : String(err);
            log.error(`[disconnect] socket ${socket.id}: ${error}`);
        }
    };

    io.on('connection', (socket: RoomSocket) => {
        log.info(`Socket ${socket.id} has connected.`);

        socket.on('joinRoom', (data, callback) =>
            respond('joinRoom', socket, callback, () =>
                handleJoinRoom(socket, data)
            )
        );

        // registered once per socket, so it can't run twice
        socket.on('disconnect', () => handleDisconnect(socket));
    });
};
