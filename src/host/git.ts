import { execFile, spawn } from 'node:child_process';
import { mkdir, realpath } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import type { VerificationResult } from '../shared/contracts.js';
import { childEnvironment } from './driver.js';

type CommandResult = { stdout: string; stderr: string; exitCode: number | null };
export type IntegrationProposal = {
  previousSha: string;
  candidateSha: string;
  verification: VerificationResult;
};

export class IntegrationError extends Error {
  constructor(message: string, readonly verification?: VerificationResult) {
    super(message);
    this.name = 'IntegrationError';
  }
}

const gitEnvironment: NodeJS.ProcessEnv = { ...childEnvironment(), GIT_TERMINAL_PROMPT: '0' };
for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR']) {
  delete gitEnvironment[name];
}

function execute(
  executable: string,
  args: string[],
  cwd: string,
): Promise<CommandResult> {
  return new Promise((resolveResult, reject) => {
    execFile(executable, args, {
      cwd,
      encoding: 'utf8',
      env: gitEnvironment,
      maxBuffer: 8 * 1024 * 1024,
      timeout: 60_000,
    }, (error, stdout, stderr) => {
      if (!error) {
        resolveResult({ stdout, stderr, exitCode: 0 });
      } else if (typeof error.code === 'number') {
        resolveResult({ stdout, stderr: stderr || error.message, exitCode: error.code });
      } else {
        reject(error);
      }
    });
  });
}

function gitResult(cwd: string, args: string[]): Promise<CommandResult> {
  return execute('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', ...args], cwd);
}

async function git(cwd: string, args: string[]): Promise<string> {
  const result = await gitResult(cwd, args);
  if (result.exitCode !== 0) throw new Error(result.stderr.trim() || `git ${args[0]} failed`);
  return result.stdout.trim();
}

export function candidateBranch(runId: string): string {
  return `necromancer/${runId}`;
}

function candidateRef(runId: string): string {
  return `refs/heads/${candidateBranch(runId)}`;
}

export async function repositoryRoot(path: string): Promise<string> {
  const rootResult = await gitResult(await realpath(path), ['rev-parse', '--show-toplevel']);
  if (rootResult.exitCode !== 0) {
    throw new Error('没有找到可用的 Git 工作区。请选择本地 Git 仓库中的文件夹。', {
      cause: rootResult.stderr.trim(),
    });
  }
  const root = await realpath(rootResult.stdout.trim());
  const head = await gitResult(root, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']);
  if (head.exitCode === 0) return root;

  const branch = await gitResult(root, ['symbolic-ref', '--quiet', 'HEAD']);
  if (branch.exitCode === 0) {
    const ref = await gitResult(root, ['show-ref', '--verify', '--quiet', '--', branch.stdout.trim()]);
    if (ref.exitCode === 1) {
      throw new Error('当前分支还没有提交。请先创建首个 Git 提交，再重新添加仓库。');
    }
  }
  throw new Error('无法读取当前 Git 提交。请检查仓库，或切换到已有提交的分支后重试。', {
    cause: head.stderr.trim(),
  });
}

export function readHead(path: string): Promise<string> {
  return git(path, ['rev-parse', '--verify', 'HEAD^{commit}']);
}

export async function readCandidate(path: string, runId: string): Promise<string | undefined> {
  const result = await gitResult(path, ['rev-parse', '--verify', candidateRef(runId)]);
  return result.exitCode === 0 ? result.stdout.trim() : undefined;
}

export async function startCandidate(path: string, runId: string, baseSha: string): Promise<void> {
  const existing = await readCandidate(path, runId);
  if (existing) {
    if (existing === baseSha) return;
    throw new Error(`Candidate ${candidateBranch(runId)} already points to another commit`);
  }
  await git(path, ['update-ref', candidateRef(runId), baseSha, '0'.repeat(baseSha.length)]);
}

export async function createWorktree(repo: string, path: string, baseSha: string): Promise<void> {
  let existing: string | undefined;
  try {
    existing = await realpath(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  if (existing) {
    const [actual, commonDir, repoCommonDir] = await Promise.all([
      git(existing, ['rev-parse', '--show-toplevel']),
      git(existing, ['rev-parse', '--path-format=absolute', '--git-common-dir']),
      git(repo, ['rev-parse', '--path-format=absolute', '--git-common-dir']),
    ]);
    if (await realpath(actual) === existing && await realpath(commonDir) === await realpath(repoCommonDir)) return;
    throw new Error(`Managed worktree path ${path} already exists`);
  }
  await mkdir(dirname(path), { recursive: true });
  await git(repo, ['worktree', 'add', '--detach', resolve(path), baseSha]);
}

function managedGitIdentity(args: string[]): string[] {
  return ['-c', 'user.name=Necromancer', '-c', 'user.email=necromancer@localhost', ...args];
}

export async function snapshotWorktree(cwd: string, baseSha: string, id: string, title: string): Promise<string> {
  await git(cwd, ['add', '--all']);
  const [tree, baseTree] = await Promise.all([
    git(cwd, ['write-tree']),
    git(cwd, ['rev-parse', '--verify', `${baseSha}^{tree}`]),
  ]);
  if (tree === baseTree) return baseSha;
  const artifact = await git(cwd, managedGitIdentity(['commit-tree', tree, '-p', baseSha, '-m', title]));
  await git(cwd, ['update-ref', `refs/necromancer/artifacts/${id}`, artifact]);
  return artifact;
}

export async function readDiff(cwd: string, baseSha: string, sha: string): Promise<string> {
  const result = await gitResult(cwd, ['diff', '--no-ext-diff', '--no-textconv', '--find-renames', baseSha, sha, '--']);
  if (result.exitCode !== 0) throw new Error(result.stderr.trim() || 'Could not read candidate diff');
  return result.stdout;
}

export async function readChangedFiles(cwd: string, baseSha: string, sha: string): Promise<string[]> {
  const result = await gitResult(cwd, ['diff', '--name-only', '-z', baseSha, sha, '--']);
  if (result.exitCode !== 0) throw new Error(result.stderr.trim() || 'Could not read candidate files');
  return result.stdout.split('\0').filter(Boolean);
}

export async function runVerification(cwd: string, command: string, signal?: AbortSignal): Promise<VerificationResult> {
  if (!command.trim()) return { status: 'unconfigured', command: '', stdout: '', stderr: '' };
  if (signal?.aborted) throw new Error('Test execution was interrupted');
  return new Promise(resolveResult => {
    const child = spawn('/bin/sh', ['-c', command], { cwd, env: gitEnvironment, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let stopReason: string | undefined;
    function stop(reason: string): void {
      if (!child.pid || stopReason) return;
      stopReason = reason;
      try { process.kill(-child.pid, 'SIGKILL'); } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH') child.kill('SIGKILL');
      }
    }
    const onAbort = () => stop('Test execution was interrupted');
    const timer = setTimeout(() => stop('Test execution exceeded two minutes'), 120_000);
    signal?.addEventListener('abort', onAbort, { once: true });
    if (signal?.aborted) onAbort();
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => { stdout = (stdout + chunk).slice(-40_000); });
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr = (stderr + chunk).slice(-40_000); });
    child.once('error', (error: Error) => { stderr = [stderr, error.message].filter(Boolean).join('\n'); });
    child.once('close', (code: number | null) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      resolveResult({ status: code === 0 && !stopReason ? 'passed' : 'failed', command, stdout,
        stderr: [stderr, stopReason].filter(Boolean).join('\n'), exitCode: code ?? undefined });
    });
  });
}

export async function integrate(options: {
  repo: string;
  worktree: string;
  runId: string;
  taskBase: string;
  artifactSha: string;
  title: string;
  verification: string;
  beforeAdvance: (proposal: IntegrationProposal) => void;
  signal?: AbortSignal;
}): Promise<IntegrationProposal> {
  const { repo, worktree, runId, taskBase, artifactSha, title, verification: command, beforeAdvance, signal } = options;
  const previousSha = await readCandidate(repo, runId);
  if (!previousSha) throw new IntegrationError('Candidate branch is missing');
  await createWorktree(repo, worktree, previousSha);
  if (await readHead(worktree) !== previousSha) throw new IntegrationError('Candidate worktree is out of date');
  if (artifactSha !== taskBase) {
    try {
      await git(worktree, ['cherry-pick', '--no-commit', artifactSha]);
    } catch (error) {
      throw new IntegrationError(`Candidate integration stopped: ${(error as Error).message}`);
    }
    const staged = await git(worktree, ['diff', '--cached', '--name-only', '--']);
    if (staged) await git(worktree, managedGitIdentity(['commit', '-m', title]));
  }
  const candidateSha = await readHead(worktree);
  const verification = await runVerification(worktree, command, signal);
  if (verification.status === 'failed') throw new IntegrationError('Project verification failed', verification);
  const trackedChanges = await git(worktree, ['status', '--porcelain', '--untracked-files=no']);
  if (trackedChanges || await readHead(worktree) !== candidateSha) {
    throw new IntegrationError('A project test changed the candidate worktree or commit', verification);
  }
  if (signal?.aborted) throw new IntegrationError('Candidate integration was interrupted', verification);
  const proposal = { previousSha, candidateSha, verification };
  beforeAdvance(proposal);
  if (candidateSha !== previousSha) {
    const checkedOut = await git(repo, ['worktree', 'list', '--porcelain']);
    if (checkedOut.split('\n').includes(`branch ${candidateRef(runId)}`)) {
      throw new IntegrationError('Candidate branch is checked out in a worktree', verification);
    }
    if (signal?.aborted) throw new IntegrationError('Candidate integration was interrupted', verification);
    await git(repo, ['update-ref', candidateRef(runId), candidateSha, previousSha]);
  }
  return proposal;
}
