/**
 * Entry point for /room-v2 (bundled by esbuild into src/views/sfu-script.js).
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
const exitButton = getElement('#destroyPeer');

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

const joinCall = async () => {
    if (session) {
        return; // already in a call
    }
    showCallControls(true);

    const socket: RoomClientSocket = io('/v2');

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
joinArea.addEventListener('click', joinCall);
exitButton.addEventListener('click', leaveCall);
