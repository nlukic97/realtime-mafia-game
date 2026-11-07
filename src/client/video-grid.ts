// Everything about <video> elements on the page. Knows nothing about mediasoup.

export type VideoGrid = {
    addVideo: (
        id: string,
        stream: MediaStream,
        options?: { muted?: boolean }
    ) => void;
    removeVideo: (id: string) => void;
    removeAllVideos: () => void;
    layoutVideos: () => void;
};

export const createVideoGrid = (
    container: HTMLElement,
    canvas: HTMLElement
): VideoGrid => {
    // one <video> per id (a user id, or 'local' for our own preview)
    const videos = new Map<string, HTMLVideoElement>();

    // fewer, bigger tiles for small calls; smaller tiles as the call grows
    const layoutVideos = () => {
        const height = canvas.clientHeight;
        const rows = videos.size <= 2 ? 2 : videos.size <= 6 ? 3 : 4;

        for (const video of videos.values()) {
            video.style.height = height / rows + 'px';
        }
    };

    const removeVideo = (id: string) => {
        const video = videos.get(id);
        if (!video) {
            return;
        }
        video.srcObject = null;
        video.remove();
        videos.delete(id);
        layoutVideos();
    };

    const addVideo = (
        id: string,
        stream: MediaStream,
        { muted = false }: { muted?: boolean } = {}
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

        videos.set(id, video);
        container.append(video);
        layoutVideos();
    };

    const removeAllVideos = () => {
        for (const id of [...videos.keys()]) {
            removeVideo(id);
        }
    };

    return { addVideo, removeVideo, removeAllVideos, layoutVideos };
};
