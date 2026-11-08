/**
 * Entry point for /room/:id (bundled by esbuild into src/views/sfu-script.js).
 * Wires the page's buttons to a MediaSession; the call itself lives in media-session.ts.
 */

import { io } from 'socket.io-client';
import { createMediaSession, type MediaSession } from './media-session.ts';
import type { RoomClientSocket } from './signaling.ts';
import { createVideoGrid } from './video-grid.ts';

const getElement = (selector: string): HTMLElement => {
    const element = document.querySelector<HTMLElement>(selector);
    if (!element) {
        throw Error(`Element ${selector} not found`);
    }
    return element;
};

const roomId = window.location.pathname.split('/').pop();
if (!roomId) {
    throw Error('No room id found');
}

const joinArea = getElement('#join-btn');
const joinButton = getElement('#join-btn button');
const callButtons = getElement('#buttons');
const exitButton = getElement('#exit-btn');
const nicknameInput = getElement('#nickname') as HTMLInputElement;

// remember the last nickname in this browser (storage can be blocked, so try/catch)
const NICKNAME_KEY = 'nickname';
try {
    nicknameInput.value = localStorage.getItem(NICKNAME_KEY) ?? '';
} catch {
    // no storage: start empty
}
const rememberNickname = (nickname: string) => {
    try {
        localStorage.setItem(NICKNAME_KEY, nickname);
    } catch {
        // no storage: nothing to remember
    }
};

const grid = createVideoGrid(getElement('#video-grid'), getElement('#canvas'));
window.addEventListener('resize', grid.layoutVideos);

let session: MediaSession | undefined;

const showError = (message: string) => {
    console.error(message);
    // eslint-disable-next-line no-alert -- temporary until the page has an error banner
    alert(message);
};

const showCallControls = (inCall: boolean) => {
    joinArea.classList.toggle('hidden', inCall);
    callButtons.classList.toggle('hidden', !inCall);
};

const leaveCall = () => {
    session?.leave();
    session = undefined;

    joinButton.innerText = 'Re-join Call';
    showCallControls(false);
};

const joinCall = async (event: SubmitEvent) => {
    event.preventDefault(); // a form submit would otherwise reload the page
    if (session) {
        return; // already in a call
    }

    // the server checks it too (length, and that nobody in the room has it)
    const nickname = nicknameInput.value.trim();
    if (!nickname) {
        showError('Please enter a nickname.');
        return;
    }
    rememberNickname(nickname);

    showCallControls(true);

    const socket: RoomClientSocket = io();

    // lost the server (restart, network): the server already forgot us, so end the call
    socket.on('disconnect', (reason) => {
        if (reason === 'io client disconnect') {
            return; // we left on purpose
        }
        showError('Lost connection to the server.');
        leaveCall();
    });

    session = createMediaSession({
        socket,
        roomId,
        nickname,
        grid,
        onWarning: showError,
    });

    try {
        await session.join();
    } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        showError(`Could not join the call: ${message}`);
        leaveCall();
    }
};

// registered once, however many times the user re-joins
joinArea.addEventListener('submit', joinCall);
exitButton.addEventListener('click', leaveCall);
