import type { IRoomService } from '../room/room.service.ts';
import { MIN_PLAYERS, ROLE_TABLE, type Role } from './game.config.ts';

// The game for each room: who plays which role, who is alive.
// Uses the room service for members and locking (game → room, never the other way).

type Player = {
    userId: string; // current socket id, used to reach the player
    nickname: string;
    role: Role;
    alive: boolean;
};

type Game = {
    phase: 'playing';
    players: Map<string, Player>; // by playerId
};

// what one player may see; other players' roles are never in it
// (except a mafia player's teammates)
export type GameState = {
    phase: 'waiting' | 'playing';
    hostUserId: string | null;
    minPlayers: number;
    players: { userId: string; nickname: string; alive: boolean }[];
    myRole: Role | null; // null while waiting
    mafiaTeammates: string[]; // user ids; empty unless you're mafia
};

export type StartResult =
    | 'started'
    | 'not-host'
    | 'already-started'
    | 'not-enough-players';

type GameServiceArgs = {
    roomService: IRoomService;
    random?: () => number; // swappable so tests can control the shuffle
};

export interface IGameService {
    startGame: (roomId: string, userId: string) => Promise<StartResult>;
    playerLeft: (roomId: string, userId: string) => Promise<void>;
    getStateFor: (roomId: string, userId: string) => Promise<GameState>;
}

// the roles for `count` players, shuffled (Fisher-Yates)
export const assignRoles = (
    count: number,
    random: () => number = Math.random
): Role[] => {
    const table = ROLE_TABLE[count];
    if (!table) {
        throw Error(`No role table for ${count} players`);
    }

    const roles: Role[] = [
        ...Array<Role>(table.mafia).fill('mafia'),
        ...Array<Role>(table.doctor).fill('doctor'),
        ...Array<Role>(table.detective).fill('detective'),
    ];
    while (roles.length < count) {
        roles.push('citizen');
    }

    for (let i = roles.length - 1; i > 0; i--) {
        const j = Math.floor(random() * (i + 1));
        [roles[i], roles[j]] = [roles[j]!, roles[i]!];
    }
    return roles;
};

export const createGameService = ({
    roomService,
    random = Math.random,
}: GameServiceArgs): IGameService => {
    // only rooms with a started game are in here; no entry = still waiting
    const games = new Map<string, Game>();

    const startGame = async (
        roomId: string,
        userId: string
    ): Promise<StartResult> => {
        const members = await roomService.getMembers(roomId);

        // check and claim with no await in between, so a second click
        // (or a second player) always sees the game as started
        if (members[0]?.userId !== userId) {
            return 'not-host';
        }
        if (games.has(roomId)) {
            return 'already-started';
        }
        if (members.length < MIN_PLAYERS) {
            return 'not-enough-players';
        }
        const game: Game = { phase: 'playing', players: new Map() };
        games.set(roomId, game);

        // lock the room and take the member list at that moment:
        // someone may have joined or left while we were waiting above
        const players = await roomService.lockRoom(roomId);
        if (!players || players.length < MIN_PLAYERS) {
            games.delete(roomId);
            return 'not-enough-players';
        }

        const roles = assignRoles(players.length, random);
        players.forEach((member, i) => {
            game.players.set(member.playerId, {
                userId: member.userId,
                nickname: member.nickname,
                role: roles[i]!,
                alive: true,
            });
        });

        return 'started';
    };

    // during a game, leaving counts as dying; once the room is empty the game is gone
    const playerLeft = async (roomId: string, userId: string) => {
        const game = games.get(roomId);
        if (!game) {
            return;
        }

        for (const player of game.players.values()) {
            if (player.userId === userId) {
                player.alive = false;
            }
        }

        if ((await roomService.getMembers(roomId)).length === 0) {
            games.delete(roomId);
        }
    };

    const getStateFor = async (
        roomId: string,
        userId: string
    ): Promise<GameState> => {
        const members = await roomService.getMembers(roomId);
        const hostUserId = members[0]?.userId ?? null;
        const game = games.get(roomId);

        if (!game) {
            return {
                phase: 'waiting',
                hostUserId,
                minPlayers: MIN_PLAYERS,
                players: members.map((m) => ({
                    userId: m.userId,
                    nickname: m.nickname,
                    alive: true,
                })),
                myRole: null,
                mafiaTeammates: [],
            };
        }

        const players = [...game.players.values()];
        const me = players.find((p) => p.userId === userId);

        return {
            phase: game.phase,
            hostUserId,
            minPlayers: MIN_PLAYERS,
            players: players.map((p) => ({
                userId: p.userId,
                nickname: p.nickname,
                alive: p.alive,
            })),
            myRole: me?.role ?? null,
            // mafia know each other; nobody else learns anyone's role
            mafiaTeammates:
                me?.role === 'mafia'
                    ? players
                          .filter((p) => p.role === 'mafia' && p !== me)
                          .map((p) => p.userId)
                    : [],
        };
    };

    return { startGame, playerLeft, getStateFor };
};
