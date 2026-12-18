export const say = (message: string, extra: Record<string, unknown> = {}) => console.log(JSON.stringify({ level: 'info', service: 'gateway', message, ...extra }));
