// Everything about <video> tiles on the page. Knows nothing about mediasoup or game rules.

import type { Role } from '../domains/game/game.events.ts';

// a button on a tile (e.g. "Kill", "Heal", "Vote"), colored by the acting role
export type TileAction = {
    label: string;
    color: Role;
    onClick: () => void;
};

// how a tile looks during a game
export type TileDecoration = {
    role?: Role; // border color + role name in the label
    dead?: boolean; // greyscale (e.g. the dead seeing each other at night)
    blackout?: boolean; // the video fades to black (e.g. a dead player, to the living)
    centerLabel?: string; // big, across the middle of the tile: "Dead", "Sleeping"
    voters?: string[]; // nicknames of who voted for this player (public)
    note?: string; // a small extra line, e.g. "proposed" or "checked: mafia"
    actions?: TileAction[];
};

const ROLE_NAMES: Record<Role, string> = {
    mafia: 'Mafia',
    doctor: 'Doctor',
    detective: 'Detective',
    citizen: 'Citizen',
};

export type VideoGrid = {
    addVideo: (
        id: string,
        stream: MediaStream,
        options?: { muted?: boolean; label?: string }
    ) => void;
    removeVideo: (id: string) => void;
    removeAllVideos: () => void;
    layoutVideos: () => void;
    // replaces every tile's decoration; tiles added later get theirs when they appear
    setDecorations: (decorations: Map<string, TileDecoration>) => void;
    // empty tiles for players without a video (no camera yet, or none at all),
    // so they can still be shown and targeted; removes ones no longer listed
    syncPlaceholders: (labels: Map<string, string>) => void;
    // the tile element, e.g. to draw an effect on it
    getTile: (id: string) => HTMLElement | undefined;
    // the order tiles appear in (e.g. join order); ids not listed go last
    setOrder: (ids: string[]) => void;
};

type Tile = {
    tile: HTMLDivElement;
    video: HTMLVideoElement;
    label: HTMLSpanElement;
    center: HTMLDivElement; // the big centre label
    extras: HTMLDivElement; // voters, note and action buttons
    name: string; // the nickname part of the label
    placeholder: boolean; // no stream, just a stand-in
};

// rows of pairs: 1-2 tiles in one row; from 3, two rows with the top row one
// longer when the count is odd (3 = 2+1, 5 = 3+2, 7 = 4+3)
export const gridShape = (count: number) =>
    count <= 2
        ? { columns: count, rows: count === 0 ? 0 : 1 }
        : { columns: Math.ceil(count / 2), rows: 2 };

const GAP = 8; // between tiles (matches the CSS)
const PADDING = 16; // around the grid

export const createVideoGrid = (
    container: HTMLElement,
    canvas: HTMLElement
): VideoGrid => {
    // one tile per id: a user id, or 'local' for our own preview
    const tiles = new Map<string, Tile>();
    let decorations = new Map<string, TileDecoration>();
    let order = new Map<string, number>(); // id → position

    // the grid is a flex container, so CSS `order` places a tile without moving it
    // in the DOM (moving a <video> element can make it pause)
    const applyOrder = (id: string, tile: HTMLElement) => {
        tile.style.order = String(order.get(id) ?? order.size);
    };

    // fewer, bigger tiles for small calls; smaller tiles as the call grows
    /**
     * Tiles in rows of pairs: 1-2 tiles in one row; from 3, two rows with the
     * top row one longer when the count is odd (3 = 2+1, 5 = 3+2, 7 = 4+3).
     * Rows start from the left. Every tile is the same size (16:9), as big as
     * fits the video area without scrolling.
     */
    const layoutVideos = () => {
        const count = tiles.size;
        if (count === 0) {
            return;
        }
        const { columns, rows } = gridShape(count);

        const width = canvas.clientWidth - 2 * PADDING;
        const height = canvas.clientHeight - 2 * PADDING;
        const tileWidth = Math.max(
            80,
            Math.floor(
                Math.min(
                    (width - GAP * (columns - 1)) / columns,
                    ((height - GAP * (rows - 1)) / rows) * (16 / 9)
                )
            )
        );
        const tileHeight = Math.floor((tileWidth * 9) / 16);

        // the grid fills row by row, so the top row is full and the bottom row
        // starts from the left
        container.style.gridTemplateColumns = `repeat(${columns}, ${tileWidth}px)`;
        for (const { video } of tiles.values()) {
            video.style.width = `${tileWidth}px`;
            video.style.height = `${tileHeight}px`;
        }
    };

    // the video area changes size when bars appear or disappear, not only on
    // window resize
    new ResizeObserver(() => layoutVideos()).observe(canvas);

    // textContent everywhere: a nickname can't inject HTML
    const decorate = (id: string, entry: Tile) => {
        const {
            role,
            dead = false,
            blackout = false,
            centerLabel,
            voters = [],
            note,
            actions = [],
        } = decorations.get(id) ?? {};

        if (role) {
            entry.tile.dataset.role = role; // the CSS colors the border by role
        } else {
            delete entry.tile.dataset.role;
        }
        entry.tile.classList.toggle('dead', dead);
        entry.tile.classList.toggle('blackout', blackout);

        // a centre label replaces the small one: the name, and "Dead"/"Sleeping"
        if (centerLabel) {
            const name = document.createElement('span');
            name.className = 'tile-center-name';
            name.textContent = entry.name;
            const state = document.createElement('span');
            state.className = 'tile-center-state';
            state.textContent = centerLabel;
            entry.center.replaceChildren(name, state);
        } else {
            entry.center.replaceChildren();
        }
        entry.center.classList.toggle('hidden', !centerLabel);

        const parts = [entry.name];
        if (role) {
            parts.push(ROLE_NAMES[role]);
        }
        if (dead && !centerLabel) {
            parts.push('Dead');
        }
        entry.label.textContent = parts.filter(Boolean).join(' · ');
        entry.label.classList.toggle(
            'hidden',
            !entry.label.textContent || !!centerLabel
        );

        const children: HTMLElement[] = [];
        if (voters.length > 0) {
            const votes = document.createElement('div');
            votes.className = 'tile-votes';
            votes.textContent = `Votes (${voters.length}): ${voters.join(', ')}`;
            children.push(votes);
        }
        if (note) {
            const noteElement = document.createElement('div');
            noteElement.className = 'tile-note';
            noteElement.textContent = note;
            children.push(noteElement);
        }
        if (actions.length > 0) {
            const buttons = document.createElement('div');
            buttons.className = 'tile-actions';
            for (const action of actions) {
                const button = document.createElement('button');
                button.type = 'button';
                button.className = 'action-btn';
                button.dataset.color = action.color;
                button.textContent = action.label;
                button.addEventListener('click', action.onClick);
                buttons.append(button);
            }
            children.push(buttons);
        }
        entry.extras.replaceChildren(...children);
    };

    const createTile = (
        id: string,
        label: string,
        placeholder: boolean
    ): Tile => {
        const video = document.createElement('video');
        video.playsInline = true;

        const labelElement = document.createElement('span');
        labelElement.className = 'video-label';

        const extras = document.createElement('div');
        extras.className = 'tile-extras';

        const center = document.createElement('div');
        center.className = 'tile-center hidden';

        const tile = document.createElement('div');
        tile.className = 'video-tile';
        tile.classList.toggle('placeholder', placeholder);
        tile.append(video, labelElement, center, extras);

        const entry = {
            tile,
            video,
            label: labelElement,
            center,
            extras,
            name: label,
            placeholder,
        };
        tiles.set(id, entry);
        decorate(id, entry);

        applyOrder(id, tile);
        container.append(tile);
        layoutVideos();
        return entry;
    };

    const removeVideo = (id: string) => {
        const entry = tiles.get(id);
        if (!entry) {
            return;
        }
        entry.video.srcObject = null;
        entry.tile.remove();
        tiles.delete(id);
        layoutVideos();
    };

    const addVideo = (
        id: string,
        stream: MediaStream,
        { muted = false, label = '' }: { muted?: boolean; label?: string } = {}
    ) => {
        removeVideo(id); // never two tiles for the same id (replaces a placeholder)

        const { video } = createTile(id, label, false);
        video.muted = muted; // true for our own preview, so we don't hear ourselves
        video.srcObject = stream;
        video.addEventListener('loadedmetadata', () => {
            video
                .play()
                .catch((err) => console.warn('Video did not play', err));
        });
    };

    const removeAllVideos = () => {
        for (const id of [...tiles.keys()]) {
            removeVideo(id);
        }
    };

    const setDecorations = (newDecorations: Map<string, TileDecoration>) => {
        decorations = newDecorations;
        for (const [id, entry] of tiles) {
            decorate(id, entry);
        }
    };

    const syncPlaceholders = (labels: Map<string, string>) => {
        for (const [id, entry] of [...tiles]) {
            if (entry.placeholder && !labels.has(id)) {
                removeVideo(id);
            }
        }
        for (const [id, label] of labels) {
            if (!tiles.has(id)) {
                createTile(id, label, true);
            }
        }
    };

    return {
        addVideo,
        removeVideo,
        removeAllVideos,
        layoutVideos,
        setDecorations,
        getTile: (id: string) => tiles.get(id)?.tile,
        setOrder: (ids: string[]) => {
            order = new Map(ids.map((id, index) => [id, index]));
            for (const [id, { tile }] of tiles) {
                applyOrder(id, tile);
            }
        },
        syncPlaceholders,
    };
};
