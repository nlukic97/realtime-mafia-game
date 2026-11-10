// The game part of the call page. Everything here is drawn from the latest
// 'gameState' the server sent this player (which only holds what they may know):
// the status bar with its countdown, announcements, the player's own info,
// and the decorations + action buttons on the video tiles.

import type {
    GameState,
    NightTurn,
    Role,
} from '../domains/game/game.events.ts';
import { shouldPlayKill, shouldPlayVoteOut, tileLook } from './game-effects.ts';
import {
    animateGunshot,
    animateVotedOutStamp,
    playGunshotSound,
    playThudSound,
} from './effects.ts';
import { LOCAL_VIDEO_ID } from './media-session.ts';
import { request, type RoomClientSocket } from './signaling.ts';
import type { TileAction, TileDecoration, VideoGrid } from './video-grid.ts';

type GamePanelArgs = {
    socket: RoomClientSocket;
    grid: VideoGrid;
    elements: {
        bar: HTMLElement;
        status: HTMLElement; // phase + countdown
        announcement: HTMLElement; // "Neo was killed", "Citizens win!"
        info: HTMLElement; // your own info, or everything if you're dead
        startButton: HTMLButtonElement;
        skipButton: HTMLButtonElement;
    };
    onError: (message: string) => void;
};

export type GamePanel = {
    start: () => Promise<void>; // after joining the room
    stop: () => void; // after leaving
    // true while a game runs and we're alive in it (leaving would kill us)
    isPlayingAlive: () => boolean;
    // your role in the current game, if any (e.g. to mark it in the rules)
    getMyRole: () => Role | null;
};

const ROLE_NAMES: Record<Role, string> = {
    mafia: 'Mafia',
    doctor: 'Doctor',
    detective: 'Detective',
    citizen: 'Citizen',
};

const TURN_TEXT: Record<NightTurn, string> = {
    mafia: 'Mafia is choosing…',
    doctor: 'Doctor is choosing…',
    detective: 'Detective is checking…',
};

// full screen, for living players while someone else decides
const NIGHT_SCREEN_TEXT: Record<NightTurn, string> = {
    mafia: 'The mafia is choosing who to kill...',
    doctor: 'The doctor is choosing who to heal...',
    detective: 'The detective is choosing who to check...',
};

const formatTime = (ms: number) => {
    const seconds = Math.max(0, Math.ceil(ms / 1000));
    return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
};

export const createGamePanel = ({
    socket,
    grid,
    elements,
    onError,
}: GamePanelArgs): GamePanel => {
    const { bar, status, announcement, info, startButton, skipButton } =
        elements;

    let state: GameState | null = null;
    let clockOffset = 0; // server time - our time
    let countdown: ReturnType<typeof setInterval> | undefined;

    // the gunshot: who is being shot right now (not drawn as dead until it's done),
    // the last round it played for, and how to remove the bullet holes again
    const dying = new Set<string>();
    let lastShotRound = 0;
    let lastStampRound = 0;
    let removeHoles: (() => void)[] = []; // bullet holes and stamps

    // our own tile has the id 'local'; everyone else's is their user id
    const tileId = (userId: string) =>
        userId === socket.id ? LOCAL_VIDEO_ID : userId;

    const nickname = (userId: string | null | undefined) =>
        state?.players.find((p) => p.userId === userId)?.nickname ?? 'Someone';

    // sends an action; a refusal (e.g. too late) is shown, not thrown
    const send = (action: () => Promise<unknown>) => () => {
        action().catch((err) =>
            onError(err instanceof Error ? err.message : String(err))
        );
    };

    // ---- text

    const statusText = (s: GameState): string => {
        const remaining =
            s.deadline !== null
                ? ` ${formatTime(s.deadline - (Date.now() + clockOffset))}`
                : '';
        const me = s.players.find((p) => p.userId === socket.id);
        const you = s.myRole
            ? ` · You: ${ROLE_NAMES[s.myRole]}${me && !me.alive ? ' (dead)' : ''}`
            : '';

        switch (s.phase) {
            case 'waiting': {
                const isHost = s.hostUserId === socket.id;
                const count = s.players.length;
                return count < s.minPlayers
                    ? `Waiting for players: ${count}/${s.minPlayers}`
                    : `${count} players ready` +
                          (isHost ? '' : ' · waiting for the host to start');
            }
            case 'dusk':
                return `Nightfall${you}`;
            case 'night':
                return `Night ${s.round} · ${TURN_TEXT[s.turn!]}${remaining}${you}`;
            case 'dawn':
            case 'morning':
                return `Morning ${s.round}${you}`;
            case 'day':
                return `Day ${s.round} · Discuss and vote${remaining}${you}`;
            case 'verdict':
                return `Day ${s.round} · Verdict${you}`;
            case 'ended':
                return `Game over${you}`;
        }
    };

    // the day's result, in words
    const verdictText = (
        verdict: NonNullable<GameState['lastVerdict']>
    ): string => {
        switch (verdict.reason) {
            case 'voted-out':
                return `${nickname(verdict.outUserId)} was voted out`;
            case 'tie':
                return "It's a tie, nobody is voted out";
            case 'skipped':
                return 'The town chose to skip, nobody is voted out';
            case 'no-votes':
                return 'Nobody voted, nobody is voted out';
        }
    };

    const announcementText = (s: GameState): string => {
        if (s.phase === 'ended') {
            return s.winner === 'citizens'
                ? 'The citizens win! All mafia are dead.'
                : 'The mafia win!';
        }
        if (s.phase === 'verdict' && s.lastVerdict) {
            return verdictText(s.lastVerdict);
        }
        if ((s.phase === 'morning' || s.phase === 'day') && s.lastNight) {
            if (s.lastNight.killedUserId) {
                return `${nickname(s.lastNight.killedUserId)} was killed`;
            }
            return s.lastNight.attempted
                ? 'There was an attempted murder'
                : 'Nobody was killed tonight';
        }
        return '';
    };

    // what this player knows beyond the public state
    const infoText = (s: GameState): string => {
        if (s.phase === 'waiting') {
            return '';
        }
        const me = s.players.find((p) => p.userId === socket.id);
        const lines: string[] = [];
        const { proposal, targetUserId, healedUserId, checked } = s.night;
        const dead = !!me && !me.alive;

        if (proposal !== undefined || targetUserId !== undefined) {
            if (targetUserId) {
                lines.push(`Mafia target: ${nickname(targetUserId)}`);
            } else if (proposal) {
                lines.push(
                    `${nickname(proposal.byUserId)} proposed ${nickname(proposal.targetUserId)}`
                );
            }
        }
        if (healedUserId !== undefined && healedUserId) {
            const saved =
                s.lastNight?.attempted && s.phase !== 'night'
                    ? ' · saved!'
                    : '';
            lines.push(`Doctor healed ${nickname(healedUserId)}${saved}`);
        }
        if (checked) {
            lines.push(
                `Check: ${nickname(checked.targetUserId)} is ${checked.isMafia ? 'MAFIA' : 'not mafia'}`
            );
        }
        if (s.phase === 'day' || s.phase === 'verdict') {
            const skipped = s.votes
                .filter((v) => v.targetUserId === null)
                .map((v) => nickname(v.voterUserId));
            if (skipped.length > 0) {
                lines.push(`Skipped: ${skipped.join(', ')}`);
            }
        }
        if (dead && s.phase !== 'ended') {
            lines.unshift('Spectating');
        }
        return lines.join(' · ');
    };

    // ---- tiles

    const actionsFor = (
        s: GameState,
        player: GameState['players'][number]
    ): TileAction[] => {
        const me = s.players.find((p) => p.userId === socket.id);
        if (!me?.alive || !player.alive || !s.myRole) {
            return [];
        }
        const isMe = player.userId === socket.id;
        const target = { targetUserId: player.userId };

        if (s.phase === 'night' && s.turn === s.myRole) {
            const { proposal, targetUserId, healedUserId, checked } = s.night;

            if (s.myRole === 'mafia' && !targetUserId) {
                const actions: TileAction[] = [];
                // answer the other mafia's proposal
                if (
                    proposal &&
                    proposal.byUserId !== socket.id &&
                    proposal.targetUserId === player.userId
                ) {
                    actions.push(
                        {
                            label: 'Accept',
                            color: 'mafia',
                            onClick: send(() =>
                                request(socket, 'respondKill', { accept: true })
                            ),
                        },
                        {
                            label: 'Reject',
                            color: 'mafia',
                            onClick: send(() =>
                                request(socket, 'respondKill', {
                                    accept: false,
                                })
                            ),
                        }
                    );
                } else if (
                    player.role !== 'mafia' &&
                    proposal?.targetUserId !== player.userId
                ) {
                    actions.push({
                        label: 'Kill',
                        color: 'mafia',
                        onClick: send(() =>
                            request(socket, 'proposeKill', target)
                        ),
                    });
                }
                return actions;
            }
            if (s.myRole === 'doctor' && !healedUserId) {
                return [
                    {
                        label: 'Heal',
                        color: 'doctor',
                        onClick: send(() => request(socket, 'heal', target)),
                    },
                ];
            }
            if (s.myRole === 'detective' && !checked && !isMe) {
                return [
                    {
                        label: 'Check',
                        color: 'detective',
                        onClick: send(() => request(socket, 'check', target)),
                    },
                ];
            }
        }

        const voted = s.votes.some((v) => v.voterUserId === socket.id);
        if (s.phase === 'day' && !voted && !isMe) {
            return [
                {
                    label: 'Vote',
                    color: s.myRole,
                    onClick: send(() => request(socket, 'vote', target)),
                },
            ];
        }
        return [];
    };

    const noteFor = (s: GameState, userId: string): string | undefined => {
        if (s.phase !== 'night' && s.phase !== 'morning') {
            return undefined;
        }
        const { proposal, targetUserId, healedUserId, checked } = s.night;
        const notes: string[] = [];
        if (targetUserId === userId) {
            notes.push('Mafia target');
        } else if (proposal?.targetUserId === userId) {
            notes.push(`Proposed by ${nickname(proposal.byUserId)}`);
        }
        if (healedUserId === userId) {
            notes.push('Healed');
        }
        if (checked?.targetUserId === userId) {
            notes.push(
                checked.isMafia ? 'Checked: MAFIA' : 'Checked: not mafia'
            );
        }
        return notes.length > 0 ? notes.join(' · ') : undefined;
    };

    const renderTiles = (s: GameState) => {
        const decorations = new Map<string, TileDecoration>();
        const placeholders = new Map<string, string>();
        const showVotes = s.phase === 'day' || s.phase === 'verdict';

        for (const player of s.players) {
            const id = tileId(player.userId);
            placeholders.set(
                id,
                player.userId === socket.id
                    ? `${player.nickname} (you)`
                    : player.nickname
            );
            decorations.set(id, {
                role: player.role ?? undefined,
                ...tileLook(s, player, socket.id, dying),
                voters: showVotes
                    ? s.votes
                          .filter((v) => v.targetUserId === player.userId)
                          .map((v) => nickname(v.voterUserId))
                    : [],
                note: noteFor(s, player.userId),
                actions: actionsFor(s, player),
            });
        }

        grid.syncPlaceholders(placeholders);
        // everyone sees the same order: the order players joined the room
        grid.setOrder(s.players.map((player) => tileId(player.userId)));
        grid.setDecorations(decorations);
    };

    // ---- the whole panel

    // the morning's victim: gunshot sound + animation on their tile, then grey
    const playKill = async (userId: string) => {
        dying.add(userId);
        playGunshotSound();

        const tile = grid.getTile(tileId(userId));
        if (tile) {
            const reducedMotion = window.matchMedia(
                '(prefers-reduced-motion: reduce)'
            ).matches;
            const removeHole = await animateGunshot(tile, { reducedMotion });
            removeHoles.push(removeHole);
            setTimeout(removeHole, 1000); // the hole fades out as the tile goes black
        }

        dying.delete(userId);
        if (state) {
            renderTiles(state); // now drawn as dead: the tile fades to black
            renderScreenMessage(state); // and only now: "Neo was killed"
        }
    };

    // the voted-out player: a "VOTED OUT" stamp with a thud, then black
    const playVoteOut = async (userId: string) => {
        dying.add(userId);
        setTimeout(playThudSound, 150); // as the stamp lands

        const tile = grid.getTile(tileId(userId));
        if (tile) {
            const reducedMotion = window.matchMedia(
                '(prefers-reduced-motion: reduce)'
            ).matches;
            const removeStamp = await animateVotedOutStamp(tile, {
                reducedMotion,
            });
            removeHoles.push(removeStamp);
            setTimeout(removeStamp, 600);
        }

        dying.delete(userId);
        if (state) {
            renderTiles(state); // the tile fades to black
            renderScreenMessage(state); // and only now: "Neo was voted out"
        }
    };

    // the dead, at night: a reminder of who can see and hear them
    let deadBanner: HTMLElement | null = null;
    const showDeadBanner = (show: boolean) => {
        if (show && !deadBanner) {
            deadBanner = document.createElement('div');
            deadBanner.className = 'dead-banner';
            deadBanner.textContent = 'Only the dead can see and hear you';
            document.body.append(deadBanner);
        } else if (!show && deadBanner) {
            deadBanner.remove();
            deadBanner = null;
        }
    };

    // ---- full-screen messages: dawn, the night's result, the winner

    type ScreenMessage = {
        text: string;
        tone:
            | 'dusk'
            | 'dawn'
            | 'death'
            | 'attempt'
            | 'verdict'
            | 'night'
            | 'check-mafia'
            | 'check-clear'
            | 'mafia'
            | 'citizens';
        fadeOut?: boolean; // goes away by itself (the end: roles stay visible)
    };

    const screenMessageFor = (s: GameState): ScreenMessage | null => {
        // the detective's result, for the (living) detective, during their pause
        const me = s.players.find((p) => p.userId === socket.id);
        const checked = s.night.checked;
        if (
            s.phase === 'night' &&
            s.turn === 'detective' &&
            s.myRole === 'detective' &&
            me?.alive &&
            checked
        ) {
            const name = nickname(checked.targetUserId);
            return checked.isMafia
                ? { text: `${name} is MAFIA`, tone: 'check-mafia' }
                : { text: `${name} is not mafia`, tone: 'check-clear' };
        }
        // living players who aren't deciding: whose turn it is (the deciders
        // need to see the tiles, and the dead are watching)
        if (s.phase === 'night' && s.turn && me?.alive && s.myRole !== s.turn) {
            return { text: NIGHT_SCREEN_TEXT[s.turn], tone: 'night' };
        }
        if (s.phase === 'verdict' && s.lastVerdict) {
            const { outUserId } = s.lastVerdict;
            if (outUserId && dying.has(outUserId)) {
                return null; // the stamp first, then the message
            }
            return {
                text:
                    outUserId === socket.id
                        ? 'You were voted out'
                        : verdictText(s.lastVerdict),
                tone: 'verdict',
            };
        }
        if (s.phase === 'dusk') {
            return { text: 'The city goes to sleep...', tone: 'dusk' };
        }
        if (s.phase === 'dawn') {
            return { text: 'About last night...', tone: 'dawn' };
        }
        if (s.phase === 'morning' && s.lastNight) {
            const { killedUserId, attempted } = s.lastNight;
            if (killedUserId) {
                if (dying.has(killedUserId)) {
                    return null; // the gunshot first, then the message
                }
                return {
                    text:
                        killedUserId === socket.id
                            ? 'You were killed'
                            : `${nickname(killedUserId)} was killed`,
                    tone: 'death',
                };
            }
            return {
                text: attempted
                    ? 'There was an attempted murder'
                    : 'Nobody was killed tonight',
                tone: 'attempt',
            };
        }
        if (s.phase === 'ended' && s.winner) {
            return {
                text:
                    s.winner === 'citizens'
                        ? 'The citizens win!'
                        : 'The mafia win!',
                tone: s.winner,
                fadeOut: true,
            };
        }
        return null;
    };

    let screenOverlay: HTMLElement | null = null;
    const showScreenMessage = (message: ScreenMessage | null) => {
        // same message as now: leave it (don't restart its animation)
        if (
            message &&
            screenOverlay?.textContent === message.text &&
            screenOverlay.dataset.tone === message.tone
        ) {
            return;
        }
        screenOverlay?.remove();
        screenOverlay = null;
        if (!message) {
            return;
        }

        screenOverlay = document.createElement('div');
        screenOverlay.className = 'screen-message';
        screenOverlay.classList.toggle('fade-out', !!message.fadeOut);
        screenOverlay.dataset.tone = message.tone;
        screenOverlay.textContent = message.text; // a nickname can't inject HTML
        document.body.append(screenOverlay);
    };

    const renderScreenMessage = (s: GameState) =>
        showScreenMessage(screenMessageFor(s));

    const render = (newState: GameState) => {
        const killed = shouldPlayKill(state, newState, lastShotRound);
        const votedOut = shouldPlayVoteOut(state, newState, lastStampRound);
        if (newState.phase !== state?.phase) {
            removeHoles.forEach((remove) => remove()); // a new phase: effects are over
            removeHoles = [];
        }

        state = newState;
        if (killed) {
            lastShotRound = newState.round;
            dying.add(killed); // before the tiles are drawn below
            void playKill(killed);
        }
        if (votedOut) {
            lastStampRound = newState.round;
            dying.add(votedOut);
            void playVoteOut(votedOut);
        }
        renderScreenMessage(newState);
        const meNow = newState.players.find((p) => p.userId === socket.id);
        showDeadBanner(newState.phase === 'night' && !!meNow && !meNow.alive);
        clockOffset = state.serverTime - Date.now();
        const isHost = state.hostUserId === socket.id;
        const me = state.players.find((p) => p.userId === socket.id);

        bar.classList.remove('hidden');
        status.textContent = statusText(state);

        announcement.textContent = announcementText(state);
        announcement.classList.toggle('hidden', !announcement.textContent);

        info.textContent = infoText(state);
        info.classList.toggle('hidden', !info.textContent);

        // the host starts the first game, and new ones after a game ends
        const canStart =
            isHost && (state.phase === 'waiting' || state.phase === 'ended');
        startButton.classList.toggle('hidden', !canStart);
        startButton.textContent =
            state.phase === 'ended' ? 'New game' : 'Start game';
        startButton.disabled =
            state.phase === 'waiting' &&
            state.players.length < state.minPlayers;

        // skip, for living players who haven't voted yet
        const voted = state.votes.some((v) => v.voterUserId === socket.id);
        skipButton.classList.toggle(
            'hidden',
            !(state.phase === 'day' && me?.alive && !voted)
        );
        if (state.myRole) {
            skipButton.dataset.color = state.myRole;
        }

        renderTiles(state);
    };

    // ---- buttons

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

    const onSkipClick = send(() =>
        request(socket, 'vote', { targetUserId: null })
    );

    // ---- lifecycle

    const start = async () => {
        socket.on('gameState', render);
        startButton.addEventListener('click', onStartClick);
        skipButton.addEventListener('click', onSkipClick);

        // keep the countdown moving between server updates
        countdown = setInterval(() => {
            if (state?.deadline) {
                status.textContent = statusText(state);
            }
        }, 500);

        // the full state now; 'gameState' events keep it up to date after this
        render(await request(socket, 'getGameState', {}));
    };

    const stop = () => {
        showScreenMessage(null);
        showDeadBanner(false);
        removeHoles.forEach((remove) => remove());
        removeHoles = [];
        dying.clear();
        socket.off('gameState', render);
        startButton.removeEventListener('click', onStartClick);
        skipButton.removeEventListener('click', onSkipClick);
        clearInterval(countdown);
        state = null;

        bar.classList.add('hidden');
        for (const element of [status, announcement, info]) {
            element.textContent = '';
        }
        startButton.classList.add('hidden');
        skipButton.classList.add('hidden');
        grid.setDecorations(new Map());
        grid.syncPlaceholders(new Map());
    };

    const isPlayingAlive = () =>
        !!state &&
        state.phase !== 'waiting' &&
        state.phase !== 'ended' &&
        state.players.some((p) => p.userId === socket.id && p.alive);

    return {
        start,
        stop,
        isPlayingAlive,
        getMyRole: () => state?.myRole ?? null,
    };
};
