const PLAN_TOOLS = new Set(["EnterPlanMode", "ExitPlanMode"]);
const EDIT_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);

const RULES: Array<(tools: string[], prompt: string) => string | null> = [
  (t) => (t.some((n) => PLAN_TOOLS.has(n)) ? "planning" : null),
  (_, p) => (/\breview\b/.test(p) ? "review" : null),
  (_, p) => (/\b(git|commit|push|rebase|merge|worktree)\b/.test(p) ? "git" : null),
  (t) => (t.some((n) => EDIT_TOOLS.has(n) || n.startsWith("mcp__serena__")) ? "coding" : null),
  (t) => (t.length > 0 ? "research" : null),
];

export function workKind(toolNames: string[], firstPrompt: string | null): string {
  const prompt = (firstPrompt ?? "").toLowerCase();
  for (const rule of RULES) {
    const kind = rule(toolNames, prompt);
    if (kind) return kind;
  }
  return "background";
}
