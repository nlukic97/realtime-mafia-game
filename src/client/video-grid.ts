// Everything about <video> elements on the page. Knows nothing about mediasoup.

import type { Role } from '../domains/game/game.events.ts';

// how a tile looks during a game: a role (border color + name) and/or dead
export type TileStyle = { role?: Role; dead?: boolean };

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
    // replaces every tile's style; tiles added later get theirs when they appear
    setTileStyles: (styles: Map<string, TileStyle>) => void;
};

type Tile = {
    tile: HTMLDivElement;
    video: HTMLVideoElement;
    label: HTMLSpanElement;
    name: string; // the nickname part of the label
};

export const createVideoGrid = (
    container: HTMLElement,
    canvas: HTMLElement
): VideoGrid => {
    // one tile (a <video> + a label) per id: a user id, or 'local' for our own preview
    const tiles = new Map<string, Tile>();
    let styles = new Map<string, TileStyle>();

    // fewer, bigger tiles for small calls; smaller tiles as the call grows
    const layoutVideos = () => {
        const height = canvas.clientHeight;
        const rows = tiles.size <= 2 ? 2 : tiles.size <= 6 ? 3 : 4;

        for (const { video } of tiles.values()) {
            video.style.height = height / rows + 'px';
        }
    };

    const applyStyle = (id: string, entry: Tile) => {
        const { role, dead = false } = styles.get(id) ?? {};

        if (role) {
            entry.tile.dataset.role = role; // the CSS colors the border by role
        } else {
            delete entry.tile.dataset.role;
        }
        entry.tile.classList.toggle('dead', dead);

        const parts = [entry.name];
        if (role) {
            parts.push(ROLE_NAMES[role]);
        }
        if (dead) {
            parts.push('Dead');
        }
        // textContent: a nickname can't inject HTML
        entry.label.textContent = parts.filter(Boolean).join(' · ');
        entry.label.classList.toggle('hidden', !entry.label.textContent);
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
        removeVideo(id); // never two tiles for the same id

        const video = document.createElement('video');
        video.playsInline = true;
        video.muted = muted; // true for our own preview, so we don't hear ourselves
        video.srcObject = stream;
        video.addEventListener('loadedmetadata', () => {
            video
                .play()
                .catch((err) => console.warn('Video did not play', err));
        });

        const labelElement = document.createElement('span');
        labelElement.className = 'video-label';

        const tile = document.createElement('div');
        tile.className = 'video-tile';
        tile.append(video, labelElement);

        const entry = { tile, video, label: labelElement, name: label };
        tiles.set(id, entry);
        applyStyle(id, entry);

        container.append(tile);
        layoutVideos();
    };

    const removeAllVideos = () => {
        for (const id of [...tiles.keys()]) {
            removeVideo(id);
        }
    };

    const setTileStyles = (newStyles: Map<string, TileStyle>) => {
        styles = newStyles;
        for (const [id, entry] of tiles) {
            applyStyle(id, entry);
        }
    };

    return {
        addVideo,
        removeVideo,
        removeAllVideos,
        layoutVideos,
        setTileStyles,
    };
};
