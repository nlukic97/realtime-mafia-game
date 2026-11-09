// Game effects on video tiles, with sounds made from scratch (no audio files):
// the gunshot (night kill) and the "VOTED OUT" stamp (day vote). No game logic in here.

let audioContext: AudioContext | undefined;

const getAudioContext = (): AudioContext | undefined => {
    try {
        audioContext ??= new AudioContext();
        return audioContext;
    } catch {
        return undefined; // no Web Audio: the effect stays silent
    }
};

// browsers only allow sound after a user gesture; call this from a click (e.g. Join)
export const unlockAudio = () => {
    getAudioContext()
        ?.resume()
        .catch(() => {});
};

/**
 * A gunshot made from scratch (no audio file): a burst of noise with a sharp
 * attack that fades fast through a closing low-pass filter, plus a low thump.
 */
export const playGunshotSound = () => {
    const ctx = getAudioContext();
    if (!ctx) {
        return;
    }
    const now = ctx.currentTime;

    const master = ctx.createGain();
    master.gain.value = 0.6;
    master.connect(ctx.destination);

    // the crack: half a second of noise that dies away quickly
    const length = Math.floor(ctx.sampleRate * 0.5);
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) {
        data[i] = (Math.random() * 2 - 1) * (1 - i / length) ** 3;
    }
    const noise = ctx.createBufferSource();
    noise.buffer = buffer;

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(7000, now);
    filter.frequency.exponentialRampToValueAtTime(300, now + 0.4);

    const noiseGain = ctx.createGain();
    noiseGain.gain.setValueAtTime(0.0001, now);
    noiseGain.gain.exponentialRampToValueAtTime(1, now + 0.004);
    noiseGain.gain.exponentialRampToValueAtTime(0.001, now + 0.45);

    noise.connect(filter).connect(noiseGain).connect(master);
    noise.start(now);
    noise.stop(now + 0.5);

    // the thump: a falling low tone
    const thump = ctx.createOscillator();
    thump.type = 'sine';
    thump.frequency.setValueAtTime(160, now);
    thump.frequency.exponentialRampToValueAtTime(40, now + 0.2);

    const thumpGain = ctx.createGain();
    thumpGain.gain.setValueAtTime(0.9, now);
    thumpGain.gain.exponentialRampToValueAtTime(0.001, now + 0.25);

    thump.connect(thumpGain).connect(master);
    thump.start(now);
    thump.stop(now + 0.3);
};

const CRACK_MS = 300; // how long the cracks take to spread
const FADE_MS = 800; // fading an effect out (matches the CSS)
const HIT_MS = 400; // the flash + shake

type Crack = { angle: number; length: number; bends: number[] };

/**
 * Draws a bullet hole with spreading cracks over `tile` (and flashes + shakes it,
 * unless the user prefers reduced motion). Resolves with a function that
 * removes the hole again.
 */
export const animateGunshot = (
    tile: HTMLElement,
    { reducedMotion = false }: { reducedMotion?: boolean } = {}
): Promise<() => void> =>
    new Promise((resolve) => {
        const { width, height } = tile.getBoundingClientRect();
        const scale = window.devicePixelRatio || 1;

        const canvas = document.createElement('canvas');
        canvas.className = 'gunshot-canvas';
        canvas.width = Math.max(1, Math.round(width * scale));
        canvas.height = Math.max(1, Math.round(height * scale));
        // right after the video, so the name label and buttons stay on top
        tile.querySelector('video')?.after(canvas);

        const ctx = canvas.getContext('2d');
        // fades the hole out, then removes it
        const remove = () => {
            canvas.classList.add('fade-out');
            setTimeout(() => canvas.remove(), FADE_MS);
        };
        if (!ctx) {
            resolve(remove);
            return;
        }
        ctx.scale(scale, scale);

        if (!reducedMotion) {
            tile.classList.add('gunshot-hit');
            setTimeout(() => tile.classList.remove('gunshot-hit'), HIT_MS);
        }

        // somewhere near the middle of the face
        const size = Math.min(width, height);
        const x = width / 2 + (Math.random() - 0.5) * width * 0.25;
        const y = height * 0.45 + (Math.random() - 0.5) * height * 0.2;
        const holeRadius = Math.max(4, size * 0.035);

        // 8-11 cracks, spread around the hole with a little randomness
        const crackCount = 8 + Math.floor(Math.random() * 4);
        const cracks: Crack[] = Array.from({ length: crackCount }, (_, i) => ({
            angle: (i / crackCount) * Math.PI * 2 + (Math.random() - 0.5) * 0.5,
            length: size * (0.2 + Math.random() * 0.3),
            bends: [Math.random() - 0.5, Math.random() - 0.5],
        }));

        const drawCrack = (crack: Crack, progress: number) => {
            // a crack is three segments that bend a little
            const segment = (crack.length * progress) / 3;
            let px = x;
            let py = y;
            let angle = crack.angle;
            ctx.beginPath();
            ctx.moveTo(px, py);
            for (const bend of [0, ...crack.bends]) {
                angle += bend * 0.6;
                px += Math.cos(angle) * segment;
                py += Math.sin(angle) * segment;
                ctx.lineTo(px, py);
            }
            ctx.stroke();
        };

        const drawHole = () => {
            const gradient = ctx.createRadialGradient(
                x,
                y,
                0,
                x,
                y,
                holeRadius * 2.2
            );
            gradient.addColorStop(0, 'rgba(0, 0, 0, 1)');
            gradient.addColorStop(0.45, 'rgba(20, 20, 20, 0.95)');
            gradient.addColorStop(0.55, 'rgba(230, 230, 230, 0.6)');
            gradient.addColorStop(1, 'rgba(0, 0, 0, 0)');
            ctx.fillStyle = gradient;
            ctx.beginPath();
            ctx.arc(x, y, holeRadius * 2.2, 0, Math.PI * 2);
            ctx.fill();
        };

        const start = performance.now();
        const frame = (time: number) => {
            const progress = Math.min(1, (time - start) / CRACK_MS);
            ctx.clearRect(0, 0, width, height);

            ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)';
            ctx.lineWidth = 1.5;
            for (const crack of cracks) {
                drawCrack(crack, progress);
            }
            drawHole();

            if (progress < 1) {
                requestAnimationFrame(frame);
            } else {
                // let the flash/shake finish before saying we're done
                setTimeout(() => resolve(remove), HIT_MS - CRACK_MS);
            }
        };
        requestAnimationFrame(frame);
    });

// the killed player's own screen: dims with "You were killed", then fades away
export const showKilledOverlay = (): Promise<void> =>
    new Promise((resolve) => {
        const overlay = document.createElement('div');
        overlay.className = 'killed-overlay';
        overlay.textContent = 'You were killed';
        document.body.append(overlay);

        // matches the CSS animation's length
        setTimeout(() => {
            overlay.remove();
            resolve();
        }, 2800);
    });

/**
 * A heavy thud (no audio file): a short, low falling tone plus a muffled knock.
 */
export const playThudSound = () => {
    const ctx = getAudioContext();
    if (!ctx) {
        return;
    }
    const now = ctx.currentTime;

    const master = ctx.createGain();
    master.gain.value = 0.8;
    master.connect(ctx.destination);

    // the body: a low tone that drops and dies quickly
    const body = ctx.createOscillator();
    body.type = 'sine';
    body.frequency.setValueAtTime(110, now);
    body.frequency.exponentialRampToValueAtTime(45, now + 0.18);
    const bodyGain = ctx.createGain();
    bodyGain.gain.setValueAtTime(1, now);
    bodyGain.gain.exponentialRampToValueAtTime(0.001, now + 0.3);
    body.connect(bodyGain).connect(master);
    body.start(now);
    body.stop(now + 0.32);

    // the knock: a very short burst of noise, filtered dull
    const length = Math.floor(ctx.sampleRate * 0.08);
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) {
        data[i] = (Math.random() * 2 - 1) * (1 - i / length) ** 2;
    }
    const knock = ctx.createBufferSource();
    knock.buffer = buffer;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 400;
    knock.connect(filter).connect(master);
    knock.start(now);
};

const STAMP_MS = 1200; // the stamp slams down, then stays a moment

/**
 * A red "VOTED OUT" stamp that slams onto `tile` (with a small shake).
 * Resolves after it has landed and stayed a moment, with a function that
 * fades it away again.
 */
export const animateVotedOutStamp = (
    tile: HTMLElement,
    { reducedMotion = false }: { reducedMotion?: boolean } = {}
): Promise<() => void> =>
    new Promise((resolve) => {
        const stamp = document.createElement('div');
        stamp.className = 'voted-out-stamp';
        stamp.textContent = 'VOTED OUT';
        tile.append(stamp);

        if (!reducedMotion) {
            // the shake lands together with the stamp
            setTimeout(() => {
                tile.classList.add('stamp-hit');
                setTimeout(() => tile.classList.remove('stamp-hit'), 300);
            }, 180);
        }

        const remove = () => {
            stamp.classList.add('fade-out');
            setTimeout(() => stamp.remove(), FADE_MS);
        };
        setTimeout(() => resolve(remove), STAMP_MS);
    });
