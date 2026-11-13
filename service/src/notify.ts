export type Notifier = (title: string, body: string) => void;

const esc = (s: string): string => s.replaceAll("\\", "\\\\").replaceAll('"', '\\"');

export const notifyCommand = (title: string, body: string): string[] => [
  "osascript",
  "-e",
  `display notification "${esc(body)}" with title "${esc(title)}"`,
];

const spawn = (cmd: string[]): void => {
  const r = Bun.spawnSync(cmd, { timeout: 5000 });
  if (r.exitedDueToTimeout) throw new Error("osascript timed out after 5s");
  if (r.exitCode !== 0) throw new Error(`osascript exited ${r.exitCode}`);
};

export function macNotifier(
  run: (cmd: string[]) => void = spawn,
  log: (m: string) => void = console.error,
): Notifier {
  return (title, body) => {
    try {
      run(notifyCommand(title, body));
    } catch (e) {
      log(`notify failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  };
}
