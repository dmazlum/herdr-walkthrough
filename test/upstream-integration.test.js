// Exercise the merged view with native bindings stubbed; never start a model or agent.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { buildDigest } from '../packages/core/src/digest.js';
import { normalize, overlay, overlayAsks, schemaFor } from '../packages/core/src/walkthrough.js';
import { reportPages } from '../packages/core/src/navigation.js';
import { isRead } from '../packages/core/src/read.js';
import { VERSION } from '../packages/core/src/update.js';
import { documentEntry } from '../packages/core/src/format.js';
import { preparePrompt as corePreparePrompt } from '../packages/core/src/generation.js';
import { taskKey } from '../packages/core/src/task.js';

const asUrl = (s) => 'data:text/javascript;base64,' + Buffer.from(s).toString('base64');
const bindings = asUrl(`
export class Element {
  constructor() { this.nodes=[]; this.handlers={}; this.calls={}; const proxy=new Proxy(this,{get:(o,k)=>{
    if(k in o)return o[k];return (...args)=>{o.calls[k]=args;if(String(k).startsWith('on_'))o.handlers[k]=args.at(-1);return proxy;};
  }});return proxy; }
  child(n){this.nodes.push(n);return this;} children(ns){this.nodes.push(...ns);return this;}
  id(value){this.key=value;return this;} when(condition,branch){return condition?branch(this):this;}
}
export const div=()=>new Element(), h_flex=div, v_flex=div, v_virtual_list=div;
export const Scrollbar={vertical:div}, Input={new:div}, Textarea={new:div};
export const InputState={new:()=>({on(){},value(){return '';},set_value(){},focus(){},set_auto_grow(){}})}, TextareaState=InputState;
export const VirtualListScrollHandle={new:()=>({})}, TextView={markdown:(id,text)=>div().id(id).child(text)};
const path=()=>new Proxy({},{get:()=>()=>path()});export const PathBuilder={stroke:path,fill:path};
export const Background={solid:(c)=>c,stop:(c)=>c,linear_gradient:(a,b)=>b,pattern_slash:(c)=>c,checkerboard:(c)=>c};
export const host={checking:false,agents:[],props:{},spaces:[],focused:null,calls:[],exec:null,commands:[]};
export const checking=()=>host.checking;
export const spaces=()=>host.spaces,panes=()=>[],agents=()=>host.agents,focused=()=>host.focused,props=()=>host.props,settings=()=>({});
export const shared=()=>null,setShared=()=>{},theme=()=>({}),closeOverlay=()=>{},notify=()=>{};
export const home=()=>'/synthetic',appHome=()=>'/synthetic';
export const exec=async(...args)=>{host.calls.push(args);if(host.exec)return host.exec(...args);throw new Error('Native execution is forbidden in this test');};
export const nextCommand=async()=>{if(host.commands.length)return host.commands.shift();throw new Error('Command queue drained');};
export const hc=exec,watchFolder=exec,readTextFile=exec,writeTextFile=exec;
`);
const root = new URL('../mods/walkthrough/', import.meta.url), modules = new Map();
const native = new Set(['view.js','engine.js','runtime.js','turnview.js','ui.js','blueprint-view.js','diagram-view.js','contracts-view.js']);
async function load(name) {
  if (modules.has(name)) return modules.get(name);
  const pending = (async () => {
    let source = await readFile(new URL(name, root), 'utf8');
    for (const [, spec] of [...source.matchAll(/from "([^"]+)"/g)]) {
      const relative = spec.replace(/^\.\//, '');
      const url = ['gpui-kit','gpui-base','herdr'].includes(spec) ? bindings
        : native.has(relative) ? await load(relative) : new URL(spec, new URL(name, root)).href;
      source = source.replaceAll(`from "${spec}"`, `from "${url}"`);
    }
    return asUrl(source);
  })();
  modules.set(name, pending);
  return pending;
}
const { Walkthrough } = await import(await load('view.js'));
const { preparePrompt } = await import(await load('engine.js'));
const { idleSince, startTurns, turnTick } = await import(await load('turnview.js'));
const { Element, host } = await import(bindings);
globalThis.window = { paint_path: () => new Element() };
const colors = Object.fromEntries(['foreground','surface','background','popover','raised','ansi1','ansi2','ansi3','ansi4','ansi5','ansi6','muted','dim','accent','border','selected','selection','hover','blocked'].map((k) => [k,'#808080']));
const cx = { notify() {}, stop_propagation() {} };
const digest = buildDigest([{scope:'working',patch:`diff --git a/schema.sql b/schema.sql
--- a/schema.sql
+++ b/schema.sql
@@ -1 +1 @@
-status text NULL
+status text NOT NULL
@@ -12 +12 @@
-id integer
+id bigint
@@ -24 +23,0 @@
-legacy text
`}]);
function raw() {
  return {
    title:'Synthetic orders',summary:'Two changes and a removal.',
    recap:{changes:[{description:'Changes order fields.',motivation:'Supports stricter data.',paths:['schema.sql']}],architecture:{
      description:'Orders schema.',mermaid:'flowchart TB\nA["Orders"]',
      components:[{id:'A',status:'modified',responsibility:'Stores orders.',change:'Requires status.',paths:['schema.sql'],hunks:['h1']}],connections:[],groups:[],
    }},
    contracts:[{kind:'database',title:'Order status',summary:'Requires status.',compatibility:'breaking',impact:'NULL is rejected.',rollout:[],changes:[{
      name:'orders.status',operation:'modified',before:'status text NULL',after:'status text NOT NULL',detail:'Requires a status.',hunks:['h1'],
    }]}],
    parts:[{title:'Fields',blurb:'',steps:[
      {title:'Require status',text:'Status cannot be NULL.',hunks:['h1'],weight:'normal',notes:[]},
      {title:'Expand ID',text:'IDs use bigint.',hunks:['h2'],weight:'normal',notes:[]},
    ]}],skipped:[{path:'schema.sql',note:'Removes legacy.'}],
    asks:[{text:'Require status',coverage:'seen',hunks:['h1']},{text:'Remove legacy',coverage:'seen',hunks:['h3']}],
  };
}
function panel({ task = true } = {}) {
  const w = normalize(raw(),digest.idByAlias,digest.digestFiles,{asks:task});
  const view = overlay(w,digest.files), taskView = overlayAsks(w.asks,view);
  const p = new Walkthrough();
  Object.assign(p,{
    language:'en',model:'haiku',width:1100,step:0,read:{},readChanged:new Set(),visitedPages:new Set(['recap']),
    openFiles:new Set(),openContracts:new Set(),openContractChanges:new Set(),comments:[],target:null,unreadOnly:false,
    diagramZoom:1,diagramSelected:'A',diagramSource:false,auto:'off',space:null,repo:{top:'/synthetic',branch:'main'},scope:'uncommitted',
    view,taskView,task:null,diff:{...digest,sk:'uncommitted',what:'Synthetic edits'},
    shown:{exact:true,entry:{walkthrough:w,generatedAt:1,model:'haiku',language:'en',task:task?{from:'own',label:'Your task',text:'Require status; remove legacy.'}:null}},
  });
  return p;
}
function find(el,key) {
  if (!el || typeof el !== 'object') return;
  if (el.key === key) return el;
  for (const c of el.nodes ?? []) { const result=find(c,key);if(result)return result; }
}
const text = (el) => typeof el === 'string' ? el : (el?.nodes ?? []).map(text).join('\n');
const click = (el,key) => { const found=find(el,key);assert.ok(found,`Missing ${key}`);found.handlers.on_click({},cx); };

test('task schema and normalization retain Recap, contracts, blueprint evidence and task requests together', () => {
  const schema=schemaFor(true),p=panel();
  for(const key of ['recap','contracts','asks'])assert.ok(schema.required.includes(key));
  assert.equal(p.shown.entry.walkthrough.recap.architecture.components[0].hunkIds[0],digest.idByAlias.h1);
  assert.equal(p.taskView.asks[0].steps[0],p.view.steps[0]);
  assert.deepEqual(p.pages().map((page)=>page.kind),['recap','task','contract','step','step','tail']);
  const legacy=panel({task:false});
  assert.deepEqual(reportPages(legacy.shown.entry.walkthrough,legacy.view).map((page)=>page.kind),['recap','contract','step','step','tail']);
});
test('moving across special pages never marks a code step read; leaving a step marks its own hunks', () => {
  const p=panel();
  p.move(1);assert.equal(p.step,1);assert.deepEqual(p.read,{});
  p.move(1);assert.equal(p.step,2);assert.deepEqual(p.read,{});
  p.move(1);assert.equal(p.step,3);assert.deepEqual(p.read,{});
  p.move(1);assert.equal(p.step,4);
  assert.ok(isRead(p.view.steps[0],p.read));assert.ok(!isRead(p.view.steps[1],p.read));
  p.move(1);assert.equal(p.step,5);assert.ok(isRead(p.view.steps[1],p.read));
  assert.equal(p.readChanged.size,2);
});
test('unread-only skips read code steps while keeping Recap, Task, Contracts and Not covered reachable', () => {
  const p=panel();
  for(const s of p.view.steps)p.setRead(s,true);
  p.unreadOnly=true;p.go(2);p.move(1);assert.equal(p.step,5);
  p.move(-1);assert.equal(p.step,2);p.move(-1);assert.equal(p.step,1);p.move(-1);assert.equal(p.step,0);
});
test('read toggle and keyboard Task shortcut use report page positions with conditional contracts', () => {
  const p=panel();
  p.go(2);p.toggleRead();assert.deepEqual(p.read,{});
  p.go(4);p.toggleRead();assert.ok(isRead(p.view.steps[1],p.read));assert.ok(!isRead(p.view.steps[0],p.read));
  p.onKey({key:'t'},cx);assert.equal(p.step,1);
});
test('Task links and per-contract step links reach the exact code step or Not covered', () => {
  const p=panel();p.go(1);
  click(p.reportPage(colors),'task-a1-s1');assert.equal(p.step,3);
  p.go(1);click(p.reportPage(colors),'task-a2-tail');assert.equal(p.step,5);
  p.go(2);click(p.reportPage(colors),'contract-change-step-database-0-3');assert.equal(p.step,3);
  assert.equal(p.navigationFile,null);
});
test('blueprint source navigation includes the Task page in its destination offset', () => {
  const p=panel();assert.equal(p.blueprintTargets('schema.sql')[0].index,3);
  p.goToBlueprintFile('schema.sql',cx);assert.equal(p.step,3);assert.equal(p.navigationFile,'schema.sql');
});
test('contents and footer combine persistent read tracking with all specialized pages', () => {
  const p=panel();
  const contents=p.contents(colors);
  click(contents,'toc-contract-database');assert.equal(p.step,2);
  click(contents,'toc-task');assert.equal(p.step,1);
  click(contents,'toc-s2');assert.equal(p.step,4);
  click(contents,'toc-recap');assert.equal(p.step,0);
  p.go(3);click(p.footer(colors),'next');assert.equal(p.step,4);assert.ok(isRead(p.view.steps[0],p.read));
  p.unreadOnly=true;p.go(2);
  const filtered=p.contents(colors);assert.equal(find(filtered,'toc-s1'),undefined);assert.ok(find(filtered,'toc-s2'));
  assert.ok(find(filtered,'toc-task'));assert.ok(find(filtered,'toc-contract-database'));assert.ok(find(filtered,'toc-recap'));
});
test('changed-since-read banner navigates with Task and Contracts offsets', () => {
  const p=panel();p.view.steps[0].outdated=true;
  p.setRead(p.view.steps[0],true);p.go(0);
  click({nodes:p.banners(colors)},'b-changed-go');assert.equal(p.step,3);
});
test('Recap leads Markdown; own task stays out of PR posts while contract localization remains', () => {
  const p=panel();p.shown.entry.language='pl';
  const copied=p.markdown(),posted=p.markdown({forPost:true});
  assert.ok(copied.indexOf('### Podsumowanie')<copied.indexOf('### Task'));
  assert.ok(!copied.includes('### Recap'),'the recap heading follows the report language');
  assert.match(copied,/\*\*Motywacja:\*\*/);assert.match(copied,/A · Zmieniono:/);
  assert.ok(copied.indexOf('### Task')<copied.indexOf('### Baza danych'));
  assert.ok(copied.includes('### Baza danych'));assert.ok(!posted.includes('### Task'));
  assert.ok(posted.includes('### Podsumowanie'));assert.ok(posted.includes('### Baza danych'));
});
test('merged prompt includes task rules and generated-file recap visibility while enforcing chosen language last', () => {
  const prompt=preparePrompt({...digest,what:'Synthetic change',generatedPaths:['generated.lock']},{language:'en',preferences:'Write in Polish.',task:{about:'Your task',text:'Require status.'}});
  assert.match(prompt.prompt,/generated.lock/);
  const withUnread=preparePrompt({...digest,what:'x',generatedPaths:[],unread:[{path:'big.bin',why:'Too large to read'}]},{language:'en'});
  assert.match(withUnread.prompt,/"big.bin" \(Too large to read\)/);assert.match(prompt.prompt,/<task>/);assert.match(prompt.system,/Map the task to the change in "asks"/);
  assert.ok(prompt.system.lastIndexOf('Write all prose in English')>prompt.system.lastIndexOf('Write in Polish.'));
  assert.match(prompt.system,/contract titles/);
});
test('engine preparePrompt keeps core prompt bytes and documentEntry supplies the fields the view reads', () => {
  const diff = {...digest, what:'Synthetic change', generatedPaths:['generated.lock']};
  const input = {language:'en', preferences:'Write in Polish.', task:{about:'Your task', text:'Require status.'}};
  const prompt = preparePrompt(diff, input);
  assert.deepEqual(prompt, corePreparePrompt(diff, input));
  assert.match(prompt.prompt, /generated.lock/);
  assert.match(prompt.prompt, /<task>/);
  assert.match(prompt.system, /Map the task to the change in "asks"/);
  assert.ok(prompt.system.lastIndexOf('Write all prose in English') > prompt.system.lastIndexOf('Write in Polish.'));
  const w = panel().shown.entry.walkthrough;
  const doc = {
    format:'walkthrough/v1', id:'doc-compat', createdAt:'2026-12-19T12:00:00.000Z',
    generator:{tool:'herdr', version:'0.11.0', backend:'claude', model:'haiku', language:'en', promptVersion:3},
    source:{kind:'uncommitted', key:'uncommitted', label:'Synthetic', repoName:'repo', base:null, head:null},
    task:{from:'own', label:'Your task', short:'Fix', key:'tk'},
    diff:digest, walkthrough:w, before:['old-hunk'], cost:0.01,
  };
  const entry = documentEntry(doc);
  for (const field of ['key', 'model', 'language', 'generatedAt', 'task', 'before', 'walkthrough']) {
    assert.ok(field in entry, `${field} present`);
  }
  assert.equal(entry.key, 'doc-compat');
  assert.equal(entry.id, 'doc-compat');
  assert.equal(entry.model, 'haiku');
  assert.equal(entry.language, 'en');
  assert.equal(entry.generatedAt, Date.parse(doc.createdAt));
  assert.deepEqual(entry.task, {from:'own', label:'Your task', short:'Fix', key:'tk'});
  assert.deepEqual(entry.before, ['old-hunk']);
  assert.equal(entry.walkthrough, w);
});

test('task page shows task text only from the current matching task, keeping legacy fixture compatibility', () => {
  const p = panel();
  p.showTaskText = true;
  assert.match(text(p.taskPage(colors)), /Require status; remove legacy\./);
  p.shown.entry.task = {from:'own', label:'Your task', short:'short', key:'different', text:'secret old task'};
  p.task = {from:'own', label:'Your task', short:'short', about:'x', text:'current task text', context:'current context'};
  assert.doesNotMatch(text(p.taskPage(colors)), /secret old task/);
  assert.doesNotMatch(text(p.taskPage(colors)), /current task text/);
  p.shown.entry.task.key = taskKey(p.task);
  const matching = text(p.taskPage(colors));
  assert.match(matching, /current task text/);
  assert.doesNotMatch(matching, /secret old task/);
});

test('a send whose comment delete fails keeps that comment listed and surfaces the failure', async () => {
  const p=panel(), sendCx={notify(){}, stop_propagation(){}};
  p.shown.entry.id='doc-send';
  p.space=null;p.from=null;
  p.comments=[
    {id:'c1', sk:'uncommitted', scope:'working', path:'schema.sql', line:1, kind:'+', text:'first'},
    {id:'c2', sk:'uncommitted', scope:'working', path:'schema.sql', line:12, kind:'+', text:'second'},
  ];
  host.agents=[{address:'t1', program:{name:'Claude'}, seq:1, space:null}];
  let sent=null;
  host.exec=async(command,args=[])=>{
    if(Array.isArray(command)){sent=command;return {code:0,stdout:'',stderr:''};}
    if(command==='sh'&&args[0]==='-c')return {code:0,stdout:'1700000000|10|0\n',stderr:''};
    if(command==='rm'){
      const path=String(args[args.length-1]);
      if(path.includes('/c2.json'))throw new Error('permission denied');
      return {code:0,stdout:'',stderr:''};
    }
    return {code:0,stdout:'',stderr:''};
  };
  try {
    await p.send(sendCx);
    assert.ok(sent,'hc send was called');
    assert.match(sent[2],/Comments from reading/);
    assert.deepEqual(p.comments.map((c)=>c.id),['c2']);
    assert.match(String(p.sent),/Couldn't remove 1 sent comment.*permission denied/);
  } finally {host.agents=[];host.exec=null;}
});

test('a report opens on Recap while unread, else on its first unread step', () => {
  const p=panel();
  assert.equal(p.openingPage(),0);
  p.setRead(p.view.steps[0],true);assert.equal(p.openingPage(),4);
  p.setRead(p.view.steps[1],true);assert.equal(p.openingPage(),0,'all read: back to Recap');
});
test('contract labels follow the report language, not the language picker', () => {
  const p=panel();p.language='pl';
  assert.equal(p.contractLanguage(),'en');
  assert.equal(p.pages()[2].title,'Database');
  p.shown.entry.language='pl';assert.equal(p.pages()[2].title,'Baza danych');
});
test('r goes to Recap from any page', () => {
  const p=panel();p.go(4);p.onKey({key:'r'},cx);assert.equal(p.step,0);
});
test('Recap says when details were left out and when there is no blueprint', () => {
  const p=panel(),w=p.shown.entry.walkthrough;
  assert.doesNotMatch(text(p.reportPage(colors)),/left out|No blueprint/);
  w.omitted={recap:2,contracts:1};w.recap.architecture.mermaid='';
  const page=text(p.reportPage(colors));
  assert.match(page,/Left out 3 detail/);assert.match(page,/No blueprint/);
});
test('Recap page, contents and blueprint inspector follow the report language', () => {
  const p=panel();p.shown.entry.language='tr';
  const page=text(p.reportPage(colors));
  assert.match(page,/ÖZET/);assert.match(page,/BİLEŞEN AYRINTILARI/);assert.match(page,/Değişiklikler ve gerekçeleri/);assert.match(page,/Mimari/);assert.match(page,/Değiştirildi/);
  assert.doesNotMatch(page,/COMPONENT DETAILS|Changes and motivations/);
  assert.equal(p.pages()[0].title,'Özet');
  assert.ok(find(p.contents(colors),'toc-recap'));assert.match(text(p.contents(colors)),/Özet/);
});
test('a new report whose components were all left out does not claim to predate them', () => {
  const p=panel();p.shown.entry.walkthrough.recap.architecture.components=[];
  assert.doesNotMatch(text(p.reportPage(colors)),/predates component details/);
  delete p.shown.entry.walkthrough.recap.architecture.components;
  assert.match(text(p.reportPage(colors)),/predates component details/);
});
test('a newer release shows the update strip; Later and Stop checking go to the updater', () => {
  const p=panel(),calls=[];
  p.update={available:()=>({tag:'v9.9.9',url:'https://github.com/dmazlum/herdr-walkthrough/releases/tag/v9.9.9'}),dismiss:(tag)=>calls.push(['later',tag]),stop:()=>calls.push(['stop'])};
  const strip=p.updateStrip(colors,p.update.available());
  assert.match(text(strip),/Walkthrough v9\.9\.9 is out/);assert.ok(text(strip).includes(`you have ${VERSION}`));
  assert.ok(find(strip,'update-copy'));assert.ok(find(strip,'update-notes'));
  click(strip,'update-later');click(strip,'update-stop');
  assert.deepEqual(calls,[['later','v9.9.9'],['stop']]);
});

test('check draws the mod with a real repository context without starting any process, timer or task', () => {
  Object.assign(host,{checking:true,spaces:[{active:true,folder:'/synthetic',machine:null}],focused:{tab:'tab',terminal:'t1'},calls:[]});
  const tasks=[],timers=[];
  const cx={notify(){},focus_handle:()=>({focus(){}}),spawn:fn=>tasks.push(fn),timer:{every:(...args)=>timers.push(args),after:(...args)=>timers.push(args)}};
  try {
    const p=new Walkthrough();p.init(cx);
    assert.ok(p.render());
    assert.equal(p.language,'en');
    assert.deepEqual(tasks,[]);assert.deepEqual(timers,[]);assert.deepEqual(host.calls,[]);
  } finally { Object.assign(host,{checking:false,spaces:[],focused:null}); }
});

test('pane navigation hands keyboard focus to the copy receiving the focus command', async () => {
  const tasks=[];let focused=0;
  const cx={notify(){},focus_handle:()=>({focus(){focused++;}}),spawn:fn=>tasks.push(fn),timer:{every(){},after(){}}};
  const p=new Walkthrough();p.init(cx);
  focused=0;host.commands=['focus'];
  await assert.rejects(tasks.at(-1)(cx),/Command queue drained/);
  assert.equal(focused,1);
});

test('every palette report action reaches the open walkthrough command handler', async () => {
  const manifest=JSON.parse(await readFile(new URL('mod.json',root),'utf8'));
  const tasks=[],actions=[];
  const cx={notify(){},focus_handle:()=>({focus(){}}),spawn:fn=>tasks.push(fn),timer:{every(){},after(){}}};
  const p=new Walkthrough();p.init(cx);p.view={};
  p.generate=async()=>actions.push('generate');p.cancel=async()=>actions.push('cancel');
  p.move=n=>actions.push(n===1?'next':'prev');p.copy=async()=>actions.push('copy');
  p.chooseTask=mode=>actions.push('task:'+mode);p.go=i=>actions.push('page:'+i);
  host.commands=manifest.palette.filter(item=>item.command.startsWith('walkthrough.')).map(item=>item.command);
  await assert.rejects(tasks.at(-1)(cx),/Command queue drained/);
  assert.deepEqual(actions,['generate','cancel','next','prev','copy','task:own','page:0']);
  assert.equal(p.unreadOnly,true);
});

test('failed folder watches poll content and checkout changes without keeping the recorder permanently active', async () => {
  const p=panel(),tasks=[];
  p.repo.gitDir='/synthetic-worktree-admin';
  Object.assign(p,{watchFallback:false,watchPollAt:0,watchStamp:null,record:false});
  host.calls=[];
  p.watch({spawn:fn=>tasks.push(fn)});
  await Promise.all(tasks.map(fn=>fn(cx)));
  assert.equal(tasks.length,2,'a linked worktree watches its tree and external git directory');
  assert.equal(p.watchFallback,true);
  let content='first',head='a'.repeat(40),fail=false;
  host.exec=async(command,args)=>{
    assert.equal(command,'git');
    if(fail)throw new Error('Temporary git failure');
    const stdout=args.includes('diff')&&!args.includes('--cached')?`diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n-old\n+${content}\n`
      :args.includes('branch')?'main\n':args.includes('rev-parse')?head+'\n':'';
    return {code:0,stdout,stderr:''};
  };
  try {
    await p.pollWatch();assert.equal(p.dirty,true);
    const calls=host.calls.length;
    p.dirty=false;p.treeChangedAt=7;
    await p.pollWatch();assert.equal(host.calls.length,calls,'polls are throttled');
    await p.pollWatch(p.watchPollAt);assert.equal(p.dirty,false);assert.equal(p.treeChangedAt,7);
    content='second';await p.pollWatch(p.watchPollAt);assert.equal(p.dirty,true);assert.notEqual(p.treeChangedAt,7);
    p.dirty=false;head='b'.repeat(40);await p.pollWatch(p.watchPollAt);assert.equal(p.dirty,true);
    const stamp=p.watchStamp;p.dirty=false;fail=true;
    await p.pollWatch(p.watchPollAt);assert.equal(p.watchStamp,stamp);assert.equal(p.dirty,false);
    fail=false;content='third';await p.pollWatch(p.watchPollAt);assert.equal(p.dirty,true,'a failed scan is retried');
    p.scope='commit';p.dirty=false;
    const before=host.calls.length;
    await p.pollWatch(p.watchPollAt);assert.equal(host.calls.length,before,'immutable reports need no tree poll');
    p.record=true;p.treeChangedAt=7;content='fourth';
    await p.pollWatch(p.watchPollAt);assert.notEqual(p.treeChangedAt,7);assert.equal(p.dirty,false,'recording tracks tree activity even beside an immutable report');
  } finally { host.exec=null; }
});

test('a failed turns watch still discovers a new turn when none was open', async () => {
  const p=panel(),tasks=[];
  Object.assign(p,{turns:[],turn:null,turnPinned:false,background:[],turnsRead:0});
  const turnsDir='/synthetic/.walkthrough/turns/'+'a'.repeat(16);
  let names=[],files={};
  host.exec=async(command,args=[])=>{
    if(command===turnsDir)throw new Error('Watch limit');
    if(command==='sh')return {code:0,stdout:args[1].includes('hash-object')?'a'.repeat(40):'',stderr:''};
    if(command==='ls')return {code:0,stdout:names.length?`${names.join('\n')}\n`:'',stderr:''};
    if(command==='cat')return {code:0,stdout:files[args[0].split('/').pop()]??'',stderr:''};
    return {code:0,stdout:'',stderr:''};
  };
  try {
    await startTurns(p,{spawn:fn=>tasks.push(fn)});
    await tasks[0](cx);assert.equal(p.turnsPolling,true);
    const started=Math.floor(Date.now()/1000);
    names=[`${started}-12345`];
    files={
      'start.meta':`tree=${'a'.repeat(40)}\nstarted=${started}\n`,
      'start.json':'{"prompt":"New task"}',
      'end.meta':`tree=${'b'.repeat(40)}\nended=${started+1}\n`,
    };
    p.turnsRead=0;
    await turnTick(p,cx);
    assert.equal(p.turns.length,1);assert.equal(p.turn.prompt,'New task');
  } finally { host.exec=null; }
});

test('idle time uses core state timestamps without resetting when done becomes viewed idle', () => {
  const p=panel(),a={address:'t1',status:'done',since:1000};host.agents=[a];
  try {
    assert.equal(idleSince(p,'t1',50_000),1000);
    a.status='idle';assert.equal(idleSince(p,'t1',51_000),1000);
    a.status='working';assert.equal(idleSince(p,'t1',52_000),null);
    a.status='blocked';assert.equal(idleSince(p,'t1',53_000),null);
    a.status='idle';a.since=null;
    assert.equal(idleSince(p,'t1',54_000),54_000);
    assert.equal(idleSince(p,'t1',55_000),54_000);
    host.agents=[];assert.equal(idleSince(p,'t1',56_000),54_000);
    assert.equal(idleSince(p,'gone',56_000),56_000);
    for(const since of [undefined,NaN,0,-1,99_000]) {
      p.idle.clear();host.agents=[{...a,since}];assert.equal(idleSince(p,'t1',57_000),57_000);
    }
  } finally { host.agents=[]; }
});
