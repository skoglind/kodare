export const flush = (): Promise<unknown> => new Promise((r) => setTimeout(r, 0));
