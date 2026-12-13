// Shared client state.
export const S = { user: null, perms: [], D: {}, settings: null };
export const can = (p) => S.perms.includes(p);
export const D = S.D;
