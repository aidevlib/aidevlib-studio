import fs from "node:fs";
import path from "node:path";
import { runProcess } from "@aidevlib/process-host";
import type { RuntimeContext } from "@aidevlib/runtime-context";

export interface WorktreeEntry {
  path: string;
  head: string;
  branch: string | null;
  detached: boolean;
  bare: boolean;
  locked: boolean;
  prunable: boolean;
  isMain: boolean;
}

export interface WorktreeStatus {
  path: string;
  branch: string | null;
  dirty: boolean;
  staged: number;
  modified: number;
  untracked: number;
  ahead: number;
  behind: number;
}

export interface CreateWorktreeOptions {
  repoPath: string;
  branchName: string;
  baseRef?: string;
  /** Explicit destination path. If omitted, placed under `context.getProjectWorktreesDir(projectKey)`. */
  targetPath?: string;
  context?: RuntimeContext;
  projectKey?: string;
  /** Reuse existing branch instead of `-b` if it already exists. */
  reuseExistingBranch?: boolean;
  timeoutMs?: number;
}

export interface CreateWorktreeResult {
  worktreePath: string;
  branchName: string;
  baseRef: string;
  reused: boolean;
}

export interface RemoveWorktreeOptions {
  repoPath: string;
  worktreePath: string;
  force?: boolean;
  deleteBranch?: boolean;
  branchName?: string;
  timeoutMs?: number;
}

function windowsLongPathGitArgs(): string[] {
  return process.platform === "win32" ? ["-c", "core.longpaths=true"] : [];
}

async function execGit(
  cwd: string,
  args: string[],
  timeoutMs = 30_000
): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  const result = await runProcess({
    program: "git",
    args: [...windowsLongPathGitArgs(), ...args],
    cwd,
    timeoutMs,
    maxOutputBytes: 4 * 1024 * 1024,
  });
  return {
    stdout: result.stdout,
    stderr: result.stderr,
    exitCode: result.code ?? (result.timedOut ? 124 : 1),
  };
}

async function execGitOrThrow(cwd: string, args: string[], timeoutMs = 30_000): Promise<string> {
  const res = await execGit(cwd, args, timeoutMs);
  if (res.exitCode !== 0) {
    throw new Error(
      `git ${args.join(" ")} failed (exit ${res.exitCode}): ${(res.stderr || res.stdout).trim()}`
    );
  }
  return res.stdout;
}

async function refExists(repoPath: string, ref: string): Promise<boolean> {
  const res = await execGit(repoPath, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], 10_000);
  return res.exitCode === 0;
}

export async function resolveBaseRef(repoPath: string, preferred?: string): Promise<string> {
  const candidates = preferred
    ? [preferred, `refs/heads/${preferred}`, `refs/remotes/origin/${preferred}`]
    : ["HEAD", "refs/heads/main", "refs/heads/master", "refs/remotes/origin/main", "refs/remotes/origin/master"];

  for (const ref of candidates) {
    if (await refExists(repoPath, ref)) return ref;
  }
  return "HEAD";
}

function sanitizeBranchDir(branchName: string): string {
  return branchName
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 72) || "worktree";
}

export function parseWorktreeListPorcelain(raw: string): WorktreeEntry[] {
  const blocks = raw
    .replace(/\r\n/g, "\n")
    .split(/\n{2,}/)
    .map((b) => b.trim())
    .filter(Boolean);

  return blocks.map((block, index) => {
    let wtPath = "";
    let head = "";
    let branch: string | null = null;
    let detached = false;
    let bare = false;
    let locked = false;
    let prunable = false;

    for (const line of block.split("\n")) {
      if (line.startsWith("worktree ")) wtPath = line.slice("worktree ".length).trim();
      else if (line.startsWith("HEAD ")) head = line.slice("HEAD ".length).trim();
      else if (line.startsWith("branch ")) {
        const fullRef = line.slice("branch ".length).trim();
        branch = fullRef.replace(/^refs\/heads\//, "");
      } else if (line === "detached") detached = true;
      else if (line === "bare") bare = true;
      else if (line === "locked" || line.startsWith("locked ")) locked = true;
      else if (line === "prunable" || line.startsWith("prunable ")) prunable = true;
    }

    return {
      path: wtPath,
      head,
      branch,
      detached,
      bare,
      locked,
      prunable,
      isMain: index === 0,
    };
  });
}

export async function listWorktrees(repoPath: string): Promise<WorktreeEntry[]> {
  const out = await execGitOrThrow(repoPath, ["worktree", "list", "--porcelain"]);
  return parseWorktreeListPorcelain(out);
}

export async function createWorktree(options: CreateWorktreeOptions): Promise<CreateWorktreeResult> {
  const { repoPath, branchName, timeoutMs = 60_000 } = options;

  const existing = await listWorktrees(repoPath);
  const alreadyCheckedOut = existing.find((wt) => wt.branch === branchName && fs.existsSync(wt.path));
  if (alreadyCheckedOut) {
    return {
      worktreePath: alreadyCheckedOut.path,
      branchName,
      baseRef: options.baseRef ?? "HEAD",
      reused: true,
    };
  }

  let targetPath = options.targetPath;
  if (!targetPath) {
    if (!options.context) {
      throw new Error("createWorktree requires either `targetPath` or `context`");
    }
    const projectKey = options.projectKey ?? path.basename(path.resolve(repoPath));
    const baseDir = options.context.getProjectWorktreesDir(projectKey);
    fs.mkdirSync(baseDir, { recursive: true });
    targetPath = path.join(baseDir, sanitizeBranchDir(branchName));
  } else {
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  }

  const branchAlreadyExists = await refExists(repoPath, `refs/heads/${branchName}`);
  const effectiveBase = await resolveBaseRef(repoPath, options.baseRef);

  if (branchAlreadyExists && options.reuseExistingBranch !== false) {
    await execGitOrThrow(repoPath, ["worktree", "add", targetPath, branchName], timeoutMs);
  } else {
    await execGitOrThrow(
      repoPath,
      ["worktree", "add", "-b", branchName, targetPath, effectiveBase],
      timeoutMs
    );
  }

  return {
    worktreePath: path.resolve(targetPath),
    branchName,
    baseRef: effectiveBase,
    reused: false,
  };
}

export async function getWorktreeStatus(worktreePath: string): Promise<WorktreeStatus> {
  const out = await execGitOrThrow(worktreePath, ["status", "--porcelain=v2", "--branch"]);
  let branch: string | null = null;
  let staged = 0;
  let modified = 0;
  let untracked = 0;
  let ahead = 0;
  let behind = 0;

  for (const line of out.replace(/\r\n/g, "\n").split("\n")) {
    if (line.startsWith("# branch.head ")) {
      const val = line.slice("# branch.head ".length).trim();
      branch = val === "(detached)" ? null : val;
    } else if (line.startsWith("# branch.ab ")) {
      const m = line.match(/\+(\d+)\s+-(\d+)/);
      if (m) {
        ahead = Number(m[1]);
        behind = Number(m[2]);
      }
    } else if (line.startsWith("1 ") || line.startsWith("2 ") || line.startsWith("u ")) {
      const xy = line.slice(2, 4);
      if (xy[0] && xy[0] !== ".") staged += 1;
      if (xy[1] && xy[1] !== ".") modified += 1;
    } else if (line.startsWith("? ")) {
      untracked += 1;
    }
  }

  return {
    path: worktreePath,
    branch,
    dirty: staged > 0 || modified > 0 || untracked > 0,
    staged,
    modified,
    untracked,
    ahead,
    behind,
  };
}

export async function getWorktreeDiffSummary(worktreePath: string, baseRef = "HEAD"): Promise<string> {
  const res = await execGit(worktreePath, ["diff", "--stat", baseRef], 15_000);
  return res.stdout.trim();
}

export async function removeWorktree(options: RemoveWorktreeOptions): Promise<void> {
  const { repoPath, worktreePath, force = false, deleteBranch = false, timeoutMs = 30_000 } = options;

  if (!force && fs.existsSync(worktreePath)) {
    const status = await getWorktreeStatus(worktreePath);
    if (status.dirty) {
      throw new Error(
        `Refusing to remove dirty worktree (${worktreePath}): ${status.staged} staged, ${status.modified} modified, ${status.untracked} untracked. Pass force: true to override.`
      );
    }
  }

  const args = ["worktree", "remove"];
  if (force) args.push("--force");
  args.push(worktreePath);

  await execGitOrThrow(repoPath, args, timeoutMs);
  await execGit(repoPath, ["worktree", "prune"], 10_000);

  if (deleteBranch && options.branchName) {
    await execGit(repoPath, ["branch", force ? "-D" : "-d", options.branchName], 10_000);
  }
}
