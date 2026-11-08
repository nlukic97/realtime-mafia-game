# WebRTC Video Chat

A self-hosted video chat built with Node.js, Express, Socket.IO and [mediasoup](https://mediasoup.org/). Each room holds up to 8 people. Media goes through the server (an SFU) instead of a full peer-to-peer mesh, so each browser uploads its camera once, no matter how many people are in the room.

## Features

- **One-click rooms:** opening the homepage redirects you to a new room URL. Share it to invite others.
- **Up to 8 people per room**, enforced by the server.
- **Watch-only fallback:** a user without camera/microphone access still sees and hears everyone else.
- **Logging:** the server logs to `logs/node.log` (and to the console in development).

## How it works

- **mediasoup (server):** one Router per room. Each user gets a send transport (their camera and mic become Producers) and a receive transport (everyone else's tracks arrive as Consumers). All transports share a single WebRtcServer on port 3001.
- **Socket.IO (signaling):** the browser and server exchange the mediasoup parameters (`joinRoom`, `createWebRtcTransports`, `transportConnect`, `makeProducer`, `getProducers`, `consume`, `resumeConsumer`). Every request gets an `{ ok, data }` or `{ ok, error }` reply.
- **mediasoup-client (browser):** creates the local Device, transports, producers and consumers, bundled with esbuild.

## Project structure

```
src/
├── server.ts                  # Wires everything together
├── config/                    # env variables, mediasoup codecs
├── infra/                     # HTTP, Socket.IO and mediasoup (worker + WebRtcServer) setup
├── domains/room/
│   ├── room.service.ts        # Rooms, users, transports, producers, consumers (+ tests)
│   ├── room.socket.ts         # Socket.IO handlers
│   ├── room.routes.ts         # /, /room, /room/:id
│   └── room.events.ts         # Typed events shared by server and client
├── client/                    # Browser code, bundled into views/sfu-script.js
│   ├── sfu-script.ts          # Entry: Join/Exit buttons
│   ├── media-session.ts       # One call: device, transports, produce, consume
│   ├── signaling.ts           # request(): emit + wait for the ack
│   └── video-grid.ts          # <video> tiles
├── lib/                       # Logger
└── views/                     # EJS page and styles
```

## Local setup

### 1. Prerequisites

- [Node.js](https://nodejs.org/) 24 or newer (the server runs TypeScript directly)

### 2. Install

```bash
git clone https://github.com/nlukic97/WebRTC-video-chat.git
cd WebRTC-video-chat
npm install
```

### 3. Environment variables

Copy `.env.example` to `.env`:

```
HOST="localhost"
PORT=3000
USE_HTTPS=false
ENV="dev"                      # "production" or "dev"

# The IP browsers use to reach mediasoup: your LAN IP in development
# (`ipconfig getifaddr en0` on macOS), your public IP in production.
# Not 127.0.0.1: Chrome doesn't use loopback for WebRTC.
MEDIASOUP_ANNOUNCED_ADDRESS="192.168.x.x"
```

#### HTTPS

Browsers only allow camera access on `localhost` or over HTTPS. To test from another device, set `USE_HTTPS=true` and put a certificate in `cert/selfsigned.crt` and `cert/selfsigned.key`:

```bash
mkdir cert
openssl req -nodes -new -x509 -keyout cert/selfsigned.key -out cert/selfsigned.crt
```

### 4. Run

```bash
npm run build:client   # bundles src/client into src/views/sfu-script.js (watches for changes)
npm run dev            # server with auto-restart
```

Open `http://localhost:3000`, click **Join Call**, and share the room URL.

Other scripts: `npm test`, `npm run typecheck`, `npm run eslint .`, `npm run prettier`.

## Deployment notes

- Open **UDP and TCP port 3001** (mediasoup media) as well as the HTTP(S) port.
- Set `MEDIASOUP_ANNOUNCED_ADDRESS` to the server's public IP.
- Use a real certificate (e.g. Let's Encrypt) in production.
- Users on very strict networks may need a TURN server; none is configured yet.

## License

ISC
