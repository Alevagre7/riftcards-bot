export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

const LOG_PRIORITY: Readonly<Record<LogLevel, number>> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

let currentLevel: LogLevel = 'info';

export function setLogLevel(level: LogLevel): void {
  currentLevel = level;
}

export function getLogLevel(): LogLevel {
  return currentLevel;
}

function shouldLog(level: LogLevel): boolean {
  return LOG_PRIORITY[level] >= LOG_PRIORITY[currentLevel];
}

function emit(level: LogLevel, message: string, meta?: Record<string, unknown>): void {
  if (!shouldLog(level)) return;
  const sink = level === 'error'
    ? console.error
    : level === 'warn'
      ? console.warn
      : level === 'debug'
        ? console.debug
        : console.log;
  if (meta !== undefined) {
    sink(message, meta);
  } else {
    sink(message);
  }
}

export const logger = {
  debug: (message: string, meta?: Record<string, unknown>): void => emit('debug', message, meta),
  info: (message: string, meta?: Record<string, unknown>): void => emit('info', message, meta),
  warn: (message: string, meta?: Record<string, unknown>): void => emit('warn', message, meta),
  error: (message: string, meta?: Record<string, unknown>): void => emit('error', message, meta),
};
