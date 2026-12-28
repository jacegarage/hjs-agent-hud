import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

test('扩展缺失、依赖损坏、空输出、异常和超时都保留基础栏',async t=>{
    const dir = await mkdtemp(join(tmpdir(),'hud-fallback-'));
    t.after(()=>rm(dir,{recursive:true,force:true}));
    const plugins = join(dir,'plugins','claude-hud');
    await mkdir(plugins,{recursive:true});
    const bin = fileURLToPath(new URL('../bin/cchud.mjs',import.meta.url));
    for (const code of [null,"import './missing.mjs'",'', 'process.exit(1)', 'setInterval(()=>{},1000)']) {
        if (code !== null) await writeFile(join(plugins,'statusline.mjs'),code);
        const result = spawnSync(process.execPath,[bin,'status','--extras','--plain','--columns','120'],{
            encoding:'utf8',timeout:8000,cwd:dir,env:{...process.env,HOME:dir,CLAUDE_CONFIG_DIR:dir},
            input:JSON.stringify({session_name:'示例标题',cwd:dir,context_window:{used_percentage:37}}),
        });
        assert.equal(result.status,0,result.stderr);
        assert.match(result.stdout,/示例标题/);
        assert.match(result.stdout,/37%/);
        assert.equal(result.stdout.split('扩展不可用').length,2);
    }
});
