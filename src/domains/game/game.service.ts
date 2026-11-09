import type { IRoomService } from '../room/room.service.ts';
import {
    DAWN_MS,
    DAY_MS,
    DEAD_TURN_MS,
    DETECTIVE_RESULT_MS,
    DUSK_MS,
    MIN_PLAYERS,
    MORNING_MS,
    NIGHT_TURN_MS,
    NIGHT_TURNS,
    ROLE_TABLE,
    VERDICT_MS,
    type NightTurn,
    type Phase,
    type Role,
    type Winner,
} from './game.config.ts';
import {
    canReceive as canReceiveRule,
    canSeeRole,
    checkWinner,
    randomBetween,
    randomItem,
    resolveNight,
    tallyVotes,
    type RulesPlayer,
    type Verdict,
} from './game.rules.ts';

// The game for each room: phases and their timers, roles, night actions, votes.
// Uses the room service for members and locking (game → room, never the other way).

type Player = {
    playerId: string;
    userId: string; // current socket id, used to reach the player
    nickname: string;
    role: Role;
    alive: boolean;
};

type Night = {
    turn: NightTurn;
    proposal: { by: string; target: string } | null; // player ids
    target: string | null; // the mafia's locked-in target
    healed: string | null;
    checked: { target: string; isMafia: boolean } | null;
};

type Game = {
    phase: Exclude<Phase, 'waiting'>;
    round: number;
    deadline: number | null; // when the current phase/turn ends (epoch ms)
    players: Map<string, Player>; // by playerId
    night: Night | null; // tonight's (or last night's) choices
    lastNight: { killed: string | null; attempted: boolean } | null;
    votes: Map<string, string | null>; // voter → target (null = skip)
    lastVerdict: Verdict | null;
    winner: Winner | null;
    cancelTimer: (() => void) | null;
};

// what one player may see. Roles and night actions only appear where that
// player is allowed to know them
export type GameState = {
    phase: Phase;
    round: number;
    turn: NightTurn | null;
    deadline: number | null;
    serverTime: number; // so the client can count down even if its clock is off
    hostUserId: string | null;
    minPlayers: number;
    players: {
        userId: string;
        nickname: string;
        alive: boolean;
        role: Role | null; // null = you may not know it
        receiving: boolean; // the server sends you their video/audio right now
    }[];
    myRole: Role | null;
    // tonight's actions, each only for those allowed to see it
    night: {
        proposal?: { byUserId: string; targetUserId: string } | null; // mafia + dead
        targetUserId?: string | null; // mafia + dead
        healedUserId?: string | null; // doctor + dead
        checked?: { targetUserId: string; isMafia: boolean } | null; // detective + dead
    };
    lastNight: { killedUserId: string | null; attempted: boolean } | null;
    votes: { voterUserId: string; targetUserId: string | null }[]; // public
    lastVerdict: {
        outUserId: string | null;
        reason: Verdict['reason'];
    } | null;
    winner: Winner | null;
};

export type StartResult =
    | 'started'
    | 'not-host'
    | 'already-started'
    | 'not-enough-players';

export type ActionResult =
    | 'ok'
    | 'no-game'
    | 'wrong-phase'
    | 'not-allowed'
    | 'invalid-target'
    | 'already-done';

type Schedule = (callback: () => void, ms: number) => () => void;

type GameServiceArgs = {
    roomService: IRoomService;
    // called after every change, so the caller can send players fresh state
    onChange?: (roomId: string) => void;
    // called once a game has ended and the room is unlocked again
    onEnded?: (roomId: string) => void;
    // swappable so tests can control randomness and time
    random?: () => number;
    schedule?: Schedule;
    now?: () => number;
};

export interface IGameService {
    startGame: (roomId: string, userId: string) => Promise<StartResult>;
    proposeKill: (
        roomId: string,
        userId: string,
        targetUserId: string
    ) => ActionResult;
    respondKill: (
        roomId: string,
        userId: string,
        accept: boolean
    ) => ActionResult;
    heal: (
        roomId: string,
        userId: string,
        targetUserId: string
    ) => ActionResult;
    check: (
        roomId: string,
        userId: string,
        targetUserId: string
    ) => ActionResult;
    vote: (
        roomId: string,
        userId: string,
        targetUserId: string | null
    ) => ActionResult;
    playerLeft: (roomId: string, userId: string) => Promise<void>;
    getStateFor: (roomId: string, userId: string) => Promise<GameState>;
    // may `viewerUserId` receive `ownerUserId`'s video and audio right now?
    canReceive: (
        roomId: string,
        viewerUserId: string,
        ownerUserId: string
    ) => boolean;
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

const defaultSchedule: Schedule = (callback, ms) => {
    const timer = setTimeout(callback, ms);
    return () => clearTimeout(timer);
};

const toRulesPlayer = (p: Player): RulesPlayer => ({
    id: p.playerId,
    role: p.role,
    alive: p.alive,
});

export const createGameService = ({
    roomService,
    onChange = () => {},
    onEnded = () => {},
    random = Math.random,
    schedule = defaultSchedule,
    now = Date.now,
}: GameServiceArgs): IGameService => {
    // rooms with a started (or finished) game; no entry = still waiting
    const games = new Map<string, Game>();

    // ---- helpers

    const living = (game: Game) =>
        [...game.players.values()].filter((p) => p.alive);

    const byUserId = (game: Game, userId: string) =>
        [...game.players.values()].find((p) => p.userId === userId);

    // runs `next` after `ms`, unless the game moved on (or ended) in the meantime
    const setTimer = (
        roomId: string,
        game: Game,
        ms: number,
        next: () => void
    ) => {
        game.cancelTimer?.();
        game.deadline = now() + ms;
        game.cancelTimer = schedule(() => {
            game.cancelTimer = null;
            if (games.get(roomId) === game) {
                next();
            }
        }, ms);
    };

    // ends the game if someone has won; returns true if it did
    const endIfWon = (roomId: string, game: Game): boolean => {
        const winner = checkWinner(
            [...game.players.values()].map(toRulesPlayer)
        );
        if (!winner) {
            return false;
        }

        game.cancelTimer?.();
        game.cancelTimer = null;
        game.phase = 'ended';
        game.deadline = null;
        game.winner = winner;

        roomService
            .unlockRoom(roomId)
            .then(() => onEnded(roomId))
            .catch((err) => console.error('Unlocking room failed', err));
        return true;
    };

    // ---- the game loop: dusk → night (3 turns) → dawn → morning → day → verdict → dusk …

    // "The city goes to sleep...": everyone still awake, the night comes next
    const startDusk = (roomId: string, game: Game) => {
        game.phase = 'dusk';
        setTimer(roomId, game, DUSK_MS, () => startNight(roomId, game));
        onChange(roomId);
    };

    const startNight = (roomId: string, game: Game) => {
        game.phase = 'night';
        game.round++;
        game.votes.clear();
        game.lastVerdict = null;
        game.lastNight = null;
        game.night = {
            turn: 'mafia',
            proposal: null,
            target: null,
            healed: null,
            checked: null,
        };
        startTurn(roomId, game, 'mafia');
    };

    const startTurn = (roomId: string, game: Game, turn: NightTurn) => {
        game.night!.turn = turn;

        // a dead role's turn runs for a random time, so nobody can tell
        const roleAlive = living(game).some((p) => p.role === turn);
        const ms = roleAlive
            ? NIGHT_TURN_MS
            : randomBetween(DEAD_TURN_MS.min, DEAD_TURN_MS.max, random);

        setTimer(roomId, game, ms, () => endTurn(roomId, game));
        onChange(roomId);
    };

    const endTurn = (roomId: string, game: Game) => {
        const night = game.night!;

        // mafia couldn't agree in time: a random living non-mafia is the target
        if (night.turn === 'mafia' && !night.target) {
            const candidates = living(game).filter((p) => p.role !== 'mafia');
            night.target = randomItem(candidates, random)?.playerId ?? null;
            night.proposal = null;
        }

        const next = NIGHT_TURNS[NIGHT_TURNS.indexOf(night.turn) + 1];
        if (next) {
            startTurn(roomId, game, next);
        } else {
            startDawn(roomId, game);
        }
    };

    // everyone wakes up; the night's result is revealed after a short pause
    const startDawn = (roomId: string, game: Game) => {
        game.phase = 'dawn';
        setTimer(roomId, game, DAWN_MS, () => startMorning(roomId, game));
        onChange(roomId);
    };

    // after a reveal (morning, verdict) has been shown in full: has someone won?
    // Checking only now means "voted out" is never cut short by "citizens win",
    // which would give away the voted-out player's role
    const continueUnlessWon = (
        roomId: string,
        game: Game,
        next: () => void
    ) => {
        if (endIfWon(roomId, game)) {
            onChange(roomId);
        } else {
            next();
        }
    };

    const startMorning = (roomId: string, game: Game) => {
        const night = game.night!;
        const target = night.target
            ? (game.players.get(night.target) ?? null)
            : null;

        const result = resolveNight(
            target ? toRulesPlayer(target) : null,
            night.healed
        );
        if (result.killed) {
            game.players.get(result.killed)!.alive = false;
        }
        game.lastNight = result;
        game.phase = 'morning';

        setTimer(roomId, game, MORNING_MS, () =>
            continueUnlessWon(roomId, game, () => startDay(roomId, game))
        );
        onChange(roomId);
    };

    const startDay = (roomId: string, game: Game) => {
        game.phase = 'day';
        game.votes.clear();
        setTimer(roomId, game, DAY_MS, () => startVerdict(roomId, game));
        onChange(roomId);
    };

    const startVerdict = (roomId: string, game: Game) => {
        const alive = new Set(living(game).map((p) => p.playerId));
        const verdict = tallyVotes(game.votes, alive);
        if (verdict.out) {
            game.players.get(verdict.out)!.alive = false;
        }
        game.lastVerdict = verdict;
        game.phase = 'verdict';

        setTimer(roomId, game, VERDICT_MS, () =>
            continueUnlessWon(roomId, game, () => startDusk(roomId, game))
        );
        onChange(roomId);
    };

    // the day ends early once every living player has voted (or skipped)
    const endDayIfAllVoted = (roomId: string, game: Game) => {
        if (
            game.phase === 'day' &&
            living(game).every((p) => game.votes.has(p.playerId))
        ) {
            startVerdict(roomId, game);
        }
    };

    // ---- starting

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
        const previous = games.get(roomId);
        if (previous && previous.phase !== 'ended') {
            return 'already-started';
        }
        if (members.length < MIN_PLAYERS) {
            return 'not-enough-players';
        }
        const game: Game = {
            phase: 'night',
            round: 0,
            deadline: null,
            players: new Map(),
            night: null,
            lastNight: null,
            votes: new Map(),
            lastVerdict: null,
            winner: null,
            cancelTimer: null,
        };
        games.set(roomId, game);

        // lock the room and take the member list at that moment:
        // someone may have joined or left while we were waiting above
        const players = await roomService.lockRoom(roomId);
        if (!players || players.length < MIN_PLAYERS) {
            games.delete(roomId);
            await roomService.unlockRoom(roomId);
            return 'not-enough-players';
        }

        const roles = assignRoles(players.length, random);
        players.forEach((member, i) => {
            game.players.set(member.playerId, {
                playerId: member.playerId,
                userId: member.userId,
                nickname: member.nickname,
                role: roles[i]!,
                alive: true,
            });
        });

        startDusk(roomId, game); // the first night begins after "The city goes to sleep..."
        return 'started';
    };

    // ---- actions (synchronous: check and change happen together)

    // the acting player, if they're alive and have `role`
    const actor = (game: Game, userId: string, role?: Role) => {
        const player = byUserId(game, userId);
        if (!player || !player.alive || (role && player.role !== role)) {
            return null;
        }
        return player;
    };

    // a night action during `turn`: returns the game + actor, or why not
    const nightAction = (
        roomId: string,
        userId: string,
        turn: NightTurn
    ):
        | { game: Game; me: Player; night: Night }
        | Exclude<ActionResult, 'ok'> => {
        const game = games.get(roomId);
        if (!game) {
            return 'no-game';
        }
        if (game.phase !== 'night' || game.night?.turn !== turn) {
            return 'wrong-phase';
        }
        const me = actor(game, userId, turn);
        if (!me) {
            return 'not-allowed';
        }
        return { game, me, night: game.night };
    };

    const proposeKill = (
        roomId: string,
        userId: string,
        targetUserId: string
    ): ActionResult => {
        const ctx = nightAction(roomId, userId, 'mafia');
        if (typeof ctx === 'string') {
            return ctx;
        }
        const { game, me, night } = ctx;
        if (night.target) {
            return 'already-done';
        }
        const target = byUserId(game, targetUserId);
        if (!target || !target.alive || target.role === 'mafia') {
            return 'invalid-target';
        }

        night.proposal = { by: me.playerId, target: target.playerId };

        // a lone mafia doesn't need anyone's approval
        const livingMafia = living(game).filter((p) => p.role === 'mafia');
        if (livingMafia.length === 1) {
            night.target = target.playerId;
            endTurn(roomId, game);
        } else {
            onChange(roomId);
        }
        return 'ok';
    };

    const respondKill = (
        roomId: string,
        userId: string,
        accept: boolean
    ): ActionResult => {
        const ctx = nightAction(roomId, userId, 'mafia');
        if (typeof ctx === 'string') {
            return ctx;
        }
        const { game, me, night } = ctx;
        if (night.target) {
            return 'already-done';
        }
        // only the other mafia answers a proposal
        if (!night.proposal || night.proposal.by === me.playerId) {
            return 'not-allowed';
        }

        if (accept) {
            night.target = night.proposal.target;
            endTurn(roomId, game);
        } else {
            night.proposal = null; // either mafia may propose again
            onChange(roomId);
        }
        return 'ok';
    };

    const heal = (
        roomId: string,
        userId: string,
        targetUserId: string
    ): ActionResult => {
        const ctx = nightAction(roomId, userId, 'doctor');
        if (typeof ctx === 'string') {
            return ctx;
        }
        const { game, night } = ctx;
        if (night.healed) {
            return 'already-done';
        }
        const target = byUserId(game, targetUserId);
        if (!target || !target.alive) {
            return 'invalid-target';
        }

        night.healed = target.playerId; // themselves too, any number of times
        endTurn(roomId, game);
        return 'ok';
    };

    const check = (
        roomId: string,
        userId: string,
        targetUserId: string
    ): ActionResult => {
        const ctx = nightAction(roomId, userId, 'detective');
        if (typeof ctx === 'string') {
            return ctx;
        }
        const { game, me, night } = ctx;
        if (night.checked) {
            return 'already-done';
        }
        const target = byUserId(game, targetUserId);
        if (!target || !target.alive || target === me) {
            return 'invalid-target';
        }

        night.checked = {
            target: target.playerId,
            isMafia: target.role === 'mafia',
        };
        // the turn goes on a little, so the detective can read the result;
        // everyone else still just sees "Detective is checking…"
        setTimer(roomId, game, DETECTIVE_RESULT_MS, () =>
            endTurn(roomId, game)
        );
        onChange(roomId);
        return 'ok';
    };

    const vote = (
        roomId: string,
        userId: string,
        targetUserId: string | null
    ): ActionResult => {
        const game = games.get(roomId);
        if (!game) {
            return 'no-game';
        }
        if (game.phase !== 'day') {
            return 'wrong-phase';
        }
        const me = actor(game, userId);
        if (!me) {
            return 'not-allowed';
        }
        if (game.votes.has(me.playerId)) {
            return 'already-done'; // a vote can't be changed
        }

        let target: string | null = null; // null = skip
        if (targetUserId !== null) {
            const player = byUserId(game, targetUserId);
            if (!player || !player.alive || player === me) {
                return 'invalid-target';
            }
            target = player.playerId;
        }

        game.votes.set(me.playerId, target);
        onChange(roomId);
        endDayIfAllVoted(roomId, game);
        return 'ok';
    };

    // ---- leaving

    // during a game, leaving counts as dying; once the room is empty the game is gone
    const playerLeft = async (roomId: string, userId: string) => {
        const game = games.get(roomId);
        if (game && game.phase !== 'ended') {
            const player = byUserId(game, userId);
            if (player?.alive) {
                player.alive = false;
                game.votes.delete(player.playerId);

                const night = game.night;
                if (
                    night &&
                    (night.proposal?.by === player.playerId ||
                        night.proposal?.target === player.playerId)
                ) {
                    night.proposal = null;
                }

                if (!endIfWon(roomId, game)) {
                    endDayIfAllVoted(roomId, game);
                }
            }
        }

        if ((await roomService.getMembers(roomId)).length === 0) {
            games.get(roomId)?.cancelTimer?.();
            games.delete(roomId);
        }
    };

    // ---- what each player sees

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
                round: 0,
                turn: null,
                deadline: null,
                serverTime: now(),
                hostUserId,
                minPlayers: MIN_PLAYERS,
                players: members.map((m) => ({
                    userId: m.userId,
                    nickname: m.nickname,
                    alive: true,
                    role: null,
                    receiving: true,
                })),
                myRole: null,
                night: {},
                lastNight: null,
                votes: [],
                lastVerdict: null,
                winner: null,
            };
        }

        const me = byUserId(game, userId);
        const meRules = me ? toRulesPlayer(me) : undefined;
        const ended = game.phase === 'ended';
        const dead = !!me && !me.alive;
        const userIdOf = (playerId: string | null) =>
            playerId ? (game.players.get(playerId)?.userId ?? null) : null;

        // who may see which of tonight's actions
        const night = game.night;
        // the dead watch the night as it happens, but by day they know no more
        // than anyone else (no target, heal or check result to give roles away)
        const deadAtNight = dead && game.phase === 'night';
        const seesMafia = ended || deadAtNight || me?.role === 'mafia';
        const seesHeal = ended || deadAtNight || me?.role === 'doctor';
        const seesCheck = ended || deadAtNight || me?.role === 'detective';

        // at night, only whoever is deciding (and the dead) get the countdown:
        // a dead role's turn runs for a random, shorter time, so a visible timer
        // would tell everyone that role is dead
        const decidingNow = !!me && me.alive && me.role === game.night?.turn;
        const seesDeadline = game.phase !== 'night' || dead || decidingNow;

        const nightView: GameState['night'] = {};
        if (night && seesMafia) {
            nightView.proposal = night.proposal
                ? {
                      byUserId: userIdOf(night.proposal.by)!,
                      targetUserId: userIdOf(night.proposal.target)!,
                  }
                : null;
            nightView.targetUserId = userIdOf(night.target);
        }
        if (night && seesHeal) {
            nightView.healedUserId = userIdOf(night.healed);
        }
        if (night && seesCheck) {
            nightView.checked = night.checked
                ? {
                      targetUserId: userIdOf(night.checked.target)!,
                      isMafia: night.checked.isMafia,
                  }
                : null;
        }

        return {
            phase: game.phase,
            round: game.round,
            turn: game.phase === 'night' ? (night?.turn ?? null) : null,
            deadline: seesDeadline ? game.deadline : null,
            serverTime: now(),
            hostUserId,
            minPlayers: MIN_PLAYERS,
            players: [...game.players.values()].map((p) => ({
                userId: p.userId,
                nickname: p.nickname,
                alive: p.alive,
                role: canSeeRole(
                    meRules,
                    toRulesPlayer(p),
                    game.phase,
                    night?.turn ?? null
                )
                    ? p.role
                    : null,
                receiving: canReceiveRule(
                    game.phase,
                    night?.turn ?? null,
                    meRules,
                    toRulesPlayer(p)
                ),
            })),
            myRole: me?.role ?? null,
            night: nightView,
            lastNight: game.lastNight
                ? {
                      killedUserId: userIdOf(game.lastNight.killed),
                      attempted: game.lastNight.attempted,
                  }
                : null,
            votes: [...game.votes].map(([voter, target]) => ({
                voterUserId: userIdOf(voter)!,
                targetUserId: userIdOf(target),
            })),
            lastVerdict: game.lastVerdict
                ? {
                      outUserId: userIdOf(game.lastVerdict.out),
                      reason: game.lastVerdict.reason,
                  }
                : null,
            winner: game.winner,
        };
    };

    const canReceive = (
        roomId: string,
        viewerUserId: string,
        ownerUserId: string
    ): boolean => {
        const game = games.get(roomId);
        if (!game) {
            return true; // waiting: everyone sees everyone
        }
        const viewer = byUserId(game, viewerUserId);
        const owner = byUserId(game, ownerUserId);
        return canReceiveRule(
            game.phase,
            game.night?.turn ?? null,
            viewer && toRulesPlayer(viewer),
            owner && toRulesPlayer(owner)
        );
    };

    return {
        startGame,
        canReceive,
        proposeKill,
        respondKill,
        heal,
        check,
        vote,
        playerLeft,
        getStateFor,
    };
};
