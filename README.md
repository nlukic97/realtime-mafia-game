# WebRTC Video Chat

A self-hosted video chat built with Node.js, Express, Socket.IO and [mediasoup](https://mediasoup.org/). Each room holds up to 8 people. Media goes through the server (an SFU) instead of a full peer-to-peer mesh, so each browser uploads its camera once, no matter how many people are in the room.

## Features

- **Lobby:** the homepage lists active rooms live, with how full each one is (e.g. `3/8`), and a button to create a new room. Share a room's URL to invite others.
- **Up to 8 people per room**, enforced by the server.
- **Nicknames:** you pick a nickname before joining (remembered in your browser). It must be unique within the room (the server checks), and is shown on your video tile.
- **Mafia game:** with 5-8 players the host starts a game and everyone gets a secret role (Mafia, Doctor, Detective, Citizen). Nights are played in turns (the mafia agree on a kill, the doctor heals, the detective checks), then a 2-minute day with public votes. Dead players see everything. The citizens win when all mafia are dead, the mafia when they can't be outvoted. The room is locked (and hidden from the lobby) while a game runs.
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
│   ├── room.service.ts        # Rooms and their members, each room's router (+ tests)
│   ├── room.media.ts          # Per-user transports, producers, consumers (+ tests)
│   ├── room.socket.ts         # Socket.IO handlers for the call
│   ├── room.routes.ts         # /room, /room/:id
│   └── room.events.ts         # Typed call events shared by server and client
├── domains/game/
│   ├── game.service.ts        # Phases + timers, actions, per-player state (+ tests)
│   ├── game.rules.ts          # Pure rules: night result, vote tally, winner, who sees which role (+ tests)
│   ├── game.socket.ts         # Game actions, per-player gameState pushes
│   ├── game.config.ts         # Player counts, role table, phase timings
│   └── game.events.ts         # Typed game events
├── domains/lobby/
│   ├── lobby.socket.ts        # /lobby namespace: full room list on connect, then changes
│   ├── lobby.routes.ts        # / (the lobby page)
│   └── lobby.events.ts        # Typed lobby events
├── client/                    # Browser code, bundled into views/*.js
│   ├── lobby-script.ts        # Entry for the lobby page: live room list
│   ├── sfu-script.ts          # Entry for the call page: Join/Exit buttons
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
npm run build:client   # bundles src/client into src/views/*.js (watches for changes)
npm run dev            # server with auto-restart
```

Open `http://localhost:3000`, create a room (or pick one from the list), click **Join Call**, and share the room URL.

Other scripts: `npm test`, `npm run typecheck`, `npm run eslint .`, `npm run prettier`.

## Deploying to a VPS

The app needs a server with a **public IP** and its own UDP/TCP port for media, so a small Linux VPS works (e.g. Hetzner CX22 or a DigitalOcean droplet, Ubuntu). Hosting platforms like Heroku/Render don't. Files for the server are in [`deploy/`](deploy).

### 1. Server and domain

- Create the VPS (Ubuntu) and note its public IPv4.
- Point a domain (or subdomain) at it with a DNS **A record**.
- Create a user for the app, e.g. `sudo adduser mafia`.

### 2. Firewall

```bash
sudo ufw allow OpenSSH
sudo ufw allow 80,443/tcp       # Caddy (HTTP → HTTPS, and HTTPS)
sudo ufw allow 3001/udp         # mediasoup media
sudo ufw allow 3001/tcp         # mediasoup media, for networks that block UDP
sudo ufw enable
```

Port 3000 (the app itself) stays closed: only Caddy talks to it.

### 3. Node.js and the app

```bash
# Node 24 (system-wide, so systemd finds /usr/bin/node)
curl -fsSL https://deb.nodesource.com/setup_24.x | sudo -E bash -
sudo apt-get install -y nodejs python3 make g++   # build tools, in case mediasoup compiles its worker

# as the app user
git clone https://github.com/nlukic97/WebRTC-video-chat.git
cd WebRTC-video-chat
npm ci
npm run build        # bundles the browser code (once, minified)
cp .env.example .env
```

Edit `.env`:

```
HOST="yourdomain.com"
PORT=3000
USE_HTTPS=false                              # Caddy handles HTTPS
ENV="production"
MEDIASOUP_ANNOUNCED_ADDRESS="203.0.113.10"   # the server's public IP
```

### 4. HTTPS with Caddy

Browsers only allow the camera on HTTPS pages. [Install Caddy](https://caddyserver.com/docs/install#debian-ubuntu-raspbian), then:

```bash
sudo cp deploy/Caddyfile /etc/caddy/Caddyfile   # set your domain in it first
sudo systemctl reload caddy
```

Caddy gets and renews the certificate itself.

### 5. Keep it running with systemd

```bash
sudo cp deploy/mafia.service /etc/systemd/system/   # check User and WorkingDirectory first
sudo systemctl daemon-reload
sudo systemctl enable --now mafia
journalctl -u mafia -f                              # follow the logs
```

### Updating

```bash
git pull && npm ci && npm run build && sudo systemctl restart mafia
```

### Good to know

- **Restarting ends running games**: rooms and games live in the server's memory.
- **TURN**: users on very strict networks (only port 443 allowed) may not connect. They'd need a TURN server (e.g. coturn over TLS on 443); none is set up yet.

## License

ISC
