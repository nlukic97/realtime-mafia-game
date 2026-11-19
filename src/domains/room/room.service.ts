import { randomInt } from 'node:crypto';

// Room membership: which users are in which room.
// Each room's media (router, transports...) lives in media/media.service.ts.

// who a user is in a room. playerId comes from the browser and outlives the
// socket (e.g. a page reload), so the game can recognise players later
export type Member = {
    nickname: string;
    playerId: string;
};

type RoomType = {
    roomId: string;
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

// The methods are async so a shared store (e.g. Redis) could replace the Map
// later; today none of them awaits, so each runs start to finish without
// another join or leave slipping in between
export const createRoomService = (): IRoomService => {
    // roomId → room
    const rooms = new Map<string, RoomType>();

    const _toSummary = (room: RoomType): RoomSummary => ({
        roomId: room.roomId,
        userCount: room.users.size,
        maxUsers: MAX_USERS_PER_ROOM,
        locked: room.locked,
    });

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

        rooms.set(roomId, {
            roomId,
            users: new Map([[userId, member]]),
            locked: false,
        });
        return true;
    };

    // adds the user to an existing room, or says why it can't.
    // The checks and the add run with no await in between, so two users
    // can't both take the last spot or the same nickname, or slip into a starting game
    const joinRoom = async (
        roomId: string,
        userId: string,
        member: Member
    ): Promise<JoinResult> => {
        const room = rooms.get(roomId);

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
    // Close the user's media (mediaService.closeUser) before calling this.
    const leaveRoom = async (
        roomId: string,
        userId: string
    ): Promise<boolean> => {
        const room = rooms.get(roomId);
        if (!room) {
            return false;
        }
        return room.users.delete(userId);
    };

    // deletes the room only once everyone has left
    // (then close its router: mediaService.closeRouter)
    const deleteRoom = async (roomId: string): Promise<boolean> => {
        const room = rooms.get(roomId);

        if (!room || room.users.size >= 1) {
            return false;
        }

        rooms.delete(roomId);
        return true;
    };

    const getRoom = async (roomId: string): Promise<RoomType | null> => {
        return rooms.get(roomId) ?? null;
    };

    const isInRoom = async (
        roomId: string,
        userId: string
    ): Promise<boolean> => {
        return rooms.get(roomId)?.users.has(userId) ?? false;
    };

    // rooms people can join: not locked by a running game
    const listRooms = async (): Promise<RoomSummary[]> => {
        return [...rooms.values()]
            .filter((room) => !room.locked)
            .map(_toSummary);
    };

    const getRoomSummary = async (
        roomId: string
    ): Promise<RoomSummary | null> => {
        const room = rooms.get(roomId);
        return room ? _toSummary(room) : null;
    };

    const getNickname = async (
        roomId: string,
        userId: string
    ): Promise<string | null> => {
        return rooms.get(roomId)?.users.get(userId)?.nickname ?? null;
    };

    const _members = (room: RoomType) =>
        [...room.users].map(([userId, member]) => ({ userId, ...member }));

    const getMembers = async (roomId: string) => {
        const room = rooms.get(roomId);
        return room ? _members(room) : [];
    };

    // lock and read the members in one step (no await in between), so the
    // list can't change between "who is playing" and "nobody else may join"
    const lockRoom = async (roomId: string) => {
        const room = rooms.get(roomId);
        if (!room) {
            return null;
        }
        room.locked = true;
        return _members(room);
    };

    const unlockRoom = async (roomId: string) => {
        const room = rooms.get(roomId);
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
        isInRoom,
        getNickname,
        getMembers,
        lockRoom,
        unlockRoom,
        listRooms,
        getRoomSummary,
    };
};
