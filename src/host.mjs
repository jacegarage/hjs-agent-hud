import { sessionTrees } from './session-trees.mjs';
import { taskView, workspaceStatus, flowStatus } from './branches.mjs';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { constants, statSync } from 'node:fs';
import { access, realpath, readdir, readFile, lstat, writeFile } from 'node:fs/promises';
import { totalmem, freemem } from 'node:os';
import { delimiter, isAbsolute, resolve, join, dirname } from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const MIB = 1024 ** 2;

export async function executable(name, path = process.env.PATH ?? '') {
    const paths = name.includes('/') ? [resolve(name)] : path.split(delimiter).map(dir => resolve(dir || '.', name));
    for (const file of paths) {
        try {
            await access(file, constants.X_OK);
            if (statSync(file).isFile()) return file;
        } catch {
            // Continue through PATH.
        }
    }
}

export async function cmuxExecutable(env = process.env) {
    return await executable('cmux', env.PATH)
        ?? (env.CMUX_BUNDLED_CLI_PATH ? executable(env.CMUX_BUNDLED_CLI_PATH, env.PATH) : undefined);
}

export function parseGitStatus(text, changes) {
    const [head, ...files] = text.split('\0');
    const status = { branch: head.slice(3).replace(/^(No commits yet on |Initial commit on )/, '').split('...')[0] };
    if (!status.branch) return undefined;
    const counts = {};
    for (let i = 0; i < files.length; i += 1) {
        const xy = files[i].slice(0, 2);
        if (xy.length < 2) continue;
        const type = /^(?:AA|DD|.U|U.)$/.test(xy) ? 'U' : xy === '??' ? '?' : xy.includes('D') ? '-' : xy.includes('A') ? '+' : '!';
        counts[type] = (counts[type] ?? 0) + 1;
        if (changes) {
            // One path, one category. In a rename -z lists the destination first.
            const key = type === 'U' ? 'U' : xy === '??' ? '??' :
                ['R','C','D','A','T','M'].find(k=>xy.includes(k)) ?? 'M';
            changes.counts[key] = (changes.counts[key] ?? 0) + 1;
            const names = key === 'U' ? changes.conflicts : changes.names;
            if (names.length < 2) names.push(files[i].slice(3).replace(/\/$/,'').split('/').pop());
        }
        if (/[RC]/.test(xy)) i += 1;
    }
    status.counts = counts;
    return status;
}

export async function gitForProject(cwd, changes) {
    if (!cwd || !isAbsolute(cwd)) return undefined;
    try {
        const { stdout } = await exec('git', ['--no-optional-locks', 'status', '--porcelain=v1', '-z', '--branch'],
            { cwd, timeout: 800, maxBuffer: 4 * MIB });
        return parseGitStatus(stdout, changes);
    } catch {
        return undefined;
    }
}

export function hudKey(id) {
    if (typeof id !== 'string' || !id) return undefined;
    return createHash('sha256').update(id).digest('hex');
}

export function terminalKey(env = process.env) {
    return hudKey(env.HJS_HUD_SESSION || env.CMUX_SURFACE_ID || env.GHOSTTY_SURFACE_ID || env.TERM_SESSION_ID);
}

async function gitDir(cwd, flag) {
    const { stdout } = await exec('git', ['rev-parse', '--path-format=absolute', flag], { cwd, timeout: 800 });
    return stdout.replace(/\n$/, '');
}

// The marker belongs to the linked checkout, so git worktree remove retires it.
export async function bindWorktree(cwd = process.cwd(), key = hudKey(process.env.CODEX_THREAD_ID) || terminalKey()) {
    if (!key || !/^[a-f0-9]{64}$/.test(key)) throw new Error('没有可用的会话标识。');
    const dir = await gitDir(cwd, '--absolute-git-dir');
    if (dirname(dir) !== join(await gitDir(cwd, '--git-common-dir'), 'worktrees')) {
        throw new Error('请在独立 Git 工作树内执行。');
    }
    try {
        await writeFile(join(dir, 'hjs-hud-' + key), '', { flag: 'wx', mode: 0o600 });
    } catch (err) {
        if (err.code !== 'EEXIST') throw err;
    }
}

async function boundRoot(cwd, key) {
    if (!key || !/^[a-f0-9]{64}$/.test(key)) return;
    const dir = join(await gitDir(cwd, '--git-common-dir'), 'worktrees');
    const entries = await readdir(dir, { withFileTypes: true });
    const matches = await Promise.all(entries.filter(e => e.isDirectory()).map(async e => {
        const base = join(dir, e.name);
        try {
            if (!(await lstat(join(base, 'hjs-hud-' + key))).isFile()) return;
            const file = join(base, 'gitdir');
            const stat = await lstat(file);
            if (!stat.isFile() || stat.size > 8192) return;
            return dirname(resolve(base, (await readFile(file, 'utf8')).replace(/\n$/, '')));
        } catch { /* Concurrent removal. */ }
    }));
    const roots = matches.filter(Boolean);
    if (roots.length === 1) return roots[0];
}

// Only run status in the launch directory or a linked root returned by Git.
// Never choose an unrelated checkout by its age or dirty state.
async function sessionStatus({ cwd, id, key = hudKey(id), treeHints = [] }, checkouts) {
    if (!cwd || !isAbsolute(cwd)) return undefined;
    try {
        const { stdout } = await exec('git', ['--no-optional-locks', 'worktree', 'list', '--porcelain', '-z'],
            { cwd, timeout: 800 });
        const all = stdout.split('\0\0').filter(Boolean).map(block => {
            const fields = block.split('\0');
            return {
                root: fields[0].slice('worktree '.length),
                branch: fields.find(s => s.startsWith('branch refs/heads/'))?.slice('branch refs/heads/'.length),
                head: fields.find(s => s.startsWith('HEAD '))?.slice(5),
                detached: fields.includes('detached'),
                stale: fields.some(s => s.startsWith('prunable')),
            };
        });
        checkouts.all = all;
        const trees = all.slice(1).filter(t => !t.stale && t.root && t.head).sort((a, b) => b.root.length - a.root.length);
        if (trees.length) {
            const bound = await boundRoot(cwd, key).catch(() => undefined);
            const paths = [bound, ...treeHints.map(h => h.path), await realpath(cwd)];
            for (const path of paths) {
                if (typeof path !== 'string' || !isAbsolute(path)) continue;
                const dir = resolve(path);
                const tree = trees.find(t => dir === t.root || dir.startsWith(t.root + '/'));
                if (!tree || await realpath(tree.root).catch(() => '') !== tree.root) continue;
                checkouts.changes = {counts:{},names:[],conflicts:[]};
                const status = await gitForProject(tree.root,checkouts.changes);
                if (!status) return undefined;
                return { ...status, worktree: tree.root,
                    branch: tree.detached ? '@' + tree.head.slice(0, 8) : status.branch };
            }
        }
    } catch {
        // No worktree support. Retain the ordinary repository display.
    }
    const status = await gitForProject(cwd);
    if (status) status.worktreeState = checkouts.all ? '未使用 worktree' : '工作树列表读取失败';
    return status;
}

// Approximation of resident app, wired and physically compressed memory.
// Anonymous includes inactive anonymous pages. File cache is not app memory.
export function macMemoryUsed(output, total) {
    const size = Number(output.match(/page size of (\d+) bytes/)?.[1]);
    const pages = new Map([...output.matchAll(/^([^:\n]+):\s+(\d+)\.\s*$/gm)]
        .map(([,key,value])=>[key,Number(value)]));
    const anonymous = pages.get('Anonymous pages');
    const purgeable = pages.get('Pages purgeable');
    const wired = pages.get('Pages wired down');
    const compressed = pages.get('Pages occupied by compressor');
    if (!(size > 0) || ![anonymous,purgeable,wired,compressed].every(Number.isSafeInteger)) return;
    const bytes = (Math.max(0,anonymous-purgeable)+wired+compressed)*size;
    if (bytes > 0 && bytes <= total) return bytes;
}

export async function memoryForHost() {
    const total = totalmem();
    let used;
    if (process.platform === 'darwin') {
        try {
            const { stdout } = await exec('/usr/bin/vm_stat', [], { timeout: 800 });
            used = macMemoryUsed(stdout,total);
        } catch { /* Fall back to the OS free counter if the probe is unavailable. */ }
    }
    used ??= Math.max(0,total-freemem());
    return { used, total, percent: Math.round(100 * used / total) };
}

// Prefer explicit repository settings. A session receipt is a display hint, never proof of integration.
// The launcher and the live reader must agree on which repositories need extra rows.
export async function resolveGitView(cwd, branch) {
    const git = async (...args) => (await exec('git',args,{cwd,timeout:1200,maxBuffer:MIB})).stdout.trimEnd();
    let config;
    try {
        config = await git('config','--local','--get-regexp','^hjs\\.hud(view|prefix)$');
    } catch (error) {
        if (error.code !== 1) return {notice:'Git 配置读取失败'};
        config = '';
    }
    const values = new Map(config.split('\n').map(line=>line.split(/ (.*)/s)));
    const prefix = values.get('hjs.hudprefix');
    const view = values.get('hjs.hudview');
    if (view === 'single') return {};
    if (view === undefined && prefix !== undefined) {
        if (!/^[a-zA-Z0-9_-]+$/.test(prefix || '')) return {notice:'hudPrefix 格式错误'};
        return {dev:prefix+'/dev',main:prefix+'/main',prefix,mirror:'main'};
    }
    if (view === undefined || view === 'auto') {
        const refs = (await git('for-each-ref','--format=%(HEAD)%(refname:strip=2)','refs/heads')).split('\n');
        const heads = new Set(refs.map(line => line.slice(1)));
        const current = branch ?? refs.find(line => line.startsWith('*'))?.slice(1);
        const taskType = /^(feature|fix|docs|sync|release|hotfix)$/;
        const pairs = [];
        for (const dev of heads) {
            if (!/(^|\/)(dev|develop)$/.test(dev)) continue;
            const base = dev.slice(0,dev.lastIndexOf('/')+1);
            if (!view && base.split('/').some(part => taskType.test(part))) continue;
            for (const tail of ['main','master','trunk']) {
                if (heads.has(base+tail)) pairs.push({dev,main:base+tail,prefix:base.slice(0,-1)});
            }
        }
        // A bound task can belong to a different namespace than the launch directory.
        // Select the most specific matching namespace, never guess between equal pairs.
        const matching = pairs.filter(p => p.prefix && current?.startsWith(p.prefix+'/'));
        const longest = matching.reduce((n,p) => Math.max(n,p.prefix.length),0);
        const parts = current?.split('/') ?? [];
        const taskIndex = parts.slice(0,-1).findIndex(part => taskType.test(part));
        const local = matching.length ? matching.filter(p => p.prefix.length === longest)
            : pairs.filter(p => !p.prefix && (taskIndex === 0 || current === p.dev || current === p.main));
        // A known namespace without a complete pair must not borrow another owner's refs.
        const scoped = taskIndex > 0 || (taskIndex < 0 && parts.length > 1 &&
            ['dev','develop','main','master','trunk'].includes(parts.at(-1)));
        const choices = local.length || (scoped && !view) ? local : pairs;
        if (choices.length === 1) {
            const pair = choices[0];
            return pair.prefix && pair.main === pair.prefix+'/main' ? {...pair,mirror:'main'} : pair;
        }
        if (choices.length) return {notice:'多组候选分支'};
        return view ? {notice:'无匹配分支对'} : {};
    }
    const names = view.trim().split(/\s+/);
    if (names.length !== 3 || new Set(names).size !== 3 ||
        names.some((n,i)=> !(i===0 && n==='@') &&
            (!/^[\p{L}\p{N}_][\p{L}\p{N}_.\/-]*$/u.test(n) || /\.\.|\/\.|\/\/|[./]$|\.lock(\/|$)/.test(n)))) {
        return {notice:'hudView 格式错误'};
    }
    const [first,dev,main] = names;
    return {first:first==='@' ? undefined : first,dev,main};
}

async function branchPanel(cwd, key, status, {all:checkouts, changes}, {first,dev,main,prefix,mirror:mirrorName}) {
    const common = await gitDir(cwd, '--git-common-dir');
    const query = async (...args) => (await exec('git', ['--no-optional-locks', ...args],
        { cwd, timeout: 1200, maxBuffer: MIB })).stdout.trimEnd();

    const ref = name => 'refs/heads/' + name;
    const read = async (revision, name, state) => {
        try {
            const [id, time, subject] = (await query('log','-1','--format=%H%x00%ct%x00%s',revision,'--')).split('\0');
            if (!/^[a-f0-9]{40,64}$/.test(id)) throw Error();
            return { id, time: Number(time)*1000, subject, name, state };
        } catch (error) {
            if (error.killed) return {name,state:'读取提交超时'};
            if (!revision.startsWith('refs/heads/')) return {name,state:'回执提交不可读'};
            try { await query('show-ref','--verify','--quiet',revision); }
            catch (e) { if (e.code === 1) return {name,state:'本地无此分支'}; }
            return {name,state:'提交读取失败'};
        }
    };
    const workspace = async name => {
        if (!checkouts) return '工作树列表读取失败';
        const matches = checkouts.filter(t => t.branch === name);
        if (!matches.length) return '—';
        if (matches.length !== 1) return '多目录检出';
        if (matches[0].stale) return '目录登记已失效';
        const root = matches[0].root;
        if (await realpath(root).catch(()=>null) !== root) return '目录不可访问';
        const info = status.branch === name ? status : await gitForProject(root);
        return info?.branch === name ? workspaceStatus(info) : '目录状态读取失败';
    };
    const matchesTask = name => ![dev,main].includes(name) && (!first || name === first) &&
        (!prefix || name.startsWith(prefix+'/'));
    const active = status.worktree && matchesTask(status.branch) && !status.branch.startsWith('@');
    let saved;
    if (!active && !first && !status.worktree && /^[a-f0-9]{64}$/.test(key)) {
        try {
            const file = join(common, 'hjs-hud-last-' + key);
            const stat = await lstat(file);
            if (stat.isFile() && stat.size < 2048) {
                const item = JSON.parse(await readFile(file,'utf8'));
                if (typeof item.branch === 'string' && matchesTask(item.branch) &&
                    ![dev,main].includes(item.branch) && typeof item.head === 'string' &&
                    /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(item.head)) saved = item;
            }
        } catch { /* No completed task for this session. */ }
    }
    const cachedHead = async name => {
        try { return await query('show-ref','--verify','--hash','refs/remotes/origin/'+name); }
        catch (error) {
            if (error.killed) return false;
            try { await query('show-ref','--verify','--quiet','refs/remotes/origin/'+name); }
            catch (e) { if (e.code === 1) return null; }
            return false;
        }
    };
    const [task, development, stable, devState, mainState, remote, mirror] = await Promise.all([
        active ? read(ref(status.branch),status.branch,workspaceStatus(status)) :
            first ? read(ref(first),first,await workspace(first)) : saved ? read(saved.head,saved.branch,'已回收') : undefined,
        read(ref(dev),dev,''), read(ref(main),main,''),
        workspace(dev), workspace(main),
        cachedHead(main),
        mirrorName ? cachedHead(mirrorName) : undefined,
    ]);
    if (development.id) development.state = devState;
    if (stable.id) stable.state = mainState;
    const compare = async (left,right,phase) => {
        if (!left?.id || !right?.id) return '缺少提交，无法比较';
        try {
            const [a,b] = (await query('rev-list','--left-right','--count',left.id+'...'+right.id)).split(/\s+/).map(Number);
            return flowStatus(phase, a, b, Boolean(saved));
        } catch { return '提交比较失败'; }
    };
    const cachedFlow = (id, missing) => {
        if (id === false) return '缓存读取失败';
        if (!id) return missing;
        return id === stable.id ? '= 同步' : compare(stable,{id},'远端');
    };
    const primary = cachedFlow(remote,mirror ? '缺主线远端记录' : '无远端记录');
    const [back, publish, cache, mirrorCache] = await Promise.all([
        task ? compare(task,development,'交回') : '—',
        compare(development,stable,'交付'),
        primary,
        mirror && mirror === remote ? primary : mirrorName ? cachedFlow(mirror,'缺镜像记录') : undefined,
    ]);
    const current = active ? {...(task.id ? taskView(task,development,changes) : task), linked:true} :
        saved && task?.id === saved.head ? {...task, reclaimed:true} : task;
    const worktreeState = status.worktree ? '独立 worktree' : status.worktreeState;
    return {task:current, development, stable, back, publish, cache, mirrorCache, worktreeState};
}

export async function gitForSession(options) {
    const checkouts = {};
    const status = await sessionStatus(options, checkouts);
    if (!status) return status;
    const key = options.key ?? hudKey(options.id);
    const trees = await sessionTrees(key, options.cwd, status, {gitDir,gitForProject}).catch(()=>undefined);
    if (trees) status.trees = trees;
    try {
        const view = await resolveGitView(options.cwd, status.branch);
        if (view.notice) return {...status,notice:view.notice};
        if (!view.main) return status;
        const panel = await branchPanel(options.cwd, options.key ?? hudKey(options.id), status, checkouts, view);
        return {...status, panel};
    } catch { return {...status,notice:'分支视图读取失败'}; }
}
