// Everything about <video> elements on the page. Knows nothing about mediasoup.

export type VideoGrid = {
    addVideo: (
        id: string,
        stream: MediaStream,
        options?: { muted?: boolean; label?: string }
    ) => void;
    removeVideo: (id: string) => void;
    removeAllVideos: () => void;
    layoutVideos: () => void;
};

export const createVideoGrid = (
    container: HTMLElement,
    canvas: HTMLElement
): VideoGrid => {
    // one tile (a <video> + a name label) per id: a user id, or 'local' for our own preview
    const tiles = new Map<
        string,
        { tile: HTMLDivElement; video: HTMLVideoElement }
    >();

    // fewer, bigger tiles for small calls; smaller tiles as the call grows
    const layoutVideos = () => {
        const height = canvas.clientHeight;
        const rows = tiles.size <= 2 ? 2 : tiles.size <= 6 ? 3 : 4;

        for (const { video } of tiles.values()) {
            video.style.height = height / rows + 'px';
        }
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
        { muted = false, label }: { muted?: boolean; label?: string } = {}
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

        const tile = document.createElement('div');
        tile.className = 'video-tile';
        tile.append(video);

        if (label) {
            const name = document.createElement('span');
            name.className = 'video-label';
            name.textContent = label; // textContent: a nickname can't inject HTML
            tile.append(name);
        }

        tiles.set(id, { tile, video });
        container.append(tile);
        layoutVideos();
    };

    const removeAllVideos = () => {
        for (const id of [...tiles.keys()]) {
            removeVideo(id);
        }
    };

    return { addVideo, removeVideo, removeAllVideos, layoutVideos };
};
