export type Role = 'mafia' | 'doctor' | 'detective' | 'citizen';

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
