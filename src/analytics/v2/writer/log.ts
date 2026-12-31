/** One line per message on stdout/stderr; the writer does not load Nest. */
function line(level: string, message: string): string {
  return `${new Date().toISOString()} ${level} analytics-writer ${message}`;
}

export const log = {
  info: (message: string) => console.log(line('INFO', message)),
  warn: (message: string) => console.warn(line('WARN', message)),
  error: (message: string) => console.error(line('ERROR', message)),
};
