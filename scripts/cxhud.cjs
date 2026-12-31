#!/usr/bin/env node
// HJS Agent HUD — Codex plugin command
// This file is also the standalone command installed in the user's bin directory.
const fs = require('node:fs');
const { homedir } = require('node:os');
const { join, dirname, delimiter, resolve } = require('node:path');
const { pathToFileURL } = require('node:url');
const { execFileSync } = require('node:child_process');
const { createHash, randomUUID } = require('node:crypto');

const name = 'hjs-agent-hud';
const market = 'jacegarage';
const selector = name + '@' + market;
const source = market + '/' + name;
const home = resolve(process.env.CODEX_HOME || join(homedir(), '.codex'));
const root = join(home, 'plugins', 'cache', market, name);
const target = join(homedir(), '.local', 'bin', 'cxhud');
const prefix = '#!/usr/bin/env node\n// HJS Agent HUD — Codex plugin command\n';
const digest = text => createHash('sha256').update(text).digest('hex');
const read = file => fs.readFileSync(file, 'utf8');
const hint = '请在 HUD 项目根目录运行 node scripts/cxhud.cjs install。';

function plugin() {
    const versions = fs.readdirSync(root, { withFileTypes: true })
        .filter(d => d.isDirectory() && /^\d+\.\d+\.\d+$/.test(d.name))
        .map(d => d.name).sort((a, b) => b.localeCompare(a, 'en', { numeric: true }));
    if (!versions.length) throw Error('没有找到正式版插件。');
    const dir = join(root, versions[0]);
    const manifest = JSON.parse(read(join(dir, '.codex-plugin', 'plugin.json')));
    if (manifest.name !== name || manifest.version !== versions[0]) throw Error('插件清单与安装目录不符。');
    const entry = join(dir, 'bin', 'cxhud.mjs');
    fs.accessSync(entry, fs.constants.R_OK);
    return { dir, entry, version: manifest.version };
}

function codex(args, capture = false) {
    return execFileSync('codex', ['plugin', ...args], {
        encoding: 'utf8', stdio: capture ? ['ignore', 'pipe', 'inherit'] : 'inherit',
    });
}

function marketplace() {
    const list = JSON.parse(codex(['marketplace', 'list', '--json'], true)).marketplaces;
    const matches = list.filter(item => item.name === market);
    if (!matches.length) return null;
    const info = matches[0].marketplaceSource;
    if (matches.length !== 1 || info?.sourceType !== 'git' ||
        !['https://github.com/' + source, 'https://github.com/' + source + '.git',
          'git@github.com:' + source + '.git', source].includes(info.source)) {
        throw Error('同名市场来源不匹配，请用 codex plugin marketplace list 检查。');
    }
    return matches[0].root;
}

// The checksum covers the installed file, excluding the final ownership line.
function managedText(file) {
    const body = read(file).replace(/\n\/\/ cxhud-sha256: [a-f0-9]{64}\n$/, '');
    if (!body.startsWith(prefix)) throw Error('无法识别项目启动脚本。');
    return body + '\n// cxhud-sha256: ' + digest(body) + '\n';
}

function inspectTarget() {
    const stat = fs.lstatSync(target, { throwIfNoEntry: false });
    if (!stat) return null;
    if (stat.isFile()) {
        const text = read(target);
        if (text.startsWith(prefix) && text === managedText(target)) return text;
    }
    throw Error(target + ' 是其他安装或已被修改。请先备份并移走，未覆盖该文件。');
}

function installFile(text, previous) {
    const tmp = target + '.' + randomUUID();
    try {
        fs.writeFileSync(tmp, text, { flag: 'wx', mode: 0o755 });
        if (inspectTarget() !== previous) throw Error('入口已变化，请重新检查。');
        if (previous === null) fs.linkSync(tmp, target);
        else fs.renameSync(tmp, target);
    } finally {
        fs.rmSync(tmp, { force: true });
    }
}

function manage(action) {
    const existing = action === 'install' && process.argv.length === 4 && process.argv[3] === '--existing';
    if (!existing && process.argv.length !== 3) throw Error('用法：cxhud install [--existing] | update | uninstall');
    const previous = inspectTarget();
    if (action === 'uninstall') {
        if (!previous) throw Error('本账户没有受管入口，未卸载插件。');
        if (!marketplace()) throw Error('未找到对应市场，请检查 CODEX_HOME。');
        codex(['remove', selector]);
        if (inspectTarget() !== previous) throw Error('插件已移除，入口已变化，保留现场。');
        fs.unlinkSync(target);
        console.log('已卸载 Codex HUD 和终端入口，保留市场、主题及其他宿主。');
        return;
    }
    if (action === 'update' && !previous) throw Error('请先安装终端入口。');
    fs.mkdirSync(dirname(target), { recursive: true });
    const local = managedText(__filename);
    let directory = marketplace();
    if (existing && !directory) throw Error('未找到已登记的市场。');
    if (!directory) {
        codex(['marketplace', 'add', source]);
        directory = marketplace();
        if (!directory) throw Error('市场未登记。');
    } else if (!existing) {
        codex(['marketplace', 'upgrade', market]);
    }
    const expected = JSON.parse(read(join(directory, '.codex-plugin', 'plugin.json')));
    if (expected.name !== name || !/^\d+\.\d+\.\d+$/.test(expected.version)) throw Error('市场清单不是正式版。');
    if (!existing) codex(['add', selector]);
    const { dir, entry, version } = plugin();
    if (version !== expected.version) throw Error('插件缓存版本与市场不符，请检查 CODEX_HOME 和旧缓存。');
    const actual = execFileSync(process.execPath, [entry, '--version'], { encoding: 'utf8' }).trim();
    if (actual !== version) throw Error('程序版本与插件清单不符。');
    const bundled = join(dir, 'scripts', 'cxhud.cjs');
    const text = action === 'update' && fs.existsSync(bundled) ? managedText(bundled) : local;
    installFile(text, previous);
    console.log('Codex HUD ' + version + ' · ' + target);
    const paths = (process.env.PATH || '').split(delimiter);
    if (!paths.includes(dirname(target))) console.warn('请将 ~/.local/bin 加入 PATH，当前可运行 ' + target);
}

async function main() {
    if (Number(process.versions.node.split('.')[0]) < 22) throw Error('需要 Node.js 22 或更高版本。');
    const action = process.argv[2];
    if (['install', 'update', 'uninstall'].includes(action)) return manage(action);
    if (action === '--help' || action === '-h') {
        console.log('插件管理：cxhud install [--existing]（安装或接入已有插件） | update（更新） | uninstall（卸载）');
    }
    const { entry } = plugin();
    process.argv[1] = entry;
    await import(pathToFileURL(entry).href);
}

main().catch(error => {
    console.error('cxhud：' + error.message + '\n' + hint);
    process.exitCode = 1;
});
