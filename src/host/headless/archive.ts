/** @xvdp
 * Files of a commit in a folder: `git archive --format=tar <commit> | tar -x -C <folder>`. No worktree, no change to
 * the repository. Submodule contents: absent.
 */
import { spawn } from 'node:child_process';

/** Writes the files of commit `sha` of repository `repo` into `dir`. */
export function exportCommit(repo: string, sha: string, dir: string): Promise<void> {
    return new Promise((res, rej) => {
        const archive = spawn('git', ['archive', '--format=tar', sha], { cwd: repo, stdio: ['ignore', 'pipe', 'ignore'] });
        const tar = spawn('tar', ['-x', '-C', dir], { stdio: ['pipe', 'ignore', 'ignore'] });
        archive.stdout.pipe(tar.stdin);
        archive.on('error', rej);
        tar.on('error', rej);
        archive.on('exit', (code) => { if (code) rej(new Error(`git archive ${sha.slice(0, 7)}: exit ${code}`)); });
        tar.on('exit', (code) => (code === 0 ? res() : rej(new Error(`git archive ${sha.slice(0, 7)}: tar exit ${code}`))));
    });
}
