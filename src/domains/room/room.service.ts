import { randomInt } from 'node:crypto';
import type { types as mediasoupTypes } from 'mediasoup';

// Room membership: which users are in which room, and each room's router.
// Per-user media (transports, producers, consumers) lives in room.media.ts.

// who a user is in a room. playerId comes from the browser and outlives the
// socket (e.g. a page reload), so the game can recognise players later
export type Member = {
    nickname: string;
    playerId: string;
};

type RoomType = {
    roomId: string;
    router: mediasoupTypes.Router;
    users: Map<string, Member>; // user id (socket id) → member, in join order
    locked: boolean; // true while a game runs: nobody new may join
};

export type JoinResult =
    | 'joined'
    | 'no-room'
    | 'already-in-room'
    | 'game-in-progress'
    | 'room-full'
    | 'nickname-taken';

// what other parts of the app (e.g. the lobby) may see about a room
export type RoomSummary = {
    roomId: string;
    userCount: number;
    maxUsers: number;
    locked: boolean; // a game is running: nobody can join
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
        member: Member
    ) => Promise<boolean>;
    joinRoom: (
        roomId: string,
        userId: string,
        member: Member
    ) => Promise<JoinResult>;
    leaveRoom: (roomId: string, userId: string) => Promise<boolean>;
    deleteRoom: (roomId: string) => Promise<boolean>;
    getRoom: (roomId: string) => Promise<RoomType | null>;
    getRouter: (roomId: string) => Promise<mediasoupTypes.Router | null>;
    isInRoom: (roomId: string, userId: string) => Promise<boolean>;
    getNickname: (roomId: string, userId: string) => Promise<string | null>;
    // members in join order (the first one is the host)
    getMembers: (roomId: string) => Promise<({ userId: string } & Member)[]>;
    // locks the room and returns its members at that moment, or null if no room
    lockRoom: (
        roomId: string
    ) => Promise<({ userId: string } & Member)[] | null>;
    // lets people join again (a game ended); returns false if there's no room
    unlockRoom: (roomId: string) => Promise<boolean>;
    listRooms: () => Promise<RoomSummary[]>;
    getRoomSummary: (roomId: string) => Promise<RoomSummary | null>;
}

export const ROOM_CODE_LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
export const ROOM_CODE_LENGTH = 6;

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
        locked: room.locked,
    });

    const _createNewRoomData = async (roomId: string): Promise<RoomType> => {
        const router = await worker.createRouter({ mediaCodecs });
        return {
            roomId: roomId,
            router: router,
            users: new Map(),
            locked: false,
        };
    };

    // a 6-letter code like "QXJPMF", unused by any current room. No I or O:
    // they're easy to mix up with 1 and 0 when reading a code out loud
    const generateRandomRoomId = (): string => {
        let code: string;
        do {
            code = Array.from(
                { length: ROOM_CODE_LENGTH },
                () => ROOM_CODE_LETTERS[randomInt(ROOM_CODE_LETTERS.length)]
            ).join('');
        } while (rooms.has(code));
        return code;
    };

    // nicknames are compared without surrounding spaces and ignoring case
    const _sameNickname = (a: string, b: string) =>
        a.trim().toLowerCase() === b.trim().toLowerCase();

    // returns true if room was created, false if not (meaning it already exists)
    const createRoom = async (
        roomId: string,
        userId: string,
        member: Member
    ): Promise<boolean> => {
        if (rooms.has(roomId)) {
            return false;
        }

        // create new room with empty users set
        const roomPromise = _createNewRoomData(roomId);
        rooms.set(roomId, roomPromise);

        try {
            const room = await roomPromise;
            room.users.set(userId, member);
            return true;
        } catch (err) {
            rooms.delete(roomId);
            throw err;
        }
    };

    // adds the user to an existing room, or says why it can't.
    // The checks and the add run with no await in between, so two users
    // can't both take the last spot or the same nickname, or slip into a starting game
    const joinRoom = async (
        roomId: string,
        userId: string,
        member: Member
    ): Promise<JoinResult> => {
        const room = await rooms.get(roomId);

        if (!room) {
            return 'no-room';
        }
        const others = [...room.users.values()];
        if (
            room.users.has(userId) ||
            others.some((m) => m.playerId === member.playerId)
        ) {
            return 'already-in-room';
        }
        if (room.locked) {
            return 'game-in-progress';
        }
        if (room.users.size + 1 > MAX_USERS_PER_ROOM) {
            return 'room-full';
        }
        if (others.some((m) => _sameNickname(m.nickname, member.nickname))) {
            return 'nickname-taken';
        }

        room.users.set(userId, member);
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
    // rooms people can join: created, and not locked by a running game
    const listRooms = async (): Promise<RoomSummary[]> => {
        const results = await Promise.allSettled(rooms.values());
        return results
            .filter((r) => r.status === 'fulfilled')
            .map((r) => _toSummary(r.value))
            .filter((room) => !room.locked);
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
        return (await rooms.get(roomId))?.users.get(userId)?.nickname ?? null;
    };

    const _members = (room: RoomType) =>
        [...room.users].map(([userId, member]) => ({ userId, ...member }));

    const getMembers = async (roomId: string) => {
        const room = await rooms.get(roomId);
        return room ? _members(room) : [];
    };

    // lock and read the members in one step (no await in between), so the
    // list can't change between "who is playing" and "nobody else may join"
    const lockRoom = async (roomId: string) => {
        const room = await rooms.get(roomId);
        if (!room) {
            return null;
        }
        room.locked = true;
        return _members(room);
    };

    const unlockRoom = async (roomId: string) => {
        const room = await rooms.get(roomId);
        if (!room) {
            return false;
        }
        room.locked = false;
        return true;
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
        getMembers,
        lockRoom,
        unlockRoom,
        listRooms,
        getRoomSummary,
    };
};
