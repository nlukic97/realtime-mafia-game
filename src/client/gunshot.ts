// The gunshot effect: a synthesized sound, a flash + shake, and a bullet hole
// with cracks drawn on a canvas over a video tile. No game logic in here.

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
        const remove = () => canvas.remove();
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
