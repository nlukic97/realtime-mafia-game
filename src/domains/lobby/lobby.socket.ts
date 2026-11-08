import type Logger from '../../lib/Log.ts';
import type { IRoomService, RoomChange } from '../room/room.service.ts';
import type { LobbyNamespace } from './lobby.events.ts';

type LobbySocketDeps = {
    log: Logger;
    roomService: IRoomService;
};

export const registerLobbySocket = (
    lobby: LobbyNamespace,
    { log, roomService }: LobbySocketDeps
) => {
    // every (re)connect gets the full list, so a client that missed changes
    // while disconnected is correct again. The list is built and sent with no
    // await in between, so it's never older than a change sent before it.
    lobby.on('connection', async (socket) => {
        log.info(`Socket ${socket.id} has connected to the lobby.`);

        try {
            socket.emit('rooms', await roomService.listRooms());
        } catch (err) {
            const error = err instanceof Error ? err.message : String(err);
            log.error(`[lobby] socket ${socket.id}: ${error}`);
        }
    });
};

// sends a room change to every lobby page; passed to the room's and game's socket handlers
export const createLobbyNotifier =
    (lobby: LobbyNamespace) => (change: RoomChange) => {
        // a room with a running game can't be joined, so the lobby doesn't list it.
        // Covers every update (e.g. someone leaving mid-game), so it never reappears
        if (change.type !== 'deleted' && change.room.locked) {
            lobby.emit('roomDeleted', change.room.roomId);
            return;
        }

        switch (change.type) {
            case 'created':
                lobby.emit('roomCreated', change.room);
                break;
            case 'updated':
                lobby.emit('roomUpdated', change.room);
                break;
            case 'deleted':
                lobby.emit('roomDeleted', change.roomId);
                break;
        }
    };
