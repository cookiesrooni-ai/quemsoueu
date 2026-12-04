import "server-only";

export const PLAYER_COOKIE_PREFIX = "qse_";
export const playerCookieName = (participantId: string) => `${PLAYER_COOKIE_PREFIX}${participantId}`;
export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
