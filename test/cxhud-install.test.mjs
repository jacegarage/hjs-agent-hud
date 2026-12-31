import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, symlinkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../scripts/cxhud.cjs', import.meta.url));
function fixture(t) {
    const home = mkdtempSync(join(tmpdir(), 'hud-test-'));
    t.after(() => rmSync(home, { recursive: true, force: true }));
    const target = join(home, '.local/bin/cxhud');
    const log = join(home, 'calls');
    const env = { HOME: home, CODEX_HOME: join(home, 'custom'), PATH: home + ':' + process.env.PATH, script };
    writeFileSync(join(home, 'codex'), `#!/usr/bin/env node
const fs = require('node:fs');
const { HOME, CODEX_HOME, script, fail, foreign, version = '0.9.0' } = process.env;
const command = process.argv.slice(2).join(' ');
fs.appendFileSync(HOME+'/calls', command+'\\n');
if (command === fail) process.exit(1);
const root = HOME+'/market';
const cache = CODEX_HOME+'/plugins/cache/jacegarage/hjs-agent-hud/'+version;
function manifest(path) {
    fs.mkdirSync(path+'/.codex-plugin', {recursive:true});
    fs.writeFileSync(path+'/.codex-plugin/plugin.json',JSON.stringify({name:'hjs-agent-hud',version}));
}
switch (command) {
case 'plugin marketplace list --json':
    console.log(JSON.stringify({marketplaces: fs.existsSync(root) ? [{name:'jacegarage',root,
        marketplaceSource:{sourceType:'git',source:foreign || 'https://github.com/jacegarage/hjs-agent-hud.git'}}] : []}));
    break;
case 'plugin marketplace add jacegarage/hjs-agent-hud':
case 'plugin marketplace upgrade jacegarage': manifest(root); break;
case 'plugin add hjs-agent-hud@jacegarage':
    manifest(cache);
    fs.mkdirSync(cache+'/bin',{recursive:true});
    fs.writeFileSync(cache+'/bin/cxhud.mjs', "console.log(process.argv[2]==='--version' ? '"+version+"' : process.argv.slice(2).join(' '))");
    fs.mkdirSync(cache+'/scripts',{recursive:true});
    fs.writeFileSync(cache+'/scripts/cxhud.cjs',fs.readFileSync(script,'utf8')+'\\n// bundled '+version);
    break;
case 'plugin remove hjs-agent-hud@jacegarage': break;
default: process.exit(2);
}
`, { mode: 0o755 });
    function run(file, args, options = {}, success = true) {
        const result = spawnSync(process.execPath, [file, ...args], { encoding:'utf8', env:{...env,...options} });
        assert.equal(result.status, success ? 0 : 1, result.stderr);
        return result.stdout.trim();
    }
    return { run, target, log, home };
}

test('install, attach offline, dispatch locally, refresh bundled command and uninstall', t => {
    const { run, target, log, home } = fixture(t);
    run(script, ['install']);
    run(script, ['install','--existing'], {fail:'plugin marketplace upgrade jacegarage'});
    const calls = readFileSync(log,'utf8');
    assert.equal(run(target,['--version']), '0.9.0');
    assert.equal(run(target,['inline','a b']), 'inline a b');
    assert.equal(readFileSync(log,'utf8'), calls);
    run(target,['update'],{version:'0.11.1'});
    assert.equal(run(target,['--version']), '0.11.1');
    assert.match(readFileSync(target,'utf8'), /bundled 0\.11\.1/);
    run(target,['uninstall']);
    assert.ok(!existsSync(target));
    assert.ok(existsSync(join(home,'market')));
    assert.match(readFileSync(log,'utf8'), /plugin remove hjs-agent-hud@jacegarage/);
});

test('failures preserve command and reject a foreign marketplace or edited file', t => {
    const { run, target, log } = fixture(t);
    run(script,['install','--existing'],{},false);
    run(script,['install']);
    run(target,['update'],{fail:'plugin marketplace upgrade jacegarage'},false);
    run(target,['uninstall'],{fail:'plugin remove hjs-agent-hud@jacegarage'},false);
    run(target,['update'],{foreign:'other'},false);
    assert.equal(run(target,['--version']), '0.9.0');
    const calls = readFileSync(log,'utf8');
    writeFileSync(target,'// personal change',{flag:'a'});
    run(script,['install'],{},false);
    run(script,['uninstall'],{},false);
    rmSync(target);
    symlinkSync(log,target);
    run(script,['install'],{},false);
    assert.equal(readFileSync(log,'utf8'),calls);
});
