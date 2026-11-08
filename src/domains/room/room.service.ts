import { v6 as uuidv6 } from 'uuid';
import type { types as mediasoupTypes } from 'mediasoup';

// Room membership: which users are in which room, and each room's router.
// Per-user media (transports, producers, consumers) lives in room.media.ts.

type RoomType = {
    roomId: string;
    router: mediasoupTypes.Router;
    users: Map<string, string>; // user id (socket id) → nickname
};

export type JoinResult =
    | 'joined'
    | 'no-room'
    | 'already-in-room'
    | 'room-full'
    | 'nickname-taken';

// what other parts of the app (e.g. the lobby) may see about a room
export type RoomSummary = {
    roomId: string;
    userCount: number;
    maxUsers: number;
};

// what the room's socket handlers report after a room changes (the lobby shows it)
export type RoomChange =
    | { type: 'created' | 'updated'; room: RoomSummary }
    | { type: 'deleted'; roomId: string };

type RoomServiceArgs = {
    worker: mediasoupTypes.Worker;
    mediaCodecs: mediasoupTypes.RouterRtpCodecCapability[];
};

export interface IRoomService {
    generateRandomRoomId: () => string;
    createRoom: (
        roomId: string,
        userId: string,
        nickname: string
    ) => Promise<boolean>;
    joinRoom: (
        roomId: string,
        userId: string,
        nickname: string
    ) => Promise<JoinResult>;
    leaveRoom: (roomId: string, userId: string) => Promise<boolean>;
    deleteRoom: (roomId: string) => Promise<boolean>;
    getRoom: (roomId: string) => Promise<RoomType | null>;
    getRouter: (roomId: string) => Promise<mediasoupTypes.Router | null>;
    isInRoom: (roomId: string, userId: string) => Promise<boolean>;
    getNickname: (roomId: string, userId: string) => Promise<string | null>;
    listRooms: () => Promise<RoomSummary[]>;
    getRoomSummary: (roomId: string) => Promise<RoomSummary | null>;
}

const MAX_USERS_PER_ROOM = 8; // @todo potentially configurable as the game goes along

export const createRoomService = ({
    worker,
    mediaCodecs,
}: RoomServiceArgs): IRoomService => {
    /** Map that stores the rooms.
     * Key: roomId, Value: a promise of the room, stored before any await
     * so two users joining at once can't both create it
     */
    const rooms = new Map<string, Promise<RoomType>>();

    const _toSummary = (room: RoomType): RoomSummary => ({
        roomId: room.roomId,
        userCount: room.users.size,
        maxUsers: MAX_USERS_PER_ROOM,
    });

    const _createNewRoomData = async (roomId: string): Promise<RoomType> => {
        const router = await worker.createRouter({ mediaCodecs });
        return {
            roomId: roomId,
            router: router,
            users: new Map(),
        };
    };

    const generateRandomRoomId = (): string => {
        return uuidv6();
    };

    // nicknames are compared without surrounding spaces and ignoring case
    const _sameNickname = (a: string, b: string) =>
        a.trim().toLowerCase() === b.trim().toLowerCase();

    // returns true if room was created, false if not (meaning it already exists)
    const createRoom = async (
        roomId: string,
        userId: string,
        nickname: string
    ): Promise<boolean> => {
        if (rooms.has(roomId)) {
            return false;
        }

        // create new room with empty users set
        const roomPromise = _createNewRoomData(roomId);
        rooms.set(roomId, roomPromise);

        try {
            const room = await roomPromise;
            room.users.set(userId, nickname);
            return true;
        } catch (err) {
            rooms.delete(roomId);
            throw err;
        }
    };

    // adds the user to an existing room, or says why it can't.
    // The checks and the add run with no await in between, so two users
    // can't both take the last spot or the same nickname
    const joinRoom = async (
        roomId: string,
        userId: string,
        nickname: string
    ): Promise<JoinResult> => {
        const room = await rooms.get(roomId);

        if (!room) {
            return 'no-room';
        }
        if (room.users.has(userId)) {
            return 'already-in-room';
        }
        if (room.users.size + 1 > MAX_USERS_PER_ROOM) {
            return 'room-full';
        }
        for (const taken of room.users.values()) {
            if (_sameNickname(taken, nickname)) {
                return 'nickname-taken';
            }
        }

        room.users.set(userId, nickname);
        return 'joined';
    };

    // returns true if user was removed, false if they weren't in the room.
    // Close the user's media (room.media.ts closeUser) before calling this.
    const leaveRoom = async (
        roomId: string,
        userId: string
    ): Promise<boolean> => {
        const room = await rooms.get(roomId);
        if (!room) {
            return false;
        }
        return room.users.delete(userId);
    };

    // deletes the room only once everyone has left; closing the router
    // also closes anything still created on it
    const deleteRoom = async (roomId: string): Promise<boolean> => {
        const room = await rooms.get(roomId);

        if (!room || room.users.size >= 1) {
            return false;
        }
        room.router.close();

        rooms.delete(roomId);
        return true;
    };

    const getRoom = async (roomId: string): Promise<RoomType | null> => {
        return (await rooms.get(roomId)) ?? null;
    };

    const getRouter = async (
        roomId: string
    ): Promise<mediasoupTypes.Router | null> => {
        return (await rooms.get(roomId))?.router ?? null;
    };

    const isInRoom = async (
        roomId: string,
        userId: string
    ): Promise<boolean> => {
        return (await rooms.get(roomId))?.users.has(userId) ?? false;
    };

    // rooms that finished being created (skips ones still creating or that failed)
    const listRooms = async (): Promise<RoomSummary[]> => {
        const results = await Promise.allSettled(rooms.values());
        return results
            .filter((r) => r.status === 'fulfilled')
            .map((r) => _toSummary(r.value));
    };

    const getRoomSummary = async (
        roomId: string
    ): Promise<RoomSummary | null> => {
        const room = await rooms.get(roomId);
        return room ? _toSummary(room) : null;
    };

    const getNickname = async (
        roomId: string,
        userId: string
    ): Promise<string | null> => {
        return (await rooms.get(roomId))?.users.get(userId) ?? null;
    };

    return {
        generateRandomRoomId,
        createRoom,
        joinRoom,
        leaveRoom,
        deleteRoom,
        getRoom,
        getRouter,
        isInRoom,
        getNickname,
        listRooms,
        getRoomSummary,
    };
};
