/**
 * Entry point for /room/:id (bundled by esbuild into src/views/sfu-script.js).
 * Wires the page's buttons to a MediaSession; the call itself lives in media-session.ts.
 */

import { io } from 'socket.io-client';
import { createGamePanel, type GamePanel } from './game-panel.ts';
import {
    animateGunshot,
    playGunshotSound,
    showKilledOverlay,
    unlockAudio,
} from './effects.ts';
import {
    createMediaSession,
    LOCAL_VIDEO_ID,
    type MediaSession,
} from './media-session.ts';
import type { RoomClientSocket } from './signaling.ts';
import { setupRules } from './rules.ts';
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
const passwordInput = getElement('#room-password') as HTMLInputElement;

// a room with a password: ask for it, unless this browser already has access
// (its join cookie, e.g. after a reload). The cookie itself is httpOnly, so
// the page can't read it; the server tells us whether we're "unlocked"
let needsPassword = false;
const checkRoomAccess = async () => {
    try {
        const res = await fetch(`/api/rooms/${encodeURIComponent(roomId)}`);
        if (!res.ok) {
            return;
        }
        const info: { hasPassword: boolean; unlocked: boolean } =
            await res.json();
        needsPassword = info.hasPassword && !info.unlocked;
        passwordInput.classList.toggle('hidden', !needsPassword);
        passwordInput.required = needsPassword;
    } catch {
        // no answer: try joining; the server still checks
    }
};
void checkRoomAccess();
document.title = `Room ${roomId} · Mafia Online`;

// the password → the server sets this room's join cookie (over HTTPS);
// returns an error message, or null when it worked
const unlockRoom = async (password: string): Promise<string | null> => {
    const res = await fetch(`/api/rooms/${encodeURIComponent(roomId)}/unlock`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password }),
    });
    if (res.ok) {
        return null;
    }
    const body: { error?: string } = await res.json().catch(() => ({}));
    return body.error ?? 'Could not check the password';
};
const gameElements = {
    bar: getElement('#game-bar'),
    status: getElement('#game-status'),
    announcement: getElement('#game-announcement'),
    info: getElement('#game-info'),
    startButton: getElement('#start-game') as HTMLButtonElement,
    skipButton: getElement('#skip-vote') as HTMLButtonElement,
};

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

// who this player is, across page reloads in this tab. sessionStorage (not
// localStorage) so each tab is its own player: two tabs = two players
const PLAYER_ID_KEY = 'playerId';
const getPlayerId = (): string => {
    try {
        const saved = sessionStorage.getItem(PLAYER_ID_KEY);
        if (saved) {
            return saved;
        }
        const created = crypto.randomUUID();
        sessionStorage.setItem(PLAYER_ID_KEY, created);
        return created;
    } catch {
        return crypto.randomUUID(); // no storage: a new player each time
    }
};

const grid = createVideoGrid(getElement('#video-grid'), getElement('#canvas'));
window.addEventListener('resize', grid.layoutVideos);

let session: MediaSession | undefined;
let gamePanel: GamePanel | undefined;

const showError = (message: string) => {
    console.error(message);
    // eslint-disable-next-line no-alert -- temporary until the page has an error banner
    alert(message);
};

const backToLobby = document.querySelector('#back-to-lobby');

const showCallControls = (inCall: boolean) => {
    joinArea.classList.toggle('hidden', inCall);
    callButtons.classList.toggle('hidden', !inCall);
    // in a call, Exit call takes you back (and asks first during a game)
    backToLobby?.classList.toggle('hidden', inCall);
};

const leaveCall = () => {
    gamePanel?.stop();
    gamePanel = undefined;
    session?.leave();
    session = undefined;

    joinButton.innerText = 'Re-join Call';
    showCallControls(false);
};

const joinCall = async (event: SubmitEvent) => {
    event.preventDefault(); // a form submit would otherwise reload the page
    unlockAudio(); // this click lets the game play sounds later (the gunshot)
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

    // the password first, so the socket below connects with the join cookie
    if (needsPassword) {
        const error = await unlockRoom(passwordInput.value);
        if (error) {
            showError(error);
            return;
        }
        needsPassword = false;
        passwordInput.value = '';
        passwordInput.classList.add('hidden');
        passwordInput.required = false;
    }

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
        playerId: getPlayerId(),
        grid,
        onWarning: showError,
    });
    gamePanel = createGamePanel({
        socket,
        grid,
        elements: gameElements,
        onError: showError,
    });

    try {
        await session.join();
        await gamePanel.start();
        playDemoIfAsked();
    } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        showError(`Could not join the call: ${message}`);
        leaveCall();
    }
};

// dev shortcut: /room/<id>?demo=gunshot plays the gunshot on your own tile after
// joining, to try the effect without a whole game. Does nothing without the parameter
const playDemoIfAsked = () => {
    if (new URLSearchParams(window.location.search).get('demo') !== 'gunshot') {
        return;
    }
    setTimeout(async () => {
        const tile = grid.getTile(LOCAL_VIDEO_ID);
        playGunshotSound();
        if (tile) {
            const removeHole = await animateGunshot(tile);
            tile.classList.add('blackout');
            await showKilledOverlay();
            setTimeout(() => {
                removeHole();
                tile.classList.remove('blackout');
            }, 2000);
        }
    }, 1500);
};

// leaving during a game kills your character, so ask first
const onExitClick = () => {
    if (
        gamePanel?.isPlayingAlive() &&
        // eslint-disable-next-line no-alert -- temporary until the page has a dialog
        !confirm(
            "A game is in progress. If you leave, you'll be out of the game. Leave?"
        )
    ) {
        return;
    }
    leaveCall();
    window.location.assign('/'); // back to the lobby
};

// closing or reloading the tab: the browser shows its own "Leave site?" prompt
// (its text can't be changed), only while we're alive in a running game
window.addEventListener('beforeunload', (event) => {
    if (gamePanel?.isPlayingAlive()) {
        event.preventDefault();
    }
});

// registered once, however many times the user re-joins
joinArea.addEventListener('submit', joinCall);

// the Rules window, with your role marked during a game
setupRules(() => gamePanel?.getMyRole() ?? null);
exitButton.addEventListener('click', onExitClick);
