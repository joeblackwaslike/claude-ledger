import type { OutputPiece } from "../../src/startup/output";

/** Joins a scope and label into the key that identifies one counted piece. */
export const keyOf = (scope: string, label: string) => `${scope}\u0000${label}`;

/** Returns a piece's scope: its listing kind for source rows, else its group. */
export const scopeOf = (p: OutputPiece) => p.listing ?? p.group;
