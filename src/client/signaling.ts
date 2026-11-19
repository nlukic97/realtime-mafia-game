import type { Socket } from 'socket.io-client';
import type {
    AckResponse,
    ClientToServerEvents as RoomClientEvents,
    ServerToClientEvents as RoomServerEvents,
} from '../domains/room/room.events.ts';
import type {
    MediaClientToServerEvents,
    MediaServerToClientEvents,
} from '../domains/media/media.events.ts';
import type {
    GameClientToServerEvents,
    GameServerToClientEvents,
} from '../domains/game/game.events.ts';

// the call page's one socket carries the room's, the media's and the game's events
type ClientToServerEvents = RoomClientEvents &
    MediaClientToServerEvents &
    GameClientToServerEvents;
type ServerToClientEvents = RoomServerEvents &
    MediaServerToClientEvents &
    GameServerToClientEvents;

export type RoomClientSocket = Socket<
    ServerToClientEvents,
    ClientToServerEvents
>;

const ACK_TIMEOUT_MS = 10_000;

type EventName = keyof ClientToServerEvents;
type Payload<E extends EventName> = Parameters<ClientToServerEvents[E]>[0];
// the T inside the event's AckResponse<T>
type Reply<E extends EventName> = Parameters<
    ClientToServerEvents[E]
>[1] extends (response: AckResponse<infer T>) => void
    ? T
    : never;

/**
 * Sends an event and waits for the server's ack.
 * Resolves with the reply data, or throws if the server answered with an error
 * or didn't answer within ACK_TIMEOUT_MS. The one place acks are unwrapped.
 */
export const request = async <E extends EventName>(
    socket: RoomClientSocket,
    event: E,
    data: Payload<E>
): Promise<Reply<E>> => {
    let response: AckResponse<Reply<E>>;
    try {
        // typed per event by socket.io; the generic E is too loose for it to follow
        response = await (
            socket.timeout(ACK_TIMEOUT_MS) as unknown as {
                emitWithAck: (
                    event: E,
                    data: Payload<E>
                ) => Promise<AckResponse<Reply<E>>>;
            }
        ).emitWithAck(event, data);
    } catch {
        throw Error(`${event}: no reply from server`);
    }

    if (!response.ok) {
        throw Error(`${event}: ${response.error}`);
    }
    return response.data;
};
