import test from 'node:test';
import assert from 'node:assert/strict';
import { macMemoryUsed } from '../src/host.mjs';
import { activityFromTail, claudeData, claudeGroups, mergeClaudeMetrics } from '../src/claude.mjs';
import { toViewModel } from '../src/view-model.mjs';
import { buildRows } from '../src/layout.mjs';
import { DEFAULT_THEME } from '../src/theme.mjs';

test('内存按物理压缩页计量，忽略逻辑压缩量和文件缓存，拒绝残缺数据',()=>{
    for (const size of [4096,16384]) {
        const sample = ['(page size of '+size+' bytes)','Anonymous pages:  50.',
            'Pages purgeable: 5.','Pages wired down: 10.','File-backed pages: 20.',
            'Pages stored in compressor: 300.','Pages occupied by compressor: 15.'].join('\n');
        assert.equal(macMemoryUsed(sample,100*size),70*size);
        assert.equal(macMemoryUsed(sample,60*size),undefined);
        assert.equal(macMemoryUsed(sample.split('Pages occupied')[0],100*size),undefined);
    }
});

test('插件额度逐项归并，保留模型限额、每日费用和同名以外的字段',()=>{
    const input = {cost:{total_cost_usd:2,total_api_duration_ms:2000},context_window:{total_output_tokens:60},
        rate_limits:{five_hour:{used_percentage:10},seven_day:{used_percentage:20}}};
    const data = claudeData(input);
    assert.equal(mergeClaudeMetrics(data,['今日 $8','Usage Opus 42%','缓存命中 85%'],input),'平均输出 30.0 tok/s');
    assert.equal(data.windows.size,2);
    assert.equal(data.cost,2);
    mergeClaudeMetrics(data,['用量 ●○○○○ 10% │ Weekly ██░░ 20%','Cost $2'],input);
    assert.equal(data.windows.size,0);
    assert.equal(data.cost,undefined);
    assert.equal(mergeClaudeMetrics(data,['速度 15 tok/s'],input),undefined);
    assert.equal(activityFromTail('{"type":"system","subtype":"compact_boundary"}').compactions,1);
});

test('中文和英文扩展的进度条使用当前主题，窄屏保留内容',()=>{
    const vm=toViewModel(claudeData({session_name:'标题'}));
    vm.activity.claude=claudeGroups(['用量 ●●○○ 50% │ Weekly ██░░ 50% │ 费用 $1.20','Weekly ██░░ 50%']);
    for (const columns of [32,76,110]) {
        const rows=buildRows(vm,{theme:DEFAULT_THEME,columns});
        const text=rows.flat().map(r=>r.text).join('');
        assert.match(text,/费用/);
        assert.equal(text.split('██⢕⢕').length,3);
        assert.ok(rows.every(row=>row.reduce((w,r)=>w+r.width,0)<=columns));
    }
});
