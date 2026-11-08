import { Router } from 'express';

export const createLobbyRouter = (): Router => {
    const router = Router();

    // the lobby: create a room, or pick one from the live list
    router.get('/', (_, res) => res.render('lobby/index'));

    return router;
};
