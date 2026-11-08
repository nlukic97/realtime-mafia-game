export type Role = 'mafia' | 'doctor' | 'detective' | 'citizen';

// waiting → dusk → night → dawn → morning → day → verdict → dusk … → ended
export type Phase =
    | 'waiting'
    | 'dusk' // "The city goes to sleep...", everyone still awake
    | 'night'
    | 'dawn' // everyone is awake, "About last night...", nothing revealed yet
    | 'morning'
    | 'day'
    | 'verdict'
    | 'ended';

// the night is played in turns, in this order
export type NightTurn = 'mafia' | 'doctor' | 'detective';
export const NIGHT_TURNS: NightTurn[] = ['mafia', 'doctor', 'detective'];

export type Winner = 'mafia' | 'citizens';

export const MIN_PLAYERS = 5;

// how many of each special role per player count; everyone else is a citizen
export const ROLE_TABLE: Record<
    number,
    { mafia: number; doctor: number; detective: number }
> = {
    5: { mafia: 1, doctor: 1, detective: 1 },
    6: { mafia: 1, doctor: 1, detective: 1 },
    7: { mafia: 2, doctor: 1, detective: 1 },
    8: { mafia: 2, doctor: 1, detective: 1 },
};

// timings (shorten these while testing)
export const NIGHT_TURN_MS = 25_000; // a living role's turn ends earlier once they act
// a dead role's turn still runs for a random time, so nobody can tell they're dead
export const DEAD_TURN_MS = { min: 6_000, max: 15_000 };
// after checking, the detective sees "mafia / not mafia" for a moment before dawn
export const DETECTIVE_RESULT_MS = 3_000;
export const DAWN_MS = 4_000; // a pause before the night's result is revealed
export const MORNING_MS = 6_000; // the night's result (and the gunshot)
export const DAY_MS = 120_000; // discussion and voting together
export const VERDICT_MS = 6_000; // the vote's result
export const DUSK_MS = 4_000; // before every night
