// The game part of the call page: waiting status, the host's Start button,
// your role, and the role/dead styling of the video tiles.

import type { GameState } from '../domains/game/game.events.ts';
import { LOCAL_VIDEO_ID } from './media-session.ts';
import { request, type RoomClientSocket } from './signaling.ts';
import type { TileStyle, VideoGrid } from './video-grid.ts';

type GamePanelArgs = {
    socket: RoomClientSocket;
    grid: VideoGrid;
    status: HTMLElement; // text: "Waiting for players" / "You are: Mafia"
    startButton: HTMLButtonElement;
    onError: (message: string) => void;
};

export type GamePanel = {
    start: () => Promise<void>; // after joining the room
    stop: () => void; // after leaving
    // true while a game runs and we're alive in it (leaving would kill us)
    isPlayingAlive: () => boolean;
};

const ROLE_NAMES = {
    mafia: 'Mafia',
    doctor: 'Doctor',
    detective: 'Detective',
    citizen: 'Citizen',
} as const;

export const createGamePanel = ({
    socket,
    grid,
    status,
    startButton,
    onError,
}: GamePanelArgs): GamePanel => {
    let state: GameState | null = null;

    // our own tile has the id 'local'; everyone else's is their user id
    const tileId = (userId: string) =>
        userId === socket.id ? LOCAL_VIDEO_ID : userId;

    const render = (newState: GameState) => {
        state = newState;
        const isHost = state.hostUserId === socket.id;

        if (state.phase === 'waiting') {
            const count = state.players.length;
            status.textContent =
                count < state.minPlayers
                    ? `Waiting for players: ${count}/${state.minPlayers}`
                    : `${count} players ready` +
                      (isHost ? '' : ' - waiting for the host to start');
            startButton.classList.toggle('hidden', !isHost);
            startButton.disabled = count < state.minPlayers;
        } else {
            const me = state.players.find((p) => p.userId === socket.id);
            status.textContent = state.myRole
                ? `You are: ${ROLE_NAMES[state.myRole]}` +
                  (me && !me.alive ? ' (dead)' : '')
                : 'A game is in progress';
            startButton.classList.add('hidden');
        }

        // tile styles: our own role, our mafia teammates, and who is dead
        const styles = new Map<string, TileStyle>();
        for (const player of state.players) {
            const style: TileStyle = { dead: !player.alive };
            if (player.userId === socket.id && state.myRole) {
                style.role = state.myRole;
            } else if (state.mafiaTeammates.includes(player.userId)) {
                style.role = 'mafia';
            }
            styles.set(tileId(player.userId), style);
        }
        grid.setTileStyles(styles);
    };

    const onStartClick = async () => {
        startButton.disabled = true; // the server rejects a second start anyway
        try {
            await request(socket, 'startGame', {});
        } catch (err) {
            onError(err instanceof Error ? err.message : String(err));
            if (state) {
                render(state); // re-enable the button if it still applies
            }
        }
    };

    const start = async () => {
        socket.on('gameState', render);
        startButton.addEventListener('click', onStartClick);
        status.classList.remove('hidden');
        // the full state now; 'gameState' events keep it up to date after this
        render(await request(socket, 'getGameState', {}));
    };

    const stop = () => {
        socket.off('gameState', render);
        startButton.removeEventListener('click', onStartClick);
        state = null;
        status.textContent = '';
        status.classList.add('hidden');
        startButton.classList.add('hidden');
        grid.setTileStyles(new Map());
    };

    const isPlayingAlive = () =>
        state?.phase === 'playing' &&
        state.players.some((p) => p.userId === socket.id && p.alive);

    return { start, stop, isPlayingAlive };
};
