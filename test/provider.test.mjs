import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { extrasEnabled, claudeArgs } from '../src/claude-pane.mjs';

test('可信入口探测失败不写入，成功后支持内嵌、分屏、预览和回退',async t=>{
    const dir = await mkdtemp(join(tmpdir(),'provider-'));
    t.after(()=>rm(dir,{recursive:true,force:true}));
    const file = join(dir,'settings.json');
    const original = {statusLine:{type:'command',command:'previous'},other:true};
    await writeFile(file,JSON.stringify(original));
    const bin = fileURLToPath(new URL('../bin/cchud.mjs',import.meta.url));
    const provider = join(dir,"demo's test.mjs");
    const run = (...args)=>execFileSync(process.execPath,[bin,...args],{
        env:{...process.env,HOME:dir,CLAUDE_CONFIG_DIR:dir},cwd:dir,encoding:'utf8',stdio:'pipe'});
    const install = path=>run('install','--replace','--extras','--provider',path);
    assert.throws(()=>install('relative'));
    assert.throws(()=>install(provider),/探测失败/);
    assert.equal(await readFile(file,'utf8'),JSON.stringify(original));
    await writeFile(provider,"console.log('示例扩展')");
    install(provider);
    assert.equal(await extrasEnabled(dir),provider);
    assert.match(run('doctor','--extras'),/扩展可用/);
    assert.match(run('preview','--extras','--plain'),/示例扩展/);
    assert.match(claudeArgs(bin,dir,[],provider)[1],/--provider/);
    await rm(provider);
    run('uninstall');
    assert.deepEqual(JSON.parse(await readFile(file)),original);
});
