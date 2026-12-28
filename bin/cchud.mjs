#!/usr/bin/env node
import { isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { claudeData, sessionActivity, claudeExtras, claudeGroups } from '../src/claude.mjs';
import { configureTheme, version, width } from '../src/cli.mjs';
import { createHudReader, toViewModel } from '../src/view-model.mjs';
import { demoGit } from '../src/branch-demo.mjs';
import { renderHud } from '../src/render.mjs';
import { loadTheme } from '../src/theme.mjs';
import { configureStatus } from '../src/status-config.mjs';

import { forward, readStatus, watchStatus } from '../src/status-pane.mjs';
import { waitControl } from '../src/session-store.mjs';
import { claudeReader, launchClaude, extrasEnabled } from '../src/claude-pane.mjs';
import { configureTmux } from '../src/tmux-setup.mjs';
import { paneDiagnostics, printDiagnostics } from '../src/launcher.mjs';

async function main([command,...args]) {
    if (command === 'pane') {
        process.exitCode = await launchClaude(fileURLToPath(import.meta.url),args);
        return;
    }
    if (command === 'doctor' && !args.length) return printDiagnostics(await paneDiagnostics());
    if (command === 'tmux') return console.log(await configureTmux(args));
    if (command === '_watch' && args.length === 1)
        return watchStatus(await waitControl(args[0]),'Claude Code',claudeReader);
    let socket;
    if (command === '_send' && args.length) {
        socket = args.shift();
        command = 'status';
    }
    if (command === '--version') return console.log(version);
    if (command === 'theme') return configureTheme(args);
    const sample = {model:{display_name:'Claude Code'},cwd:'/demo/project',session_name:'检查开发进度',
        context_window:{used_percentage:37},rate_limits:{five_hour:{used_percentage:21},seven_day:{used_percentage:48}}};
    const {values} = parseArgs({args, options:{
        ...(['install','status','preview','doctor'].includes(command) ? {extras:{type:'boolean'},provider:{type:'string'}} : {}),
        ...(command === 'install' ? {replace:{type:'boolean'}} : {}),
        plain:{type:'boolean'}, columns:{type:'string'},
    }});
    let provider = values.provider;
    if (provider !== undefined && (!values.extras || !isAbsolute(provider) || /[\r\n]/.test(provider)))
        throw Error('--provider 需要 --extras 和可信 Node 模块的绝对路径。');
    if (values.extras && !provider && ['doctor','preview'].includes(command)) {
        const saved = await extrasEnabled();
        if (typeof saved === 'string') provider = saved;
    }
    const extras = (input,columns)=>claudeExtras(input,columns,undefined,provider);
    if (values.extras && ['doctor','install'].includes(command)) {
        if (!await extras(sample,110)) throw Error('Claude 扩展探测失败，请检查入口和依赖。未修改状态栏。');
        if (command === 'doctor') return console.log('✓ Claude 扩展可用');
    }
    if (['install','uninstall'].includes(command)) {
        if (values.plain || values.columns) throw Error('检查安装参数。');
        return console.log(await configureStatus(command,fileURLToPath(import.meta.url),undefined,
            {claude:true,replace:values.replace,extras:values.extras,provider}));
    }
    if (!command || ['--help','-h'].includes(command))
        return console.log('ccx [Claude 参数] | cchud pane | doctor [--extras] | tmux status | preview | status [--plain] [--columns 120] | theme list|show|set|import | install [--replace] [--extras [--provider /path/module.mjs]] | uninstall');
    if (!['status','preview'].includes(command)) throw Error('未知命令，请运行 cchud --help。');

    const columns = values.columns ? width(values.columns) : Math.max(12,Math.min(400,(Number(process.env.COLUMNS)||process.stdout.columns||110)-4));
    let vm, supplement;
    if (command === 'preview' && !values.extras) {
        vm = toViewModel(claudeData(sample),
            {git:demoGit('advanced')});
    } else {
        let input;
        try { input = command === 'preview' ? sample : await readStatus(process.stdin); }
        catch (error) { throw error instanceof SyntaxError ? Error('状态数据不是有效 JSON。') : error; }
        if (!input || typeof input !== 'object' || Array.isArray(input)) throw Error('状态数据格式不正确。');
        const data = claudeData(input);
        if (values.extras) supplement = await extras(input,columns);
        const activity = supplement ? {} : await sessionActivity(input).catch(error=>error.code === 'ENOENT' ? {} : {turn:'活动记录不可读'});
        if (supplement) {
            // Delegate quota pacing and cost totals to the companion when available.
            if (supplement.some(line=>/用量|5h|5 小时|5小时|Usage/i.test(line) && line.includes('%'))) data.windows.delete(300);
            if (supplement.some(line=>/本周|周限|7d|7天|Weekly/i.test(line) && line.includes('%'))) data.windows.delete(10080);
            if (supplement.some(line=>/[$¥]/.test(line))) data.cost = undefined;
            data.mode = undefined;
            data.started = undefined;
        } else if (values.extras) data.turn = 'Claude 扩展不可用，请检查原插件或运行 cchud uninstall';
        const current = input.context_window?.current_usage;
        const snapshot = {...data,...activity,observedAt:Date.now(),title:data.title || activity.title,
            claude:claudeGroups(supplement,current,toViewModel(data).usage.tokens)};
        if (socket) {
            if (await forward(socket,snapshot)) return;
            snapshot.turn = '面板已断开，当前使用内嵌 HUD';
        }
        vm = await claudeReader(createHudReader())(snapshot);
    }
    const theme = loadTheme();
    const ansi = !values.plain && !process.env.NO_COLOR;
    console.log(renderHud(vm,{columns,theme,embedded:true,ansi}));
}
main(process.argv.slice(2)).catch(error=>{console.error('cchud: '+error.message); process.exitCode=1;});
