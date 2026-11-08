import { v6 as uuidv6 } from 'uuid';
import type { types as mediasoupTypes } from 'mediasoup';

// Room membership: which users are in which room, and each room's router.
// Per-user media (transports, producers, consumers) lives in room.media.ts.

type RoomType = {
    roomId: string;
    router: mediasoupTypes.Router;
    users: Set<string>; // user ids (socket ids)
};

type RoomServiceArgs = {
    worker: mediasoupTypes.Worker;
    mediaCodecs: mediasoupTypes.RouterRtpCodecCapability[];
};

export interface IRoomService {
    generateRandomRoomId: () => string;
    createRoom: (roomId: string, userId: string) => Promise<boolean>;
    joinRoom: (roomId: string, userId: string) => Promise<boolean>;
    leaveRoom: (roomId: string, userId: string) => Promise<boolean>;
    deleteRoom: (roomId: string) => Promise<boolean>;
    getRoom: (roomId: string) => Promise<RoomType | null>;
    getRouter: (roomId: string) => Promise<mediasoupTypes.Router | null>;
    isInRoom: (roomId: string, userId: string) => Promise<boolean>;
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

    const _createNewRoomData = async (roomId: string): Promise<RoomType> => {
        const router = await worker.createRouter({ mediaCodecs });
        return {
            roomId: roomId,
            router: router,
            users: new Set(),
        };
    };

    const generateRandomRoomId = (): string => {
        return uuidv6();
    };

    // returns true if room was created, false if not (meaning it already exists)
    const createRoom = async (
        roomId: string,
        userId: string
    ): Promise<boolean> => {
        if (rooms.has(roomId)) {
            return false;
        }

        // create new room with empty users set
        const roomPromise = _createNewRoomData(roomId);
        rooms.set(roomId, roomPromise);

        try {
            const room = await roomPromise;
            room.users.add(userId);
            return true;
        } catch (err) {
            rooms.delete(roomId);
            throw err;
        }
    };

    // returns true if user was added, false if not (no room, already in it, or full)
    const joinRoom = async (
        roomId: string,
        userId: string
    ): Promise<boolean> => {
        const room = await rooms.get(roomId);

        if (!room || room.users.has(userId)) {
            return false;
        }

        if (room.users.size + 1 > MAX_USERS_PER_ROOM) {
            return false;
        }

        room.users.add(userId);
        return true;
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

    return {
        generateRandomRoomId,
        createRoom,
        joinRoom,
        leaveRoom,
        deleteRoom,
        getRoom,
        getRouter,
        isInRoom,
    };
};
