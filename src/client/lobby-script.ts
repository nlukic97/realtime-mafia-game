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
import { setupRules } from './rules.ts';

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

// ---- creating a room (optionally with a password)

const createForm = getElement('#create-room');
const requirePassword = getElement('#require-password') as HTMLInputElement;
const createPassword = getElement('#create-password') as HTMLInputElement;
const createError = getElement('#create-error');

const showCreateError = (message: string) => {
    createError.textContent = message;
    createError.classList.toggle('hidden', !message);
};

requirePassword.addEventListener('change', () => {
    createPassword.classList.toggle('hidden', !requirePassword.checked);
    createPassword.required = requirePassword.checked;
    if (requirePassword.checked) {
        createPassword.focus();
    }
});

createForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    showCreateError('');

    // the server picks the code; with a password it also sets our join cookie
    const res = await fetch('/api/rooms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
            requirePassword.checked ? { password: createPassword.value } : {}
        ),
    }).catch(() => null);

    const body: { roomId?: string; error?: string } = res
        ? await res.json().catch(() => ({}))
        : {};
    if (!res?.ok || !body.roomId) {
        showCreateError(body.error ?? 'Could not create a room, try again');
        return;
    }
    window.location.href = `/room/${encodeURIComponent(body.roomId)}`;
});

const renderRoom = (room: RoomSummary): HTMLLIElement => {
    const item = document.createElement('li');
    item.className = 'lobby-room';

    const name = document.createElement('span');
    name.className = 'lobby-room-name';
    // the room's 6-letter code, with a lock if joining needs a password
    name.textContent = room.hasPassword ? `🔒 ${room.roomId}` : room.roomId;
    name.title = room.hasPassword ? 'Needs a password' : '';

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

setupRules();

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
