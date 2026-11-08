/**
 * Entry point for the lobby page at / (bundled by esbuild into src/views/lobby-script.js).
 * Keeps a local copy of the room list: replaced on every (re)connect by the
 * full 'rooms' list, then kept up to date by the change events.
 */

import { io, type Socket } from 'socket.io-client';
import type {
    LobbyClientToServerEvents,
    LobbyServerToClientEvents,
    RoomSummary,
} from '../domains/lobby/lobby.events.ts';

const getElement = (selector: string): HTMLElement => {
    const element = document.querySelector<HTMLElement>(selector);
    if (!element) {
        throw Error(`Element ${selector} not found`);
    }
    return element;
};

const roomList = getElement('#room-list');
const noRooms = getElement('#no-rooms');

// roomId → summary
const rooms = new Map<string, RoomSummary>();

// v6 uuids start with the timestamp, so their first characters barely differ;
// the end is what tells rooms apart
const shortName = (roomId: string) => roomId.slice(-8);

const renderRoom = (room: RoomSummary): HTMLLIElement => {
    const item = document.createElement('li');
    item.className = 'lobby-room';

    const name = document.createElement('span');
    name.className = 'lobby-room-name';
    name.textContent = shortName(room.roomId);
    name.title = room.roomId;

    const count = document.createElement('span');
    count.className = 'lobby-room-count';
    count.textContent = `${room.userCount}/${room.maxUsers}`;

    item.append(name, count);

    if (room.userCount >= room.maxUsers) {
        const full = document.createElement('span');
        full.className = 'lobby-room-full';
        full.textContent = 'Full';
        item.append(full);
    } else {
        const join = document.createElement('a');
        join.className = 'lobby-room-join';
        join.href = `/room/${encodeURIComponent(room.roomId)}`;
        join.textContent = 'Join';
        item.append(join);
    }

    return item;
};

const render = () => {
    roomList.replaceChildren(...[...rooms.values()].map(renderRoom));
    noRooms.classList.toggle('hidden', rooms.size > 0);
};

const socket: Socket<LobbyServerToClientEvents, LobbyClientToServerEvents> =
    io('/lobby');

// full list: on first connect and after every reconnect
socket.on('rooms', (list) => {
    rooms.clear();
    for (const room of list) {
        rooms.set(room.roomId, room);
    }
    render();
});

// changes since then
socket.on('roomCreated', (room) => {
    rooms.set(room.roomId, room);
    render();
});

socket.on('roomUpdated', (room) => {
    rooms.set(room.roomId, room);
    render();
});

socket.on('roomDeleted', (roomId) => {
    rooms.delete(roomId);
    render();
});
