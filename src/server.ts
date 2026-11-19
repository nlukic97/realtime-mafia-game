import Logger from './lib/Log.ts';
import express from 'express';
import { readFileSync } from 'fs';
import { createHttpServer } from './infra/http.server.ts';
import {
    ENV,
    HOST,
    MEDIASOUP_ANNOUNCED_ADDRESS,
    PORT,
    useHttps,
} from './config/env.ts';
import { createSocketServer } from './infra/socket.server.ts';
import { createRoomRouter } from './domains/room/room.routes.ts';
import { registerRoomSocket } from './domains/room/room.socket.ts';
import { initMediasoup } from './infra/mediasoup.server.ts';
import { createRoomService } from './domains/room/room.service.ts';
import { createMediaService } from './domains/media/media.service.ts';
import { registerMediaSocket } from './domains/media/media.socket.ts';
import type { MediaServer } from './domains/media/media.events.ts';
import { createRoomAccess } from './domains/room/room.access.ts';
import { createLobbyRouter } from './domains/lobby/lobby.routes.ts';
import {
    createLobbyNotifier,
    registerLobbySocket,
} from './domains/lobby/lobby.socket.ts';
import type { LobbyNamespace } from './domains/lobby/lobby.events.ts';
import { registerGameSocket } from './domains/game/game.socket.ts';
import { createGameService } from './domains/game/game.service.ts';
import type { GameServer } from './domains/game/game.events.ts';
// import { getMemoryUsageMessage, getCpuUsageMessage } from "./lib/LogMemoryUsage.ts";
import { mediaCodecs } from './config/mediasoup.ts';

const __dirname = import.meta.dirname;

// logger
const Log = new Logger(ENV);

// getting certs
const ssl = useHttps
    ? {
          key: readFileSync(__dirname + '/../cert/selfsigned.key', 'utf8'),
          cert: readFileSync(__dirname + '/../cert/selfsigned.crt', 'utf8'),
      }
    : undefined;

// init servers
const app = express();
const httpServer = createHttpServer(app, ssl);
const io = createSocketServer(httpServer);

// mediasoup
let worker;
let webRtcServer;
try {
    ({ worker, webRtcServer } = await initMediasoup(
        Log,
        MEDIASOUP_ANNOUNCED_ADDRESS
    ));
} catch (err) {
    Log.error('Error setting up mediasoup');
    console.error(err);
    process.exit(1);
}

// set up views
app.set('view engine', 'ejs');
app.set('views', __dirname + '/views');

// behind Caddy: trust its X-Forwarded-* headers, so req.ip is the visitor's IP
// (wrong-password limit) and req.secure says whether they came over HTTPS
app.set('trust proxy', 'loopback');
app.use(express.json({ limit: '1kb' })); // the room API's small JSON bodies

// every page's full address, for link previews (they need absolute URLs)
app.use((req, res, next) => {
    res.locals.baseUrl = `${req.protocol}://${req.get('host')}`;
    res.locals.pageUrl = res.locals.baseUrl + req.originalUrl;
    next();
});

/** services: each gets what it depends on passed in */
const roomService = createRoomService(); // who is in which room
const roomAccess = createRoomAccess(); // room passwords and join tokens
const gameService = createGameService({
    roomService,
    // tell the players (game.socket.ts). `game` is set further down; these
    // only run once a game is going, long after startup
    onChange: (roomId) => game.onChange(roomId),
    onEnded: (roomId) => game.onEnded(roomId),
});
// mediasoup per room; who receives whose media follows the game's rules
const mediaService = createMediaService({
    worker,
    mediaCodecs,
    webRtcServer,
    canReceive: gameService.canReceive,
});

// lobby: the page at / and its live room list on the /lobby namespace.
// socket.io types every namespace with the server's (call) events, hence the cast
const lobby = io.of('/lobby') as unknown as LobbyNamespace;
app.use(createLobbyRouter());
registerLobbySocket(lobby, { log: Log, roomService, roomAccess });

// the game and the call's media: same sockets as the call (default namespace),
// their own events (cast for the same reason as the lobby's)
const notifyLobby = createLobbyNotifier(lobby, roomAccess);
const game = registerGameSocket(io as unknown as GameServer, {
    log: Log,
    roomService,
    gameService,
    mediaService,
    notifyLobby,
});
registerMediaSocket(io as unknown as MediaServer, {
    log: Log,
    roomService,
    mediaService,
});

// the call; its handlers tell the lobby and the game when rooms change
app.use(createRoomRouter({ roomService, roomAccess }));
registerRoomSocket(io, {
    roomAccess,
    log: Log,
    roomService,
    mediaService,
    notifyLobby,
    onMembersChanged: game.onMembersChanged,
});

// static files (bundle, css) after the routes, so /room isn't treated as the views/room folder
app.use(express.static(__dirname + '/views'));

// 404 route
app.use((req, res) => {
    res.status(404);
    if (req.path.startsWith('/api/')) {
        return res.json({ error: 'Not found' }); // the API answers in JSON
    }
    return res.render('404');
});

httpServer.listen(PORT, () =>
    Log.info(`Listening at ${useHttps ? 'https' : 'http'}://${HOST}:${PORT}`)
);

const shutdown = (signal: string) => {
    Log.info(`${signal} received, shutting down`);
    process.exit(0);
};

process.once('SIGTERM', () => shutdown('SIGTERM'));
process.once('SIGINT', () => shutdown('SIGINT')); // Ctrl+C
