import { Router, type Request, type Response } from 'express';
import { parseCookies, serializeCookie } from '../../lib/cookies.ts';
import {
    accessCookieName,
    MAX_PASSWORD_LENGTH,
    MIN_PASSWORD_LENGTH,
    type IRoomAccess,
} from './room.access.ts';
import {
    ROOM_CODE_LENGTH,
    ROOM_CODE_LETTERS,
    type IRoomService,
} from './room.service.ts';

type RoomRoutesDeps = {
    roomService: IRoomService;
    roomAccess: IRoomAccess;
};

const COOKIE_MAX_AGE_SECONDS = 12 * 60 * 60; // a join cookie lasts 12 hours

const ROOM_CODE = new RegExp(`^[${ROOM_CODE_LETTERS}]{${ROOM_CODE_LENGTH}}$`);

export const createRoomRouter = ({
    roomService,
    roomAccess,
}: RoomRoutesDeps): Router => {
    const router = Router();

    // a code no current room or pending (password) room uses
    const newRoomCode = () => {
        let code: string;
        do {
            code = roomService.generateRandomRoomId();
        } while (roomAccess.isReserved(code));
        return code;
    };

    // the browser keeps the join token in a cookie JavaScript can't read
    const setAccessCookie = (
        req: Request,
        res: Response,
        roomId: string,
        token: string
    ) => {
        res.append(
            'Set-Cookie',
            serializeCookie(accessCookieName(roomId), token, {
                maxAgeSeconds: COOKIE_MAX_AGE_SECONDS,
                secure: req.secure, // https (behind Caddy too, see 'trust proxy')
            })
        );
    };

    const tokenFrom = (req: Request, roomId: string) =>
        parseCookies(req.headers.cookie)[accessCookieName(roomId)];

    const isValidPassword = (password: unknown): password is string =>
        typeof password === 'string' &&
        password.length >= MIN_PASSWORD_LENGTH &&
        password.length <= MAX_PASSWORD_LENGTH;

    // ---- pages

    // a visitor opening /room directly gets a fresh room (no password)
    router.get('/room', (_, res) => {
        return res.redirect(`/room/${newRoomCode()}`);
    });

    // users join the :room room code; codes are uppercase
    router.get('/room/:room', (req, res) => {
        const { room } = req.params;
        if (room !== room.toUpperCase()) {
            return res.redirect(`/room/${room.toUpperCase()}`);
        }
        return res.render('room/index', { roomId: room });
    });

    // ---- API

    // create a room, optionally with a password; the creator gets its join cookie
    router.post('/api/rooms', async (req, res) => {
        const password: unknown = req.body?.password;
        if (password !== undefined && !isValidPassword(password)) {
            return res.status(400).json({
                error: `The password must be ${MIN_PASSWORD_LENGTH}-${MAX_PASSWORD_LENGTH} characters long`,
            });
        }

        const roomId = newRoomCode();
        if (password !== undefined) {
            const token = await roomAccess.reserve(roomId, password);
            setAccessCookie(req, res, roomId, token);
        }
        return res.status(201).json({ roomId });
    });

    // what the room page needs to know before joining
    router.get('/api/rooms/:room', (req, res) => {
        const roomId = req.params.room.toUpperCase();
        if (!ROOM_CODE.test(roomId)) {
            return res.status(404).json({ error: 'Room not found' });
        }
        return res.json({
            roomId,
            hasPassword: roomAccess.hasPassword(roomId),
            // this browser already has access (e.g. after a reload)
            unlocked: roomAccess.canJoin(roomId, tokenFrom(req, roomId)),
        });
    });

    // the password → a join cookie
    router.post('/api/rooms/:room/unlock', async (req, res) => {
        const roomId = req.params.room.toUpperCase();
        const password: unknown = req.body?.password;
        if (typeof password !== 'string') {
            return res.status(400).json({ error: 'Enter the password' });
        }

        const result = await roomAccess.unlock(
            roomId,
            password,
            req.ip ?? 'unknown'
        );
        if (!result.ok) {
            const errors = {
                'no-password': 'This room has no password',
                'wrong-password': 'Wrong password',
                'too-many-attempts':
                    'Too many wrong attempts, try again in a minute',
            };
            const status = result.reason === 'too-many-attempts' ? 429 : 403;
            return res.status(status).json({ error: errors[result.reason] });
        }

        setAccessCookie(req, res, roomId, result.token);
        return res.json({ ok: true });
    });

    return router;
};
