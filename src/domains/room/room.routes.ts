import { Router } from 'express';
import type { IRoomService } from './room.service.ts';

type RoomRoutesDeps = {
    roomService: IRoomService;
};

export const createRoomRouter = ({ roomService }: RoomRoutesDeps): Router => {
    const router = Router();

    router.get('/', (_, res) => res.redirect('/room'));

    // a new visitor gets a fresh room
    router.get('/room', (_, res) => {
        const roomId = roomService.generateRandomRoomId();
        return res.redirect(`/room/${roomId}`);
    });

    // users join the :room room id
    router.get('/room/:room', (req, res) => {
        return res.render('room/index', {
            roomId: req.params.room,
        });
    });

    return router;
};
