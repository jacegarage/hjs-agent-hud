import {lstat, readFile, readlink, readdir, realpath} from 'node:fs/promises';
import {homedir} from 'node:os';
import {basename, dirname, isAbsolute, join, resolve} from 'node:path';

async function smallFile(path) {
    const stat = await lstat(path);
    if (!stat.isFile() || stat.size > 16384) throw new Error('登记不可读');
    return (await readFile(path,'utf8')).replace(/\n$/, '');
}

// The private index is only a hint. Verify the session, Git's two links and
// common directory before invoking Git anywhere outside the launch checkout.
async function registration(gd, key) {
    if (!isAbsolute(gd) || basename(dirname(gd)) !== 'worktrees' || await realpath(gd) !== gd) return;
    if (!(await lstat(join(gd,'hjs-hud-'+key))).isFile()) return;
    const task = JSON.parse(await smallFile(join(gd,'hjs-task.json')));
    if (task.owner !== key || !isAbsolute(task.repo)) return;
    const common = dirname(dirname(gd));
    if (resolve(gd,await smallFile(join(gd,'commondir'))) !== common) return;
    const dot = resolve(gd,await smallFile(join(gd,'gitdir')));
    const root = dirname(dot);
    const entry = {common,root,name:basename(task.repo),task};
    try {
        if (basename(dot) !== '.git') return {...entry,invalid:true};
        const link = await smallFile(dot);
        if (!link.startsWith('gitdir: ') ||
            resolve(root,link.slice(8)) !== gd || await realpath(root) !== root) return {...entry,invalid:true};
        return entry;
    } catch { return {...entry,invalid:true}; }
}

export async function sessionTrees(key, cwd, current, {gitDir,gitForProject}) {
    if (!/^[a-f0-9]{64}$/.test(key)) return;
    const folder = join(homedir(),'.cache','hjs-agent-hud','worktrees',key);
    let files;
    try {
        const stat = await lstat(folder);
        if (!stat.isDirectory() || stat.mode & 0o077 || stat.uid !== process.getuid()) return;
        files = await readdir(folder);
    } catch { return; }
    if (!files.length) return;
    const dirs = new Set(await Promise.all(files.filter(f=>/^[a-f0-9]{64}$/.test(f))
        .map(f=>readlink(join(folder,f)).catch(()=>undefined))));
    const registrations = (await Promise.all([...dirs].filter(Boolean).map(gd=>
        registration(gd,key).catch(()=>undefined)))).filter(Boolean);
    const entries = [...new Map(registrations.map(e=>[JSON.stringify([e.common,e.root]),e])).values()];
    if (!entries.length || (entries.length===1 && entries[0].root===current.worktree)) return;
    const here = await gitDir(cwd,'--git-common-dir');
    const others = new Set(entries.map(e=>e.common));
    others.delete(here);
    if (!others.size && entries.length===1 && !entries[0].invalid) return;
    const items = await Promise.all(entries.map(async ({root,name,task,invalid})=>{
        const status = invalid ? undefined :
            (root===current.worktree ? current : await gitForProject(root));
        if (!status) return {name,error:'目录失效或不可读'};
        const {branch,counts} = status;
        let phase = '未交回';
        if (task.returned || task.archived) {
            const head = await gitDir(root,'HEAD').catch(()=>undefined);
            if (!head) phase = '提交不可读';
            else if (head===task.returned) phase = '已交回';
            else if (head===task.archived) phase = '已归档';
        }
        return {name,branch,phase,changed:Object.values(counts).reduce((a,b)=>a+b,0),conflicts:counts.U||0};
    }));
    items.sort((a,b)=>(b.conflicts||0)-(a.conflicts||0) || Number(!!b.error)-Number(!!a.error));
    return {others:others.size,items};
}
