import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { getTextWidth } from '@evenrealities/pretext';
import { ImageRawDataUpdateResult, type EvenAppBridge, type EvenHubEvent, type ListContainerProperty } from '@evenrealities/even_hub_sdk';
import { createController } from '../src/core/controller.ts';
import { defaults } from '../src/core/config.ts';
import { Glasses, glassBodyRows } from '../src/core/glasses.ts';
import { G2_LINE_HEIGHT, lineBudget, wrapLines } from '../src/core/glass-text.ts';
import { locales } from '../src/core/i18n.ts';
import type { AppState, RelayRequest, Settings, Snapshot } from '../src/core/types.ts';

function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const fixture = (): Snapshot => ({
  messages: [{ id: 'test-message', from: 'Muse', type: 'text', text: 'テストの返信', ts: 1 }],
  spaces: [{ id: 'test-space', title: 'テストスペース', layout:'cards', items: [{ id: 'test-card', title: 'テストカード', text: 'テストカードの本文' }] }],
});
const response = (value: Snapshot) => new Response(JSON.stringify(value), { status: 200 });
const interactiveFixture=():Snapshot=>({messages:[],spaces:[{id:'test-space',title:'操作',layout:'list',items:[
  {id:'read',title:'予定',text:'予定の本文'},
  {id:'run',title:'要約',text:'',control:{type:'button'}},
  {id:'slider',title:'集中時間',text:'',control:{type:'slider',min:5,max:60,step:5,value:25,unit:'分'}},
  {id:'choice',title:'長さ',text:'',control:{type:'choice',value:'short',options:[{id:'short',title:'短く'},{id:'full',title:'詳しく'}]}},
  {id:'mic',title:'メモ',text:'',control:{type:'microphone'}},
]}]});
const settle = () => new Promise<void>(resolve => setImmediate(resolve));
const chatStamp = (ts:number) => new Date(ts*1000).toLocaleString('ja',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'});
async function until(check: () => boolean, label: string) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (check()) return;
    await new Promise(resolve => setTimeout(resolve, 2));
  }
  assert.ok(check(), label);
}

function fakeDisplay() {
  let page: Record<string, any> = {};
  let eventHandler: ((event: EvenHubEvent) => void) | undefined;
  const frames: string[] = [], operations: string[] = [];
  const text = () => (page.textObject || []).map((item: any) => item.content || '').join('\n');
  const items = (): string[] => (page.listObject || []).flatMap((item: ListContainerProperty) => item.itemContainer?.itemName || []);
  const recordFrame = () => frames.push(text());
  const bridge = {
    onEvenHubEvent(callback: (event: EvenHubEvent) => void) { eventHandler = callback; return () => { eventHandler = undefined; }; },
    async getLocalStorage() { return ''; },
    async setLocalStorage(_key: string, _value: string) { return true; },
    async createStartUpPageContainer(value: Record<string, any>) { page = structuredClone(value); recordFrame(); return 0; },
    async rebuildPageContainer(value: Record<string, any>) {
      operations.push(value.listObject?.length ? 'rebuild:list' : 'rebuild:text');
      page = structuredClone(value); recordFrame(); return true;
    },
    async textContainerUpgrade(value: Record<string, any>) {
      const target = page.textObject?.find((item: any) => item.containerID === value.containerID && item.containerName === value.containerName);
      operations.push(target ? 'upgrade:valid' : 'upgrade:missing');
      if (!target) return false;
      target.content = value.content;if(value.textColor!==undefined)target.textColor=value.textColor;recordFrame(); return true;
    },
    async updateImageRawData(_value: unknown) { operations.push('image');return ImageRawDataUpdateResult.success; },
    async audioControl(_open = false) { return true; },
    async shutDownPageContainer() { return true; },
  };
  const menu = ():Array<{itemID:number; itemName:string}> => page.menuObject?.menuItems || [];
  return { bridge, frames, operations, text, items, menu, containers:()=>structuredClone(page.textObject||[]), emit: (event: unknown) => eventHandler?.(event as EvenHubEvent) };
}

function bodyGeometry(app:ReturnType<typeof fakeDisplay>){
  const containers=app.containers(),body=containers.find((c:any)=>c.containerName==='body');
  const input=containers.find((c:any)=>c.containerName==='input'),footer=containers.find((c:any)=>c.containerName==='footer');
  assert.ok(body,'a text page has a body');
  const rows=lineBudget(body.height,body);
  assert.equal(rows,glassBodyRows(footer?.content||'',input?.content));
  assert.ok(wrapLines(body.content,body.width).length<=rows,'every body line fits its actual container');
  assert.equal(body.yPosition,input?.height||0);
  assert.equal(body.height+(input?.height||0)+(footer?.height||0),288,'the body uses all remaining height');
  return {body,input,footer,rows};
}

async function appFixture(t: TestContext, snapshot = fixture(), virtualTime: boolean|number = false, settings:Partial<Settings>={}, savedSnapshot = snapshot) {
  const display = fakeDisplay();
  const cleanups:Array<()=>void>=[];
  const saved = JSON.stringify({ settings: { ...defaults, language: 'ja', relay: 'gadget', relayUrl: 'https://relay.example.test',
    relayToken: 'synthetic-navigation-test', configured: true, pollSeconds: 300, images: true,...settings }, snapshot: savedSnapshot,
    readIds: [], hiddenIds: [], selectedSpaceIds: ['test-space'] });
  display.bridge.getLocalStorage = async () => saved;
  const windowTarget = Object.assign(new EventTarget(), { flutter_inappwebview: {} });
  const documentTarget = Object.assign(new EventTarget(), { hidden: false, documentElement: { dataset: {} } });
  const memory = () => {
    const values = new Map<string, string>();
    return { getItem: (key: string) => values.get(key) || null, setItem: (key: string, value: string) => { values.set(key, value); }, removeItem: (key: string) => values.delete(key) };
  };
  const originals = new Map<string, PropertyDescriptor | undefined>();
  const install = (name: string, value: unknown) => {
    originals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  };
  const requests: RequestInit[] = [];
  const sent: RelayRequest[] = [];
  let nextSend = async () => new Response('{}', { status: 200 });
  let nextRead: (options: RequestInit) => Promise<Response> = async () => response(snapshot);
  let nextSonioxKey: (options: RequestInit) => Promise<Response> = async () => Response.json({api_key:'snx_temp_synthetic'});
  let readAttachment = async () => new Response('{}', {status:503});
  let attachmentReads = 0;
  install('window', windowTarget); install('document', documentTarget);
  install('localStorage', memory()); install('sessionStorage', memory());
  install('fetch', async (input: string | URL | Request, options: RequestInit = {}) => {
    if(String(input)==='https://api.github.com/gists/0123456789abcdef0123456789abcdef'){
      if(options.method==='PATCH'){
        const files=JSON.parse(String(options.body)).files;
        const name=Object.keys(files).find(name=>name.startsWith('muse-relay-request-'))!;
        sent.push(JSON.parse(files[name].content));return nextSend();
      }
      requests.push(options);const result=await nextRead(options);
      return result.ok?Response.json({files:{'g2muse-relay.json':{content:JSON.stringify(await result.json())}}}):result;
    }
    if(String(input)==='https://relay.example.test/v1/soniox-token')return nextSonioxKey(options);
    if(String(input)==='https://relay.example.test/v1/requests'){sent.push(JSON.parse(String(options.body)));return nextSend();}
    if(String(input).startsWith('https://relay.example.test/v1/files/')){attachmentReads++;return readAttachment();}
    assert.equal(String(input), 'https://relay.example.test/v1/snapshot', 'tests must never use a real network endpoint');
    requests.push(options); return nextRead(options);
  });
  if(virtualTime)t.mock.timers.enable({apis:['setTimeout','Date'],now:typeof virtualTime==='number'?virtualTime:10000});
  const controller = createController({ bridgeFactory: async () => display.bridge as unknown as EvenAppBridge });
  t.after(async () => {
    documentTarget.hidden = true; documentTarget.dispatchEvent(new Event('visibilitychange'));
    display.emit({ sysEvent: { eventType: 7 } }); windowTarget.dispatchEvent(new Event('pagehide'));
    for(const cleanup of cleanups)cleanup();
    await settle();
    for (const [name, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    }
  });
  const ready=()=>controller.state.connected&&display.items().includes('チャット');
  if(virtualTime){
    for(let step=0;step<20&&!ready();step++){t.mock.timers.tick(0);await settle();}
    assert.ok(ready(),'the restored app should open its root list');
  }else await until(ready, 'the restored app should open its root list');
  await settle();
  return {
    ...display, controller, requests, sent, document: documentTarget,
    onCleanup:(callback:()=>void)=>{cleanups.push(callback);},
    setSend: (handler: () => Promise<Response>) => { nextSend = handler; },
    setRead: (handler: (options: RequestInit) => Promise<Response>) => { nextRead = handler; },
    setSonioxKey: (handler: (options: RequestInit) => Promise<Response>) => { nextSonioxKey = handler; },
    setAttachment: (handler: () => Promise<Response>) => { readAttachment = handler; },
    attachmentReads: () => attachmentReads,
    overlay: (id?: number) => {
      display.emit({ sysEvent: { eventType: 4 } });
      if (id !== undefined) display.emit({ menuItemClickEvent: { itemID: id } });
      display.emit({ sysEvent: { eventType: 5 } });
    },
  };
}

for (const relay of ['gadget', 'gist'] as const) {
  test(`initial ${relay} history stays unread on Home until Chat is selected`, async t => {
    const live = fixture();
    const cached = relay === 'gist' ? structuredClone(live) : { messages: [], spaces: [] };
    live.messages.push({id:'offline-reply', from:'Muse', type:'text', text:'留守中の返信', ts:2});
    const app = await appFixture(t, live, true, {relay, gistId:'0123456789abcdef0123456789abcdef', githubToken:'synthetic-navigation-test'}, cached);
    await app.controller.refresh();
    assert.ok(app.items().includes('チャット'));
    assert.equal(app.controller.state.snapshot.messages.at(-1)?.id, 'offline-reply');
    assert.equal(app.controller.state.selectedMessageId, undefined);
    assert.deepEqual(app.controller.state.readIds, []);
    assert.ok(app.frames.every(frame => !frame.includes('留守中の返信')));

    app.emit({listEvent:{currentSelectItemIndex:0}});
    await settle();
    assert.match(app.text(), /留守中の返信/);
    assert.ok(app.controller.state.readIds.includes('offline-reply'));

    await app.controller.showGlassesMenu();
    live.messages.push({id:'new-reply', from:'Muse', type:'text', text:'起動後の新着', ts:3});
    await app.controller.refresh();
    assert.match(app.text(), /起動後の新着/);
  });
}

test('the first successful read of a replacement relay establishes its history even after a network error', async t => {
  const app = await appFixture(t, fixture(), true);
  await app.controller.saveSettings({...app.controller.state.settings, relayToken:'replacement-test-token'});
  app.setRead(async () => new Response('{}', {status:503}));
  await assert.rejects(app.controller.refresh(), /HTTP 503/);

  const live = fixture();
  live.messages.push({id:'other-history', from:'Muse', type:'text', text:'接続先の履歴', ts:2});
  app.setRead(async () => response(live));
  await app.controller.refresh();
  assert.ok(app.items().includes('チャット'));
  assert.deepEqual(app.controller.state.readIds, []);

  app.setRead(async () => new Response('{}', {status:503}));
  await assert.rejects(app.controller.refresh(), /HTTP 503/);
  live.messages.push({id:'after-error', from:'Muse', type:'text', text:'復旧後の新着', ts:3});
  app.setRead(async () => response(live));
  await app.controller.refresh();
  assert.match(app.text(), /復旧後の新着/);
});

test('registered spaces keep user order through refresh, persist removals, and can be added again',async t=>{
  const snapshot=fixture();snapshot.spaces.push({...snapshot.spaces[0]!,id:'second',title:'Second'});
  const app=await appFixture(t,snapshot,true);let saved='';
  app.bridge.setLocalStorage=async(_key,value)=>{saved=value;return true;};
  await app.controller.selectSpaces(['second','test-space','second']);
  app.emit({listEvent:{currentSelectItemIndex:1}});await settle();assert.deepEqual(app.items(),['Second',snapshot.spaces[0]!.title]);
  await app.controller.refresh();assert.deepEqual(app.items(),['Second',snapshot.spaces[0]!.title]);
  await app.controller.showSpace('second');await app.controller.selectSpaces(['test-space']);
  assert.deepEqual(app.items(),[snapshot.spaces[0]!.title]);
  assert.deepEqual(JSON.parse(saved).selectedSpaceIds,['test-space']);
  await app.controller.refresh();assert.equal(app.controller.state.snapshot.spaces.length,2,'unregistering does not delete Muse exports');
  assert.deepEqual(app.controller.state.selectedSpaceIds,['test-space']);
  await app.controller.selectSpaces(['test-space','second']);assert.deepEqual(app.items(),[snapshot.spaces[0]!.title,'Second']);
});

test('an unavailable avatar keeps the home menu usable and retries with backoff or explicit refresh',async t=>{
  const snapshot=fixture(),app=await appFixture(t,snapshot,true);
  snapshot.profile={name:'Test Muse',avatar_file:'avatar.png',mime_type:'image/png',updated_at:1};
  await app.controller.refresh();await settle();
  assert.equal(app.controller.state.avatarStatus,'error');assert.deepEqual(app.items(),['チャット','スペース','使用状況確認','設定']);
  const attempts=app.attachmentReads();t.mock.timers.tick(10000);await settle();assert.equal(app.attachmentReads(),attempts,'a failed job must not loop');
  t.mock.timers.tick(290000);await settle();assert.equal(app.attachmentReads(),attempts+1,'periodic refresh retries a transient download failure');
  await app.controller.refresh();await settle();assert.equal(app.attachmentReads(),attempts+2);
  await app.controller.saveSettings({...app.controller.state.settings,images:false});assert.equal(app.controller.state.avatarStatus,'none');
});

test('home clock rolls over at midnight without rebuilding the menu or delaying auto-hide and stops offscreen',async t=>{
  const app=await appFixture(t,fixture(),new Date(2026,10,17,23,59,55).getTime());
  const header=()=>app.containers().find((c:any)=>c.containerName==='header');
  assert.match(header().content,/2026\/11\/17.*23:59/);assert.equal(header().textColor,4);
  assert.deepEqual(app.items(),['チャット','スペース','使用状況確認','設定']);
  await app.controller.saveSettings({...app.controller.state.settings,autoHideSeconds:10});
  const rebuilds=app.operations.filter(op=>op==='rebuild:list').length;
  app.document.hidden=true;app.document.dispatchEvent(new Event('visibilitychange'));
  t.mock.timers.tick(5000);await settle();
  assert.match(header().content,/2026\/11\/18.*00:00/);
  assert.equal(app.operations.filter(op=>op==='rebuild:list').length,rebuilds,'clock updates must preserve native menu selection');
  t.mock.timers.tick(5000);await settle();assert.equal(app.controller.state.displaySleeping,true,'clock ticks do not extend auto-hide');
  assert.equal(app.text().trim(),'');let frames=app.frames.length;
  t.mock.timers.tick(60000);await settle();assert.equal(app.frames.length,frames,'hidden display stays empty');
  await app.controller.saveSettings({...app.controller.state.settings,autoHideSeconds:0});
  await app.controller.restoreDisplay();assert.match(header().content,/00:01/);
  app.emit({sysEvent:{eventType:4}});frames=app.frames.length;
  t.mock.timers.tick(60000);await settle();assert.equal(app.frames.length,frames,'clock pauses for the contextual overlay');
  app.emit({sysEvent:{eventType:5}});await settle();assert.match(header().content,/00:02/);
  app.emit({listEvent:{currentSelectItemIndex:0}});await settle();assert.equal(header(),undefined);
  frames=app.frames.length;t.mock.timers.tick(60000);await settle();assert.equal(app.frames.length,frames,'chat has no clock updates');
  await app.controller.showGlassesMenu();assert.match(header().content,/00:03/);
  app.emit({sysEvent:{eventType:7}});frames=app.frames.length;
  t.mock.timers.tick(60000);await settle();assert.equal(app.frames.length,frames,'exit stops the clock');
});

test('paired chat keeps input dim, replies and UI bright, and preserves paging, hidden state and single-message access',async t=>{
  const snapshot=fixture();
  snapshot.messages=[{id:'ask',from:'You',type:'text',text:'質問の本文'.repeat(30),ts:1},
    {id:'reply',from:'Muse',type:'text',text:Array.from({length:14},(_,i)=>`回答 ${i+1}`).join('\n'),reply_to:'ask',ts:2},
    {id:'ask2',from:'You',type:'text',text:'次の質問',ts:3},
    {id:'reply2',from:'Muse',type:'text',text:'次の回答',reply_to:'ask2',ts:4}];
  const app=await appFixture(t,snapshot,true);
  await app.controller.showMessage('reply');
  const part=(name:string)=>app.containers().find((c:any)=>c.containerName===name);
  assert.equal(part('input').textColor,1);assert.equal(part('body').textColor,4);assert.equal(part('footer').textColor,4);
  assert.match(part('input').content,/あなた:.*質問/s);assert.match(part('input').content,/…$/);
  assert.ok(part('input').content.startsWith(`あなた: ${chatStamp(1)} · `));
  assert.equal(wrapLines(part('input').content).length,2);assert.equal(part('input').height,2*G2_LINE_HEIGHT);
  const longInputBodyHeight=bodyGeometry(app).body.height;
  assert.match(part('footer').content,/タップ: 次のページ · 2回: ホーム/);
  const question=part('input').content,first=part('body').content,total=Number(part('footer').content.match(/^\d+\/(\d+)/)![1]),read=[first];
  for(let index=1;index<total;index++){
    app.emit({sysEvent:{}});await settle();assert.equal(part('input').content,question);
    read.push(bodyGeometry(app).body.content);
  }
  assert.equal(read.join('\n'),wrapLines(`Muse: ${snapshot.messages[1]!.text}`).join('\n'),'paging keeps every reply line');
  assert.doesNotMatch(part('footer').content,/次のページ/,'the final page must not advertise a nonexistent next page');
  assert.match(part('footer').content,/2回タップ: ホーム/);
  app.emit({sysEvent:{}});await settle();assert.equal(part('body').content,first,'the existing final-page wrap is preserved');
  app.emit({textEvent:{eventType:1}});await settle();assert.match(part('body').content,/次の回答/);
  assert.equal(part('input').content,`あなた: ${chatStamp(3)} · 次の質問`);
  assert.equal(part('input').height,G2_LINE_HEIGHT);assert.ok(bodyGeometry(app).body.height>longInputBodyHeight);
  assert.doesNotMatch(part('footer').content,/次のページ/,'a one-page answer only shows the home gesture');
  await app.controller.saveSettings({...app.controller.state.settings,chatLayout:'single'});await settle();assert.equal(part('input'),undefined);
  app.emit({textEvent:{eventType:2}});await settle();assert.match(app.text(),/次の質問/);assert.equal(part('body').textColor,1);
  await app.controller.showSpace('test-space');assert.equal(part('body').textColor,4,'brightness must reset when a dim container is reused for UI');
  await app.controller.saveSettings({...app.controller.state.settings,chatLayout:'exchange',autoHideSeconds:5});
  await app.controller.showMessage('reply');t.mock.timers.tick(5000);await settle();
  assert.equal(app.text().trim(),'');assert.equal(part('input'),undefined,'auto-hide removes both chat panes');
  await app.controller.restoreDisplay();assert.equal(part('input').textColor,1);assert.equal(part('body').textColor,4);
});

test('G2 chat uses the original input time for a transcript and the latest message time for a standalone reply',async t=>{
  const snapshot=fixture();
  snapshot.messages=[
    {id:'ask',from:'You',type:'voice-note',text:'',ts:60},
    {id:'transcript',from:'You',type:'text',text:'音声の質問',reply_to:'ask',ts:120},
    {id:'reply',from:'Muse',type:'text',text:'回答',reply_to:'ask',ts:180},
    {id:'standalone',from:'Muse',type:'text',text:'単独の回答',ts:240},
  ];
  const app=await appFixture(t,snapshot);
  await app.controller.showMessage('reply');
  let frame=bodyGeometry(app);
  assert.equal(frame.input.content,`あなた: ${chatStamp(60)} · 音声の質問`);
  assert.equal(frame.body.content,'Muse: 回答');
  await app.controller.showMessage('standalone');
  frame=bodyGeometry(app);
  assert.equal(frame.input,undefined);
  assert.equal(frame.body.content,`Muse · ${chatStamp(240)}\n単独の回答`);
  snapshot.messages[3]!.ts=300;
  await app.controller.refresh();
  assert.equal(bodyGeometry(app).body.content,`Muse · ${chatStamp(300)}\n単独の回答`);
});

test('all display languages page the complete reply using the actual input and footer geometry',async t=>{
  const snapshot=fixture(),reply=Array.from({length:96},(_,i)=>`Line ${String(i+1).padStart(3,'0')}`).join('\n');
  snapshot.messages=[{id:'ask',from:'You',type:'text',text:'Short input',ts:1},
    {id:'reply',from:'Muse',type:'text',text:reply,reply_to:'ask',ts:2}];
  const app=await appFixture(t,snapshot);
  for(const [index,locale] of locales.entries()){
    const long=index%2===1;
    app.controller.state.snapshot.messages.find(m=>m.id==='ask')!.text=long?'A longer input '.repeat(30):'Short input';
    await app.controller.saveSettings({...app.controller.state.settings,language:locale.code});
    await app.controller.showMessage('reply');
    const first=bodyGeometry(app),total=Number(first.footer.content.match(/^\d+\/(\d+)/)![1]);
    assert.equal(first.input.height,(long?2:1)*G2_LINE_HEIGHT,locale.code);
    assert.ok(total>=10,'exercise two-digit page counts');
    const read:string[]=[];
    for(let page=0;page<total;page++){
      const frame=bodyGeometry(app);read.push(frame.body.content);
      assert.match(frame.footer.content,new RegExp(`^${page+1}/${total}(?: |\\n)`),locale.code);
      assert.doesNotMatch(frame.body.content,/…$/,'body pagination must not summarize a page');
      if(page<total-1){app.emit({sysEvent:{}});await settle();}
    }
    assert.equal(read.join('\n'),wrapLines(`Muse: ${reply}`).join('\n'),locale.code);
  }
});

test('photo pages omit input and captions until the following chat or Space text page',async t=>{
  const original=Glasses.prototype.show,photos:Array<{body:string;footer:string;style:unknown}>=[];
  t.mock.method(Glasses.prototype,'show',async function(this:Glasses,...args:Parameters<Glasses['show']>){
    if(args[3]){photos.push({body:args[1],footer:args[2]||'',style:args[5]});return;}
    await original.apply(this,args);
  });
  const snapshot=fixture(),asset={mime:'image/png',name:'synthetic.png',data_base64:'c3ludGhldGlj'};
  snapshot.messages=[{id:'ask',from:'You',type:'text',text:'画像の質問',ts:1},
    {id:'reply',from:'Muse',type:'image',text:'画像の説明をここで読む',reply_to:'ask',ts:2}];
  const app=await appFixture(t,snapshot);
  app.controller.state.snapshot.messages.find(m=>m.id==='reply')!.image=asset;
  await app.controller.showMessage('reply');
  assert.equal(photos.length,1);assert.equal(photos[0]!.body,'');assert.equal(photos[0]!.style,undefined);
  assert.match(photos[0]!.footer,/^1\/2/);
  app.emit({sysEvent:{}});await settle();
  let frame=bodyGeometry(app);assert.match(frame.body.content,/画像の説明をここで読む/);assert.match(frame.input.content,/画像の質問/);
  app.controller.state.snapshot.spaces[0]!.items[0]!.image=asset;
  await app.controller.showSpace('test-space');
  assert.equal(photos.length,2);assert.equal(photos[1]!.body,'');assert.equal(photos[1]!.style,undefined);
  app.emit({sysEvent:{}});await settle();
  frame=bodyGeometry(app);assert.match(frame.body.content,/テストカードの本文/);assert.equal(frame.input,undefined);
});

test('a space image download cannot replace a newer dashboard image with the same file name', async t => {
  const snapshot = fixture();
  const item = snapshot.spaces[0]!.items[0]!;
  item.image_file = 'map.png';
  item.ts = 1;
  const app = await appFixture(t, snapshot);
  const download = deferred<Response>();
  app.setAttachment(() => download.promise);
  const loading = app.controller.loadSpaceImage('test-space', item.id);
  await until(() => app.attachmentReads() === 1, 'the phone should fetch the referenced image');
  item.ts = 2;
  await app.controller.refresh();
  download.resolve(Response.json({mime:'image/png', data_base64:'YQ==', name:'old.png'}));
  await loading;
  assert.equal(app.controller.state.snapshot.spaces[0]!.items[0]!.image, undefined);
  app.setAttachment(async () => Response.json({mime:'image/png', data_base64:'Yg==', name:'current.png'}));
  await app.controller.loadSpaceImage('test-space', item.id);
  assert.equal(app.controller.state.snapshot.spaces[0]!.items[0]!.image?.name, 'current.png');
  assert.equal(app.sent.length, 0);
});

test('Gist news lists fit native UTF-8 labels and open the full selected item', async t => {
  const snapshot = fixture();
  const space = snapshot.spaces[0]!;
  space.title = 'ニュース取得';
  space.layout = 'list';
  space.items = [
    '全国の駅で年末に向けた混雑対策が始まり各社が臨時列車を増発へ',
    '自治体が進める防災情報の多言語化に新たな地域の実証事業が参加',
    '新型気象衛星が観測を開始し大雨の予測精度向上に向けた運用を試験',
    '広がる再生可能エネルギー利用で地域の電力供給を支える事業が始動',
    '地域の図書館が高齢者や子ども向けに新しい移動図書サービスを開始',
  ].map((title, index) => ({ id: `news-${index}`, title, text: `ニュース本文 ${index + 1}` }));
  const app = await appFixture(t, snapshot, false, {
    relay: 'gist', gistId: '0123456789abcdef0123456789abcdef', githubToken: 'synthetic-navigation-test',
  }, { messages: [], spaces: [] });
  const rebuild = app.bridge.rebuildPageContainer;
  t.mock.method(app.bridge, 'rebuildPageContainer', async (value: Parameters<typeof rebuild>[0]) => {
    const lists: ListContainerProperty[] = value.listObject ?? [];
    const labels = lists.flatMap(list => list.itemContainer?.itemName ?? []);
    if (labels.some(label => Buffer.byteLength(label, 'utf8') > 63)) return false;
    return rebuild(value);
  });

  await app.controller.refresh();
  await app.controller.showSpace(space.id);
  const labels = app.items();
  assert.equal(labels.length, 5);
  labels.forEach((label, index) => {
    assert.ok(label.endsWith('…'));
    assert.ok(space.items[index]!.title.startsWith(label.slice(0, -1)));
  });

  app.emit({ listEvent: { containerID: 3, currentSelectItemIndex: 2 } });
  const item = space.items[2]!;
  await until(() => app.text().includes(item.text), 'tap opens the selected news item');
  assert.ok(bodyGeometry(app).body.content.replaceAll('\n', '').includes(item.title));
  assert.equal(app.sent.length, 0, 'a read-only item does not send a request');
  app.emit({ sysEvent: { eventType: 3 } });
  await until(() => app.items().length === 5, 'double-tap returns to the news list');
  assert.deepEqual(app.items(), labels);
});

test('space lists operate buttons, sliders and choices with explicit sends and local cancel',async t=>{
  const app=await appFixture(t,interactiveFixture());
  await app.controller.showSpace('test-space');assert.equal(app.items().length,5);
  app.emit({listEvent:{containerID:3}});await until(()=>app.text().includes('予定の本文'),'read a list item');
  app.emit({sysEvent:{eventType:3}});await until(()=>app.items().length===5,'back returns to items');
  app.emit({listEvent:{currentSelectItemIndex:2}});await until(()=>app.text().includes('25 分'),'slider editor');
  app.emit({textEvent:{eventType:1}});await until(()=>app.text().includes('30 分'),'swipe changes the draft');
  await app.controller.refresh();assert.match(app.text(),/30 分/,'polling must not reset an unsent edit');
  app.emit({sysEvent:{eventType:3}});await until(()=>app.items().length===5,'cancel returns to list');assert.equal(app.sent.length,0);
  app.emit({listEvent:{currentSelectItemIndex:2}});await until(()=>app.text().includes('25 分'),'cancel discarded the draft');
  app.emit({textEvent:{eventType:1}});await until(()=>app.text().includes('30 分'),'adjust again');
  app.emit({sysEvent:{}});await until(()=>app.controller.state.spaceAction?.status==='sent','send once');
  assert.deepEqual(app.sent[0]!.space_action,{item_id:'slider',type:'slider',value:30});assert.equal(app.sent[0]!.kind,'space');
  await until(()=>app.items().length===5,'after sending return to list');
  app.emit({listEvent:{currentSelectItemIndex:3}});await until(()=>app.items().includes('詳しく'),'choice list');
  app.emit({listEvent:{currentSelectItemIndex:1}});await until(()=>app.sent.length===2&&!app.controller.state.busy,'choice sends');
  assert.deepEqual(app.sent[1]!.space_action,{item_id:'choice',type:'choice',value:'full'});
  await until(()=>app.items().length===5,'list again');
  app.setSend(async()=>new Response('{}',{status:503}));
  app.emit({listEvent:{currentSelectItemIndex:1}});await until(()=>app.controller.state.spaceAction?.status==='error','visible action error');
  app.setSend(async()=>new Response('{}'));app.emit({sysEvent:{}});
  await until(()=>app.controller.state.spaceAction?.status==='sent','retry accepted');
  assert.equal(app.sent[2]!.id,app.sent[3]!.id,'ambiguous failure retries the same id');
});

test('slider track fills the display at a constant width and Space rows keep useful Latin descriptions',async t=>{
  const snapshot=interactiveFixture(),description='a b c d e f g h i j k l m n o p q r s t';
  snapshot.spaces[0]!.items[0]!.title='A';snapshot.spaces[0]!.items[0]!.text=description;
  snapshot.spaces[0]!.items[2]!.control={type:'slider',min:0,max:100,step:50,value:50};
  const app=await appFixture(t,snapshot);await app.controller.showSpace('test-space');
  assert.ok(app.items()[0]!.includes(description),'the controller does not cut the subtitle at 24 characters');
  await app.controller.activateSpaceItem('test-space','slider');
  const track=()=>bodyGeometry(app).body.content.match(/^\[-*O-*\]$/m)![0];
  const middle=track();app.emit({textEvent:{eventType:2}});await settle();const min=track();
  app.emit({textEvent:{eventType:1}});await settle();app.emit({textEvent:{eventType:1}});await settle();const max=track();
  const widths=[min,middle,max].map(value=>getTextWidth(value));
  assert.ok(widths[0]!>550&&widths[0]!<=576);assert.deepEqual(widths,[widths[0],widths[0],widths[0]]);
  assert.equal(min.indexOf('O'),1);assert.equal(max.indexOf('O'),max.length-2);
  assert.equal(middle.indexOf('O'),(middle.length-1)/2,'the middle value uses the middle cell');
  assert.equal(app.sent.length,0,'moving the thumb does not send');
});

test('phone slider keeps the relay receipt when the glasses reject the result display',async t=>{
  const app=await appFixture(t,interactiveFixture());
  const original=app.bridge.rebuildPageContainer;
  let resultDisplayFailed=false;
  t.mock.method(app.bridge,'rebuildPageContainer',async (value: Parameters<typeof original>[0])=>{
    if(value.listObject?.length){resultDisplayFailed=true;return false;}
    return original(value);
  });
  let completeSend:(response: Response)=>void=()=>{};
  app.setSend(()=>new Promise(resolve=>{completeSend=resolve;}));
  const pending=app.controller.submitSpaceAction('test-space','slider',30);
  await until(()=>app.sent.length===1&&app.text().includes('操作を送信中'),'pending feedback on the glasses');
  completeSend(new Response('{}',{status:202}));
  await pending;
  await until(()=>resultDisplayFailed,'the return to the list was rejected');
  assert.deepEqual(app.sent[0]!.space_action,{item_id:'slider',type:'slider',value:30});
  assert.equal(app.controller.state.spaceAction?.status,'sent');
  assert.equal(app.sent.length,1);
});

test('space microphone keeps its target and cancellation never sends',async t=>{
  const app=await appFixture(t,interactiveFixture());
  await app.controller.showSpace('test-space');
  app.emit({listEvent:{currentSelectItemIndex:4}});
  await until(()=>app.controller.state.recording&&app.text().includes('メモ'),'the selected microphone opens and displays the Space item');
  assert.match(app.text(),/メモ/);
  app.emit({audioEvent:{audioPcm:new Uint8Array(24000)}});
  app.emit({sysEvent:{eventType:3}});await until(()=>!app.controller.state.recording&&!app.controller.state.busy,'cancel capture');
  assert.equal(app.sent.length,0);
  await until(()=>app.items().length===5,'back after cancellation');
  app.emit({listEvent:{currentSelectItemIndex:4}});await until(()=>app.controller.state.recording,'record again');
  app.emit({audioEvent:{audioPcm:new Uint8Array(24000)}});
  app.document.hidden=true;app.document.dispatchEvent(new Event('visibilitychange'));
  app.emit({sysEvent:{eventSource:2}});await until(()=>app.sent.length===1&&!app.controller.state.busy,'ring sends in background');
  assert.equal(app.sent[0]!.space_id,'test-space');assert.deepEqual(app.sent[0]!.space_action,{item_id:'mic',type:'microphone'});
  assert.equal(app.sent[0]!.audio?.mime,'audio/wav');
});

test('contextual list switching keeps the parent list and long confirmations require the final page',async t=>{
  const snapshot=interactiveFixture(),confirm=Array.from({length:10},(_,i)=>`確認 ${i+1}`).join('\n');
  snapshot.spaces[0]!.items[1]!.control={type:'button',confirm};
  const app=await appFixture(t,snapshot);await app.controller.showSpace('test-space');
  app.overlay(8);await until(()=>app.text().includes('予定の本文'),'contextual card view');
  app.overlay(9);await until(()=>app.items().length===5,'contextual items list');
  app.emit({listEvent:{}});await until(()=>app.text().includes('予定の本文'),'open text');
  app.emit({sysEvent:{eventType:3}});await until(()=>app.items().length===5,'return to the actual parent list');
  app.emit({listEvent:{currentSelectItemIndex:1}});await until(()=>app.text().includes('確認 1'),'show confirmation');
  const read=[bodyGeometry(app).body.content];
  while(!bodyGeometry(app).footer.content.includes('タップ: 実行')){
    assert.equal(app.sent.length,0);app.emit({sysEvent:{}});await settle();read.push(bodyGeometry(app).body.content);
  }
  assert.equal(read.join('\n'),wrapLines(`要約\n\n${confirm}`).join('\n'));
  assert.equal(app.sent.length,0);
  app.emit({sysEvent:{}});await until(()=>app.sent.length===1,'final tap runs the button');
});

test('long control cards and slider titles remain readable before a tap can send',async t=>{
  const snapshot=interactiveFixture(),card=Array.from({length:25},(_,i)=>`詳細 ${i+1}`).join('\n'),title=Array.from({length:12},(_,i)=>`Title${i+1}`).join('\n');
  snapshot.spaces[0]!.items[1]!.text=card;snapshot.spaces[0]!.items[2]!.title=title;
  const app=await appFixture(t,snapshot);await app.controller.showSpace('test-space','run');
  const read=[bodyGeometry(app).body.content];
  while(!bodyGeometry(app).footer.content.includes('タップ: 選択')){
    assert.equal(app.sent.length,0);app.emit({sysEvent:{}});await settle();read.push(bodyGeometry(app).body.content);
  }
  assert.equal(read.join('\n'),wrapLines(`要約\n${card}\n\n実行`).join('\n'));
  assert.equal(app.sent.length,0);app.emit({sysEvent:{}});await until(()=>app.sent.length===1&&!app.controller.state.busy,'card sends after its last page');
  await app.controller.activateSpaceItem('test-space','slider');
  const sliderRead=[bodyGeometry(app).body.content];
  assert.ok(!bodyGeometry(app).footer.content.includes('タップ: 送信'),'a long title requires more than one page');
  while(!bodyGeometry(app).footer.content.includes('タップ: 送信')){
    assert.equal(app.sent.length,1);app.emit({sysEvent:{}});await settle();sliderRead.push(bodyGeometry(app).body.content);
  }
  const track=sliderRead.join('\n').match(/^\[-*O-*\]$/m)![0];
  assert.equal(sliderRead.join('\n'),wrapLines(`${title}\n\n25 分\n${track}\n5 — 60\nスワイプ: 値を調整`).join('\n'));
  assert.equal(app.sent.length,1);app.emit({sysEvent:{}});await until(()=>app.sent.length===2,'slider sends after its last page');
  assert.deepEqual(app.sent[1]!.space_action,{item_id:'slider',type:'slider',value:25});
});

test('long space lists expose every item and reject a changed control before sending',async t=>{
  const snapshot=interactiveFixture();
  for(let n=5;n<50;n++)snapshot.spaces[0]!.items.push({id:`item-${n}`,title:`項目 ${n}`,text:`本文 ${n}`});
  const app=await appFixture(t,snapshot);await app.controller.showSpace('test-space');
  assert.equal(app.items().length,19);app.emit({listEvent:{currentSelectItemIndex:18}});
  await until(()=>app.items()[0]?.startsWith('項目 18'),'second list page');assert.equal(app.items().length,20);
  app.emit({listEvent:{currentSelectItemIndex:19}});await until(()=>app.items()[0]?.startsWith('項目 36'),'third list page');
  assert.ok(app.items().some((label:string)=>label.startsWith('項目 49')));
  await app.controller.activateSpaceItem('test-space','slider');
  snapshot.spaces[0]!.items[2]!.control={type:'slider',min:40,max:60,step:5,value:40};
  await app.controller.refresh();app.emit({sysEvent:{}});
  await until(()=>app.text().includes('更新されています'),'stale edit is visible');assert.equal(app.sent.length,0);
});

test('speaker selection filters Muse recordings without changing timing, defaults or phone audio',async t=>{
  const app=await appFixture(t);
  const parts=['self','other','unknown',undefined].map((speakerRole,index)=>({speakerRole,audioPcm:new Uint8Array(24000).fill(index+1)}));
  const choices=[{speakerFilter:'all',mic:'glasses'},{speakerFilter:'self',mic:'glasses'},
    {speakerFilter:'classified',mic:'glasses'},{speakerFilter:'self-plus',mic:'glasses'},{speakerFilter:'self',mic:'phone'}] as const;
  assert.equal(app.controller.state.settings.speakerFilter,'self-plus');
  for(const choice of choices){
    await app.controller.saveSettings({...app.controller.state.settings,...choice});
    await app.controller.toggleRecording();
    for(const audio of parts)app.emit({audioEvent:{...audio,source:choice.mic}});
    await app.controller.toggleRecording();
    const sent=app.sent.at(-1)!;
    const actual=Buffer.from(sent.audio!.data_base64,'base64');
    const expected=Buffer.concat(parts.map(audio=>Buffer.from(choice.mic==='phone'||choice.speakerFilter==='all'||choice.speakerFilter===audio.speakerRole
      ||(choice.speakerFilter==='classified'&&(audio.speakerRole==='self'||audio.speakerRole==='other'))
      ||(choice.speakerFilter==='self-plus'&&audio.speakerRole!=='other')
      ?audio.audioPcm:new Uint8Array(audio.audioPcm.length))));
    assert.equal(actual.readUInt32LE(40),expected.length,'WAV duration includes muted frames');
    assert.deepEqual(actual.subarray(44),expected,`${choice.mic} / ${choice.speakerFilter}`);
  }
  assert.ok(parts.every((audio,index)=>audio.audioPcm.every(byte=>byte===index+1)),'SDK buffers are never changed');
  await app.controller.saveSettings({...app.controller.state.settings,mic:'glasses',speakerFilter:'self'});
  await app.controller.toggleRecording();
  app.emit({audioEvent:{audioPcm:new Uint8Array(24000).fill(9)}});
  await app.controller.toggleRecording();
  assert.equal(app.sent.length,choices.length,'unclassified audio cannot become a selected-speaker request');
  assert.match(app.controller.state.notice,/話者を判定できません/);
});

test('relay transcription sends G2 captions during a hold and submits only the final text',async t=>{
  const original=globalThis.WebSocket, phoneToken='p'.repeat(40);
  const frames:Buffer[]=[];
  let socket:Socket|undefined, mic=false;
  class Socket {
    static OPEN=1; readyState=0; bufferedAmount=0;
    onopen?:()=>void; onclose?:()=>void; onmessage?:(event:{data:string})=>void;
    constructor(url:string,protocols:string[]){
      assert.equal(url,'wss://relay.example.test/v1/voice/live');
      assert.deepEqual(protocols,['muse-relay-voice',phoneToken]);
      socket=this;
    }
    open(){this.readyState=1;this.onopen?.();}
    caption(text:string,finished=false){this.onmessage?.({data:JSON.stringify({tokens:[{text,is_final:finished}],finished})});}
    send(value:string|ArrayBuffer){
      if(value instanceof ArrayBuffer)frames.push(Buffer.from(value));
      else if(value==='')this.caption('電車の予定を確認',true);
      else assert.deepEqual(JSON.parse(value).language_hints,['ja']);
    }
    close(){this.readyState=3;this.onclose?.();}
  }
  globalThis.WebSocket=Socket as unknown as typeof WebSocket;
  t.after(()=>{globalThis.WebSocket=original;});
  const app=await appFixture(t,{...fixture(),capabilities:{audio:true,images:false,spaces:true,live_transcription:true}},true,
    {voice:'muse',mic:'glasses',speakerFilter:'self-plus',relayToken:phoneToken});
  app.setSonioxKey(async()=>assert.fail('relay transcription must not ask for a direct key'));
  app.bridge.audioControl=async(open=false)=>{mic=open;return true;};

  app.emit({sysEvent:{eventType:9}});await settle();
  assert.equal(mic,true);
  app.emit({audioEvent:{audioPcm:new Uint8Array(19200).fill(19),speakerRole:'unknown'}});
  app.emit({audioEvent:{audioPcm:new Uint8Array(3200).fill(99),speakerRole:'other'}});
  assert.deepEqual(frames,[]);
  socket!.open();await settle();
  assert.deepEqual(Buffer.concat(frames),Buffer.concat([Buffer.alloc(19200,19),Buffer.alloc(3200)]));
  socket!.caption('電車の予定');
  t.mock.timers.tick(400);await settle();
  assert.equal(app.controller.state.transcript,'電車の予定');
  assert.match(app.text(),/電車の予定/);
  assert.equal(mic,true);
  assert.deepEqual(app.sent,[]);

  const ack=deferred<Response>();app.setSend(()=>ack.promise);
  app.emit({sysEvent:{eventType:10}});await settle();
  assert.equal(mic,false);
  assert.equal(app.sent[0]?.text,'電車の予定を確認');
  assert.equal(app.sent[0]?.audio,undefined);
  const id=app.sent[0]!.id;
  app.setRead(async()=>response({...fixture(),messages:[
    {id:'answer',reply_to:id,from:'Muse',type:'text',text:'電車は10時です',ts:11},
    {id:'receipt',reply_to:id,from:'Relay',type:'text',text:'受付済み',ts:12},
  ]}));
  await app.controller.refresh();
  ack.resolve(new Response('{}'));await settle();
  assert.match(app.text(),/電車は10時です/);
  assert.ok(app.frames.every(frame=>!frame.includes('応答を待っています')));
  assert.equal(app.controller.state.snapshot.messages.find(message=>message.id===app.sent[0]!.id)?.text,'電車の予定を確認');
});

test('space microphone filters audio before Soniox and keeps the selected item',async t=>{
  const original=globalThis.WebSocket;
  const audioFrames:Uint8Array[]=[];
  class Socket{
    static OPEN=1;readyState=1;bufferedAmount=0;
    onopen?:()=>void;onmessage?:(event:{data:string})=>void;onclose?:()=>void;
    constructor(){queueMicrotask(()=>this.onopen?.());}
    send(value:unknown){
      if(value instanceof ArrayBuffer){
        const pcm=new Uint8Array(value);audioFrames.push(pcm);
        if(pcm.some(byte=>byte!==0))this.onmessage?.({data:JSON.stringify({tokens:[{text:'買い物',is_final:false}]})});
      }
      if(value==='')this.onmessage?.({data:JSON.stringify({tokens:[{text:'買い物メモ',is_final:true}],finished:true})});
    }
    close(){this.readyState=3;this.onclose?.();}
  }
  globalThis.WebSocket=Socket as unknown as typeof WebSocket;t.after(()=>{globalThis.WebSocket=original;});
  const app=await appFixture(t,interactiveFixture());
  await app.controller.saveSettings({...app.controller.state.settings,voice:'soniox',speakerFilter:'self'});
  await app.controller.activateSpaceItem('test-space','mic');
  app.emit({audioEvent:{audioPcm:new Uint8Array(24000).fill(2),speakerRole:'other'}});
  app.emit({audioEvent:{audioPcm:new Uint8Array(24000).fill(3),speakerRole:'unknown'}});
  assert.equal(app.controller.state.transcript,'');
  app.emit({audioEvent:{audioPcm:new Uint8Array(24000).fill(1),speakerRole:'self'}});assert.equal(app.controller.state.transcript,'買い物');
  assert.deepEqual(audioFrames,[new Uint8Array(24000),new Uint8Array(24000),new Uint8Array(24000).fill(1)]);
  await app.controller.toggleRecording();
  assert.equal(app.sent[0]!.text,'買い物メモ');assert.equal(app.sent[0]!.audio,undefined);
  assert.deepEqual(app.sent[0]!.space_action,{item_id:'mic',type:'microphone'});
});

test('live recording shows the latest recognized lines without rebuilding its layout',async t=>{
  const original=globalThis.WebSocket;
  let socket:Socket|undefined;
  class Socket{
    static OPEN=1;readyState=1;bufferedAmount=0;
    onopen?:()=>void;onmessage?:(event:{data:string})=>void;onclose?:()=>void;
    constructor(){socket=this;queueMicrotask(()=>this.onopen?.());}
    send(){}
    close(){this.readyState=3;this.onclose?.();}
  }
  globalThis.WebSocket=Socket as unknown as typeof WebSocket;t.after(()=>{globalThis.WebSocket=original;});
  const app=await appFixture(t,fixture(),true),microphone:boolean[]=[];
  app.bridge.audioControl=async(open=false)=>{microphone.push(open);return true;};
  await app.controller.saveSettings({...app.controller.state.settings,voice:'soniox'});
  await app.controller.toggleRecording();
  const geometry=()=>app.containers().map((c:any)=>[c.containerName,c.xPosition,c.yPosition,c.width,c.height]);
  const initial=geometry(),rebuilds=app.operations.filter(op=>op==='rebuild:text').length;
  for(const length of [1,32,40]){
    const transcript=Array.from({length},(_,i)=>`発話 ${i+1}`).join('\n');
    socket!.onmessage?.({data:JSON.stringify({tokens:[{text:transcript,is_final:false}]})});
    t.mock.timers.tick(400);await settle();
    const frame=bodyGeometry(app);
    assert.equal(frame.input,undefined);assert.match(frame.body.content,new RegExp(`発話 ${length}$`));
    if(length>frame.rows)assert.doesNotMatch(frame.body.content,/(?:^|\n)発話 1(?:\n|$)/,'old lines scroll out rather than hiding new words');
    assert.deepEqual(geometry(),initial);assert.equal(app.operations.filter(op=>op==='rebuild:text').length,rebuilds);
    assert.deepEqual(microphone,[true],'transcript updates do not restart the microphone');
  }
  app.emit({sysEvent:{eventType:3}});await settle();
  assert.equal(app.controller.state.recording,false);assert.deepEqual(microphone,[true,false]);assert.equal(app.sent.length,0);
});

for (const auth of ['api-key','token-server'] as const) {
  test(`Soniox ${auth} records before connecting and finalizes a release before the socket opens`,{timeout:4000},async t=>{
    const original=globalThis.WebSocket, sockets:Socket[]=[];
    const frames:Buffer[]=[];
    let endSent=false;
    class Socket {
      static OPEN=1;
      readyState=0;
      bufferedAmount=0;
      onopen?:()=>void;
      onmessage?:(event:{data:string})=>void;
      onclose?:()=>void;
      constructor(readonly url:string,readonly protocols:string[]){sockets.push(this);}
      open(){this.readyState=1;this.onopen?.();}
      send(value:string|ArrayBuffer){
        if(value instanceof ArrayBuffer){
          assert.equal(endSent,false,'audio must precede the end frame');
          assert.ok(value.byteLength<=3200,'buffered audio is sent in small chunks');
          frames.push(Buffer.from(value));
        }else if(value===''){
          endSent=true;
          this.onmessage?.({data:JSON.stringify({tokens:[{text:'予約の確認',is_final:true}],finished:true})});
        }else assert.equal(JSON.parse(value).sample_rate,16000);
      }
      close(){this.readyState=3;this.onclose?.();}
    }
    globalThis.WebSocket=Socket as unknown as typeof WebSocket;
    t.after(()=>{globalThis.WebSocket=original;});
    const app=await appFixture(t,fixture(),false,{voice:'soniox',sonioxAuth:auth,sonioxApiKey:'synthetic-direct',speakerFilter:'self-plus'});
    const key=deferred<Response>(),posted=deferred<void>();
    let requestedKeys=0;
    app.setSonioxKey(()=>{requestedKeys++;return key.promise;});
    app.setSend(async()=>{posted.resolve();return Response.json({});});
    const microphone:boolean[]=[];
    app.bridge.audioControl=async(open=false)=>{microphone.push(open);return true;};
    app.emit({sysEvent:{eventType:9}});
    await until(()=>microphone.length===1,'audio starts while authentication or WebSocket setup is pending');
    assert.equal(app.controller.state.recording,true);
    assert.equal(requestedKeys,auth==='token-server'?1:0);
    assert.ok(sockets.every(socket=>socket.readyState===0));
    app.emit({audioEvent:{audioPcm:new Uint8Array(9600).fill(11),speakerRole:'self'}});
    app.emit({audioEvent:{audioPcm:new Uint8Array(3200).fill(99),speakerRole:'other'}});
    app.emit({audioEvent:{audioPcm:new Uint8Array(9600).fill(22),speakerRole:'unknown'}});
    app.emit({sysEvent:{eventType:10}});
    await until(()=>microphone.length===2,'release closes the microphone while still offline');
    assert.deepEqual(microphone,[true,false]);
    assert.equal(app.controller.state.recording,false);
    assert.deepEqual(frames,[]);
    assert.equal(app.sent.length,0);
    app.emit({audioEvent:{audioPcm:new Uint8Array(3200).fill(88),speakerRole:'self'}});
    if(auth==='token-server')key.resolve(Response.json({api_key:'snx_temp_synthetic'}));
    await until(()=>sockets.length===1,'the delayed Soniox socket is created');
    assert.equal(sockets[0]!.url,'wss://stt-rt.soniox.com/transcribe-websocket');
    assert.deepEqual(sockets[0]!.protocols,['soniox-api-key',auth==='api-key'?'synthetic-direct':'snx_temp_synthetic']);
    sockets[0]!.open();
    assert.equal(endSent,false,'the socket is not finalized while audio is still queued');
    await posted.promise;
    await until(()=>!app.controller.state.busy,'the final text submission completes');
    assert.equal(endSent,true);
    assert.deepEqual(Buffer.concat(frames),Buffer.concat([Buffer.alloc(9600,11),Buffer.alloc(3200),Buffer.alloc(9600,22)]));
    assert.equal(app.sent[0]!.text,'予約の確認');
    assert.equal(app.sent[0]!.audio,undefined);
    assert.doesNotMatch(JSON.stringify(app.sent),/synthetic-direct|snx_temp/);
  });
}

test('cancelling a released recording aborts the pending Soniox key and clears its audio',async t=>{
  const app=await appFixture(t,fixture(),false,{voice:'soniox',sonioxAuth:'token-server'});
  let tokenSignal:AbortSignal|undefined;
  app.setSonioxKey(({signal})=>{
    tokenSignal=signal!;
    return new Promise((_resolve,reject)=>tokenSignal!.addEventListener('abort',()=>reject(tokenSignal!.reason),{once:true}));
  });
  const microphone:boolean[]=[];
  app.bridge.audioControl=async(open=false)=>{microphone.push(open);return true;};
  app.emit({sysEvent:{eventType:9}});
  await until(()=>microphone.length===1&&!!tokenSignal,'the mic is open while a key is pending');
  app.emit({audioEvent:{audioPcm:new Uint8Array(19200).fill(1),speakerRole:'self'}});
  app.emit({sysEvent:{eventType:10}});
  await until(()=>microphone.length===2&&!app.controller.state.recording,'release stops capture');
  assert.equal(app.controller.state.busy,true,'the end of recording is still waiting for authentication');
  app.emit({sysEvent:{eventType:3}});
  await until(()=>!app.controller.state.busy,'cancel exits the pending transcription');
  assert.equal(tokenSignal!.aborted,true);
  assert.deepEqual(microphone,[true,false]);
  assert.equal(app.sent.length,0);
  assert.match(app.controller.state.notice,/中止/);
});

test('a Soniox connection failure closes the active microphone without sending audio or text',async t=>{
  const app=await appFixture(t,fixture(),false,{voice:'soniox',sonioxAuth:'token-server'});
  const key=deferred<Response>();
  app.setSonioxKey(()=>key.promise);
  const microphone:boolean[]=[];
  app.bridge.audioControl=async(open=false)=>{microphone.push(open);return true;};
  app.emit({sysEvent:{eventType:9}});
  await until(()=>microphone.length===1&&app.controller.state.recording,'the recorder does not wait for the key');
  app.emit({audioEvent:{audioPcm:new Uint8Array(19200).fill(1),speakerRole:'self'}});
  key.resolve(new Response('{}',{status:503}));
  await until(()=>microphone.length===2&&!app.controller.state.busy&&Boolean(app.controller.state.error),'the connection failure is reported after closing the microphone');
  assert.equal(app.controller.state.recording,false);
  assert.deepEqual(microphone,[true,false]);
  assert.equal(app.sent.length,0);
});

test('display timeout keeps receiving in background and the first gesture only restores the prior screen',async t=>{
  const snapshot=fixture();
  snapshot.spaces[0]!.items[0]!.text=Array.from({length:14},(_,i)=>`本文 ${i+1}`).join('\n');
  const app=await appFixture(t,snapshot,true);
  t.mock.timers.tick(30000);await settle();assert.equal(app.controller.state.displaySleeping,false,'auto-hide is off by default');
  await app.controller.saveSettings({...app.controller.state.settings,autoHideSeconds:5});
  await app.controller.showSpace('test-space');const prior=app.text();
  app.document.hidden=true;app.document.dispatchEvent(new Event('visibilitychange'));
  t.mock.timers.tick(4000);await settle();await app.controller.refresh();
  t.mock.timers.tick(1000);await settle();
  assert.equal(app.controller.state.displaySleeping,true,'polling must not postpone hiding');
  assert.equal(app.text().trim(),'');assert.deepEqual(app.items(),[],'no native list border may remain');
  snapshot.messages.push({id:'hidden-reply',from:'Muse',type:'text',text:'非表示中の受信',ts:50});
  await app.controller.refresh();
  assert.ok(app.controller.state.snapshot.messages.some(m=>m.id==='hidden-reply'));
  assert.equal(app.text().trim(),'');assert.ok(!app.controller.state.readIds.includes('hidden-reply'));
  app.document.hidden=false;app.document.dispatchEvent(new Event('visibilitychange'));await settle();
  assert.equal(app.text().trim(),'','phone foreground must not wake the glasses');
  app.emit({sysEvent:{eventSource:2}});await settle();assert.equal(app.text(),prior,'Ring tap restores without advancing');
  app.emit({sysEvent:{eventSource:2}});await settle();assert.notEqual(app.text(),prior,'a second tap advances normally');
  const secondPage=app.text();t.mock.timers.tick(5000);await settle();
  app.emit({textEvent:{eventType:2,containerID:1}});await settle();assert.equal(app.text(),secondPage,'wake swipe does not change the item/page');
  app.emit({sysEvent:{eventType:4}});t.mock.timers.tick(30000);await settle();
  assert.equal(app.controller.state.displaySleeping,false,'system menu pauses the timeout');
  app.emit({sysEvent:{eventType:5}});await settle();t.mock.timers.tick(5000);await settle();
  assert.equal(app.text().trim(),'');
  await app.controller.saveSettings({...app.controller.state.settings,autoHideSeconds:0});await settle();
  assert.equal(app.text(),secondPage,'turning the setting off restores the current screen');
  t.mock.timers.tick(30000);await settle();assert.equal(app.text(),secondPage);
});

test('holding while hidden records chat and its reply wakes the timed-out display once',async t=>{
  const snapshot=interactiveFixture(),app=await appFixture(t,snapshot,true),mic:boolean[]=[];
  app.bridge.audioControl=async(open=false)=>{mic.push(open);return true;};
  await app.controller.saveSettings({...app.controller.state.settings,autoHideSeconds:5});
  await app.controller.showSpace('test-space');
  t.mock.timers.tick(5000);await settle();assert.equal(app.text().trim(),'');
  app.emit({sysEvent:{eventType:9,eventSource:3}});await settle();
  assert.equal(app.controller.state.recording,true);assert.match(app.text(),/録音中/);
  t.mock.timers.tick(6000);await settle();assert.equal(app.controller.state.displaySleeping,false,'recording is never auto-hidden');
  app.emit({audioEvent:{audioPcm:new Uint8Array(24000)}});
  app.emit({sysEvent:{eventType:10,eventSource:3}});await settle();
  assert.deepEqual(mic,[true,false]);assert.equal(app.sent.length,1);assert.equal(app.sent[0]!.kind,'chat');
  assert.equal(app.controller.state.selectedMessageId,app.sent[0]!.id);assert.match(app.text(),/音声メッセージ/);
  // Fast receives do not continually restart the display deadline.
  for(let second=0;second<5;second++){t.mock.timers.tick(1000);await settle();}
  assert.equal(app.text().trim(),'');
  snapshot.messages.push({id:'voice-reply',reply_to:app.sent[0]!.id,from:'Muse',type:'text',text:'音声への返信',ts:30});
  t.mock.timers.tick(1000);await settle();
  assert.equal(app.controller.state.selectedMessageId,'voice-reply');assert.equal(app.controller.state.displaySleeping,false);
  assert.match(app.text(),/音声への返信/,'the explicitly linked Muse answer restores the waiting chat');
  assert.ok(app.controller.state.readIds.includes('voice-reply'));
  t.mock.timers.tick(5000);await settle();assert.equal(app.text().trim(),'');
  snapshot.messages[0]!.text+=' 追加';await app.controller.refresh();assert.equal(app.text().trim(),'','streaming the same answer cannot wake twice');
  await app.controller.restoreDisplay();assert.match(app.text(),/音声への返信/);
  app.emit({sysEvent:{eventType:7}});const frames=app.frames.length;t.mock.timers.tick(30000);await settle();
  assert.equal(app.frames.length,frames,'system exit clears the display timeout');
});

test('Gist replies wake each outstanding chat once and ignore history, status, echoes and empty updates',async t=>{
  const snapshot=fixture(),app=await appFixture(t,snapshot,true,{relay:'gist',
    gistId:'0123456789abcdef0123456789abcdef',githubToken:'synthetic-navigation-test',autoHideSeconds:5,returnToChatAfterSend:false});
  await app.controller.sendText('最初の依頼');await app.controller.sendText('次の依頼');
  const [first,second]=app.sent;
  t.mock.timers.tick(5000);await settle();assert.equal(app.text().trim(),'');
  snapshot.messages[0]!.reply_to=first!.id;snapshot.messages[0]!.text='前からある履歴の更新';
  snapshot.messages.push(
    {id:'accepted',reply_to:first!.id,from:'Relay',type:'text',text:'Accepted by relay',ts:20},
    {id:'status_processing',reply_to:second!.id,from:'Muse',type:'text',text:'Processing',ts:21},
    {id:'echo',reply_to:second!.id,from:'You',type:'text',text:'文字起こし',ts:22},
    {id:'unrelated',reply_to:'different-request',from:'Muse',type:'text',text:'別の会話',ts:23},
    {id:'legacy',from:'Muse',type:'text',text:'返信先のない投稿',ts:24},
    {id:'first-answer',reply_to:first!.id,from:'Muse',type:'text',text:' ',ts:25});
  await app.controller.refresh();assert.equal(app.text().trim(),'');
  snapshot.messages.at(-1)!.text='最初の回答';await app.controller.refresh();
  assert.match(app.text(),/最初の回答/,'an existing empty stream row becoming readable is a new answer');
  assert.equal(app.controller.state.selectedMessageId,'first-answer','an older outstanding send is still correlated');
  t.mock.timers.tick(5000);await settle();assert.equal(app.text().trim(),'');
  snapshot.messages.at(-1)!.text+=' 追記';await app.controller.refresh();assert.equal(app.text().trim(),'');
  snapshot.messages.push({id:'second-answer',reply_to:second!.id,from:'Muse',type:'text',text:'次の回答',ts:26});
  await app.controller.refresh();assert.match(app.text(),/次の回答/);
  t.mock.timers.tick(5000);await settle();await app.controller.refresh();assert.equal(app.text().trim(),'');
  await app.controller.saveSettings({...app.controller.state.settings,images:false});
  await app.controller.sendText('画像の回答');t.mock.timers.tick(5000);await settle();
  snapshot.messages.push({id:'image-answer',reply_to:app.sent.at(-1)!.id,from:'Muse',type:'image',text:'',image_file:'synthetic.png',ts:27});
  await app.controller.refresh();assert.equal(app.text().trim(),'','disabled images are not a displayable answer');
  await app.controller.saveSettings({...app.controller.state.settings,images:true});
  await app.controller.refresh();assert.equal(app.text().trim(),'','enabling images is not a newly received answer');
  await app.controller.saveSettings({...app.controller.state.settings,images:false});
  snapshot.messages.at(-1)!.text='画像の説明';await app.controller.refresh();assert.match(app.text(),/画像の説明/);
});

test('a delayed older answer cannot reopen the previous exchange while waiting for the latest voice reply',async t=>{
  const snapshot=fixture(), app=await appFixture(t,snapshot,true,{autoHideSeconds:5});
  await app.controller.sendText('First request');
  app.emit({sysEvent:{eventType:9}});await settle();
  app.emit({audioEvent:{audioPcm:new Uint8Array(24000)}});
  app.emit({sysEvent:{eventType:10}});await settle();
  const voice=app.sent[1]!;
  assert.equal(app.controller.state.selectedMessageId,voice.id);
  snapshot.messages.push({id:voice.id, from:'You', type:'voice-note', text:'Current voice input', ts:voice.created_at});
  await app.controller.refresh();
  assert.match(app.text(),/Current voice input/);assert.match(app.text(),/Muse の返信待ち/);
  t.mock.timers.tick(5000);await settle();
  snapshot.messages.push({id:'older', reply_to:app.sent[0]!.id, from:'Muse',type:'text',text:'Earlier answer',ts:21});
  await app.controller.refresh();await app.controller.refresh();
  assert.equal(app.controller.state.selectedMessageId,voice.id);
  assert.equal(app.controller.state.displaySleeping,true);
  assert.ok(!app.controller.state.readIds.includes('older'));
  snapshot.messages.push({id:'current', reply_to:voice.id, from:'Muse',type:'text',text:'Current answer',ts:20});
  await app.controller.refresh();
  assert.equal(app.controller.state.selectedMessageId,'current');
  assert.match(app.text(),/Current voice input/);assert.match(app.text(),/Current answer/);
  assert.doesNotMatch(app.text(),/Muse の返信待ち/);
});

test('read or hidden answers, recording, failed sends and exit cannot trigger a delayed reply wake',async t=>{
  const snapshot=fixture(),app=await appFixture(t,snapshot,true,{autoHideSeconds:5});
  const sendAndHide=async(text:string)=>{
    await app.controller.sendText(text);t.mock.timers.tick(5000);await settle();
    assert.equal(app.text().trim(),'');return app.sent.at(-1)!.id;
  };
  const readId=await sendAndHide('端末で既読にする');
  snapshot.messages.push({id:'read-answer',reply_to:readId,from:'Muse',type:'text',text:'',ts:20});
  await app.controller.refresh();await app.controller.markRead(['read-answer']);
  snapshot.messages.at(-1)!.text='既読の回答';await app.controller.refresh();assert.equal(app.text().trim(),'');
  const hiddenId=await sendAndHide('手動で隠す');await app.controller.hideMessage(hiddenId);
  snapshot.messages.push({id:'hidden-answer',reply_to:hiddenId,from:'Muse',type:'text',text:'隠した依頼への回答',ts:30});
  await app.controller.refresh();assert.equal(app.text().trim(),'');
  const recordingId=await sendAndHide('録音中に受信');await app.controller.toggleRecording();
  snapshot.messages.push({id:'recording-answer',reply_to:recordingId,from:'Muse',type:'text',text:'録音中の回答',ts:40});
  await app.controller.refresh();assert.equal(app.controller.state.recording,true);assert.match(app.text(),/録音中/);
  assert.ok(!app.controller.state.readIds.includes('recording-answer'));
  await app.controller.cancelRecording();t.mock.timers.tick(5000);await settle();
  snapshot.messages.at(-1)!.text+=' 追記';await app.controller.refresh();assert.equal(app.text().trim(),'');
  app.setSend(async()=>new Response('{}',{status:503}));
  await assert.rejects(app.controller.sendText('失敗した依頼'),/HTTP 503/);
  snapshot.messages.push({id:'failed-answer',reply_to:app.sent.at(-1)!.id,from:'Muse',type:'text',text:'未受理の依頼への行',ts:50});
  await app.controller.refresh();assert.equal(app.text().trim(),'');
  app.setSend(async()=>new Response('{}'));const exitingId=await sendAndHide('終了後に受信');
  const pending=deferred<Response>();app.setRead(()=>pending.promise);const reading=app.controller.refresh();
  app.emit({sysEvent:{eventType:7}});const frames=app.frames.length;
  snapshot.messages.push({id:'exit-answer',reply_to:exitingId,from:'Muse',type:'text',text:'終了後の回答',ts:60});
  pending.resolve(response(snapshot));await reading;assert.equal(app.frames.length,frames);
});

test('reply wake supersedes a queued blank frame and starts its timeout after the answer render',async t=>{
  const snapshot=fixture(),app=await appFixture(t,snapshot,true,{autoHideSeconds:5});
  await app.controller.sendText('表示待ちの依頼');
  const blank=deferred<void>(),rebuild=app.bridge.rebuildPageContainer;let delayed=false;
  app.bridge.rebuildPageContainer=async value=>{
    if(!delayed&&value.textObject?.every((item:any)=>!item.content?.trim())){delayed=true;await blank.promise;}
    return rebuild(value);
  };
  t.mock.timers.tick(5000);await settle();assert.equal(delayed,true);
  snapshot.messages.push({id:'queued-answer',reply_to:app.sent[0]!.id,from:'Muse',type:'text',text:'描画後にタイマー開始',ts:30});
  const reading=app.controller.refresh();await settle();
  t.mock.timers.tick(6000);await settle();assert.equal(app.controller.state.displaySleeping,false);
  blank.resolve();await reading;assert.match(app.text(),/描画後にタイマー開始/);
  assert.ok(!app.operations.includes('upgrade:missing'));
  t.mock.timers.tick(4999);await settle();assert.equal(app.controller.state.displaySleeping,false);
  t.mock.timers.tick(1);await settle();assert.equal(app.text().trim(),'');
});

for (const chatLayout of ['exchange', 'single'] as const) {
  test(`a late unlinked Gist answer cannot replace a pending ${chatLayout} input when two requests overlap`, async t => {
    const snapshot = fixture();
    const app = await appFixture(t, snapshot, true, {chatLayout, relay:'gist',
      gistId:'0123456789abcdef0123456789abcdef', githubToken:'synthetic-navigation-test'});
    await app.controller.sendText('前の依頼');
    await app.controller.sendText('今の依頼');
    snapshot.messages.push({id:'late-legacy', from:'Muse', type:'text', text:'前の依頼への遅い回答', ts:12});
    await app.controller.refresh();
    assert.equal(app.controller.state.selectedMessageId, app.sent[1]!.id);
    assert.match(app.text(), /今の依頼/);
    assert.doesNotMatch(app.text(), /遅い回答/);
    snapshot.messages.push({id:'current-linked', from:'Muse', type:'text', text:'今の回答', reply_to:app.sent[1]!.id, ts:13});
    await app.controller.refresh();
    assert.match(app.text(), /今の回答/);
  });

  test(`voice send from an open ${chatLayout} chat replaces the previous turn even with automatic return off`, async t => {
    const snapshot = fixture();
    snapshot.messages.unshift({id:'previous', from:'You', type:'text', text:'前の質問', ts:0});
    snapshot.messages[1]!.reply_to = 'previous';
    const app = await appFixture(t, snapshot, true, {chatLayout, returnToChatAfterSend:false});
    await app.controller.showMessage('test-message');
    app.emit({sysEvent:{eventType:9}});await settle();
    app.emit({audioEvent:{audioPcm:new Uint8Array(24000)}});
    app.emit({sysEvent:{eventType:10}});await settle();
    const sent = app.sent[0]!;
    assert.equal(app.controller.state.selectedMessageId, sent.id);
    assert.match(app.text(), /音声メッセージ/);
    assert.doesNotMatch(app.text(), /前の質問|テストの返信/);
    snapshot.messages.push({id:sent.id, from:'You', type:'voice-note', text:'今話した内容', ts:sent.created_at});
    await app.controller.refresh();
    assert.match(app.text(), /今話した内容/);
    snapshot.messages.at(-1)!.text = '';
    await app.controller.refresh();
    assert.match(app.text(), /今話した内容/, 'a lagging echo must preserve the known transcript');
    snapshot.messages.pop();
    await app.controller.refresh();
    assert.match(app.text(), /今話した内容/, 'a poll without the sent row must preserve the known transcript');
  });

  test(`a new ${chatLayout} chat cannot return to an already viewed legacy Gist reply`, async t => {
    const snapshot = fixture();
    // The relay clock is one second ahead of the phone.
    snapshot.messages = [
      {id:'previous-ask', from:'You', type:'text', text:'Previous question', ts:9},
      {id:'previous-answer', from:'Muse', type:'text', text:'Previous answer', ts:11}
    ];
    const app = await appFixture(t, snapshot, true, {chatLayout, relay:'gist',
      gistId:'0123456789abcdef0123456789abcdef', githubToken:'synthetic-navigation-test'});
    await app.controller.showMessage('previous-answer');
    await app.controller.sendText('Latest question');
    const id = app.sent[0]!.id;
    assert.equal(app.controller.state.selectedMessageId, id);
    assert.match(app.text(), /Latest question/);
    assert.doesNotMatch(app.text(), /Previous answer/);
    await app.controller.refresh();
    assert.equal(app.controller.state.selectedMessageId, id);
    snapshot.messages.push({id:'legacy-answer', from:'Muse', type:'text', text:'Latest answer', ts:app.sent[0]!.created_at});
    await app.controller.refresh();
    assert.equal(app.controller.state.selectedMessageId, 'legacy-answer');
    assert.match(app.text(), /Latest answer/);
    assert.equal(app.text().includes('Latest question'), chatLayout === 'exchange');
  });

  test(`consecutive ${chatLayout} sends open the latest native page even with identical timestamps`, async t => {
    const snapshot = fixture(), app = await appFixture(t, snapshot, true, {chatLayout});
    await app.controller.sendText('First input');
    const rebuilds = app.operations.filter(op => op === 'rebuild:text').length;
    await app.controller.sendText('Second input');
    assert.equal(app.sent[0]!.created_at, app.sent[1]!.created_at);
    assert.ok(app.operations.filter(op => op === 'rebuild:text').length > rebuilds);
    snapshot.messages.push({id:'late', reply_to:app.sent[0]!.id, from:'Muse', type:'text', text:'Late first answer', ts:11});
    await app.controller.refresh();
    assert.equal(app.controller.state.selectedMessageId, app.sent[1]!.id);
    assert.match(app.text(), /Second input/);
    snapshot.messages.push({id:'second', reply_to:app.sent[1]!.id, from:'Muse', type:'text', text:'Second answer', ts:12});
    await app.controller.refresh();
    assert.equal(app.controller.state.selectedMessageId, 'second');
    assert.match(app.text(), /Second answer/);
    assert.equal(app.text().includes('Second input'), chatLayout === 'exchange');
    const frames = app.frames.length;
    await app.controller.refresh();
    assert.equal(app.frames.length, frames, 'an unchanged poll keeps the rendered page');
  });

  test(`a followed ${chatLayout} voice chat displays its own transcript and completed reply`, async t => {
    const snapshot = fixture(), app = await appFixture(t, snapshot, true, {chatLayout});
    await app.controller.showMessage('test-message');
    await app.controller.toggleRecording();
    app.emit({audioEvent:{audioPcm:new Uint8Array(24000)}});
    const ack = deferred<Response>(); app.setSend(() => ack.promise);
    const sending = app.controller.toggleRecording();
    await settle();
    const req = app.sent[0]!;
    snapshot.messages.push({id:req.id, from:'You', type:'voice-note', text:'', ts:req.created_at});
    await app.controller.refresh(); ack.resolve(new Response('{}')); await sending;
    assert.equal(app.controller.state.snapshot.messages.filter(row => row.id === req.id).length, 1);
    assert.equal(app.controller.state.selectedMessageId, req.id);
    assert.doesNotMatch(app.text(), /テストの返信/);
    snapshot.messages.push(
      {id:'transcript', reply_to:req.id, from:'You', type:'text', text:'Latest voice input', ts:11},
      {id:'pending-answer', reply_to:req.id, from:'Muse', type:'text', text:'', ts:12},
      {id:'independent', from:'Muse', type:'text', text:'Independent post', ts:13},
      {id:'receipt', reply_to:req.id, from:'Relay', type:'text', text:'Receipt', ts:14}
    );
    await app.controller.refresh();
    assert.equal(app.controller.state.selectedMessageId, 'transcript');
    assert.match(app.text(), /Latest voice input/);
    snapshot.messages.find(row => row.id === 'pending-answer')!.text = 'Latest voice answer';
    await app.controller.refresh();
    assert.equal(app.controller.state.selectedMessageId, 'pending-answer');
    assert.match(app.text(), /Latest voice answer/);
    assert.equal(app.text().includes('Latest voice input'), chatLayout === 'exchange');
    await app.controller.showMessage('test-message');
    await app.controller.refresh();
    assert.equal(app.controller.state.selectedMessageId, 'test-message', 'manual browsing ends follow');
  });
}

test('successful chat sends return to chat with an opt-out and failed sends never navigate or invite a duplicate retry',async t=>{
  const snapshot=fixture();snapshot.capabilities={audio:true,images:true,spaces:true};
  const app=await appFixture(t,snapshot,true,{autoHideSeconds:5});
  await app.controller.showSpace('test-space');
  await app.controller.sendText('送った本文');assert.match(bodyGeometry(app).body.content,/送った本文/);
  assert.doesNotMatch(app.text(),/応答を待っています/);
  snapshot.messages.push({id:'text-reply',reply_to:app.sent[0]!.id,from:'Muse',type:'text',text:'テキストへの返信',ts:11});
  t.mock.timers.tick(1000);await settle();assert.match(app.text(),/テキストへの返信/);
  const pendingSend=deferred<Response>();app.setSend(()=>pendingSend.promise);
  const sending=app.controller.sendText('応答が先に届く',{mime:'image/png',name:'sample.png',data_base64:'c3ludGhldGlj'});
  await settle();t.mock.timers.tick(6000);await settle();
  assert.equal(app.controller.state.displaySleeping,false,'the relay is still accepting the outgoing photo');
  snapshot.messages.push({id:'early-reply',reply_to:app.sent[1]!.id,from:'Muse',type:'text',text:'先に受信した返信',ts:12});
  await app.controller.refresh();pendingSend.resolve(new Response('{}'));await sending;
  assert.match(app.text(),/先に受信した返信/,'a reply received before POST completion must not be lost');
  app.setSend(async()=>new Response('{}'));
  await app.controller.saveSettings({...app.controller.state.settings,returnToChatAfterSend:false});
  await app.controller.showSpace('test-space');const prior=app.text();
  await app.controller.sendText('復帰しない送信');assert.equal(app.text(),prior);
  await app.controller.saveSettings({...app.controller.state.settings,returnToChatAfterSend:true});
  app.setSend(async()=>new Response('{}',{status:503}));
  await assert.rejects(app.controller.sendText('送信失敗'),/HTTP 503/);assert.equal(app.text(),prior);
  app.setSend(async()=>new Response('{}'));
  app.bridge.rebuildPageContainer=async()=>false;
  await assert.doesNotReject(app.controller.sendText('中継では送信成功'));
  assert.match(app.controller.state.error,/接続|G2/,'display errors remain visible without rejecting the accepted send');
});

test('auto-hide waits for image retrieval and the final native image acknowledgement without extending for unchanged polls',async t=>{
  const snapshot=fixture();snapshot.messages[0]!.type='image';snapshot.messages[0]!.image_file='pending.png';
  const app=await appFixture(t,snapshot,true,{autoHideSeconds:5,returnToChatAfterSend:false}),image=deferred<Response>(),lastAck=deferred<void>();
  // Exercise the production transfer queue through the fake SDK bridge using synthetic tile bytes.
  const tiles=Array.from({length:4},(_,i)=>({x:i%2*288,y:Math.floor(i/2)*117,width:288,height:117,bytes:Uint8Array.of(i+1)}));
  t.mock.method(Glasses.prototype as unknown as {photoTiles:()=>Promise<typeof tiles>},'photoTiles',async()=>tiles);
  let transfers=0;
  app.bridge.updateImageRawData=async()=>{if(++transfers===4)await lastAck.promise;return ImageRawDataUpdateResult.success;};
  const attachment=()=>Response.json({mime:'image/png',name:'pending.png',data_base64:'c3ludGhldGlj'});
  app.onCleanup(()=>{image.resolve(attachment());lastAck.resolve();});
  app.setAttachment(()=>image.promise);
  const opening=app.controller.showMessage('test-message');await settle();assert.match(app.text(),/読み込み中/);
  t.mock.timers.tick(6000);await settle();
  assert.equal(app.controller.state.displaySleeping,false,'image retrieval must not consume the five visible seconds');
  assert.match(app.text(),/読み込み中/);assert.equal(transfers,0);
  image.resolve(attachment());await settle();
  t.mock.timers.tick(500);await settle();assert.equal(transfers,4,'the final image tile is awaiting its native ACK');
  t.mock.timers.tick(6000);await settle();
  assert.equal(app.controller.state.displaySleeping,false,'earlier tile ACKs must not start the display deadline');
  lastAck.resolve();await opening;await settle();
  assert.ok(app.controller.state.readIds.includes('test-message'));
  // Start the real one-second reply polling loop without changing the displayed image.
  const reads=app.requests.length;await app.controller.sendText('synthetic polling trigger');
  for(let second=0;second<4;second++){
    t.mock.timers.tick(1000);await settle();
    assert.equal(app.controller.state.displaySleeping,false);
  }
  assert.equal(app.requests.length,reads+4,'the unchanged image was polled every second');
  assert.equal(transfers,4,'unchanged snapshots retain the acknowledged image');
  t.mock.timers.tick(999);await settle();assert.equal(app.controller.state.displaySleeping,false,'4999 ms after the final ACK is still visible');
  t.mock.timers.tick(1);await settle();assert.equal(app.controller.state.displaySleeping,true);assert.equal(app.text().trim(),'');
});

test('auto-hide waits for the newest text page ACK when an earlier native frame completes during navigation',async t=>{
  const snapshot=fixture();snapshot.messages[0]!.text=Array.from({length:14},(_,i)=>`本文 ${String(i+1).padStart(2,'0')}`).join('\n');
  const app=await appFixture(t,snapshot,true,{autoHideSeconds:5}),firstAck=deferred<void>(),secondAck=deferred<void>();
  const rebuild=app.bridge.rebuildPageContainer,upgrade=app.bridge.textContainerUpgrade;
  let acknowledgements=0;
  const acknowledge=async()=>{
    if(acknowledgements===0&&app.text().includes('本文 01')){acknowledgements++;await firstAck.promise;}
    else if(acknowledgements===1&&app.text().includes('本文 14')){acknowledgements++;await secondAck.promise;}
  };
  app.bridge.rebuildPageContainer=async value=>{const result=await rebuild(value);await acknowledge();return result;};
  app.bridge.textContainerUpgrade=async value=>{const result=await upgrade(value);if(value.containerName==='footer')await acknowledge();return result;};
  app.onCleanup(()=>{firstAck.resolve();secondAck.resolve();});
  const opening=app.controller.showMessage('test-message');await settle();assert.equal(acknowledgements,1);
  t.mock.timers.tick(2000);app.emit({textEvent:{eventType:0,containerID:1}});await settle();
  t.mock.timers.tick(2000);firstAck.resolve();await opening;await settle();
  assert.equal(acknowledgements,2);assert.match(app.text(),/本文 14/);
  t.mock.timers.tick(6000);await settle();
  assert.equal(app.controller.state.displaySleeping,false,'a superseded frame ACK cannot start the pending page deadline');
  secondAck.resolve();await settle();const pageTwo=app.text();
  t.mock.timers.tick(4999);await settle();assert.equal(app.controller.state.displaySleeping,false);assert.equal(app.text(),pageTwo);
  t.mock.timers.tick(1);await settle();assert.equal(app.controller.state.displaySleeping,true);assert.equal(app.text().trim(),'');
});

test('auto-hide keeps the replacement answer deadline when an obsolete image fetch finishes later',async t=>{
  const snapshot=fixture();snapshot.messages[0]!.type='image';snapshot.messages[0]!.image_file='obsolete.png';
  const app=await appFixture(t,snapshot,true,{autoHideSeconds:5}),image=deferred<Response>();
  const attachment=()=>Response.json({mime:'image/png',name:'obsolete.png',data_base64:'c3ludGhldGlj'});
  app.onCleanup(()=>image.resolve(attachment()));app.setAttachment(()=>image.promise);
  const opening=app.controller.showMessage('test-message');await settle();assert.match(app.text(),/読み込み中/);
  t.mock.timers.tick(2000);
  snapshot.messages[0]={id:'test-message',from:'Muse',type:'text',text:'差し替わった回答',ts:2};
  await app.controller.refresh();assert.match(app.text(),/差し替わった回答/);
  const replacement=app.text();
  t.mock.timers.tick(1000);image.resolve(attachment());await opening;await settle();
  assert.equal(app.text(),replacement,'the obsolete image cannot repaint the replacement answer');
  t.mock.timers.tick(3999);await settle();assert.equal(app.controller.state.displaySleeping,false);assert.equal(app.text(),replacement);
  t.mock.timers.tick(1);await settle();assert.equal(app.controller.state.displaySleeping,true);assert.equal(app.text().trim(),'');
});

test('successful Gadget sends poll quickly in native background and system exit stops receives', async t => {
  const snapshot=fixture(),app=await appFixture(t,snapshot,true);
  await app.controller.saveSettings({...app.controller.state.settings,pollSeconds:15});
  const baseline=app.requests.length;
  await app.controller.sendText('synthetic reply polling');
  t.mock.timers.tick(999);await settle();assert.equal(app.requests.length,baseline);
  t.mock.timers.tick(1);await settle();assert.equal(app.requests.length,baseline+1);
  t.mock.timers.tick(1000);await settle();assert.equal(app.requests.length,baseline+2,'fast reads continue after the initial check');
  snapshot.messages.push({id:'reply',reply_to:app.sent[0]!.id,from:'Muse',type:'text',text:'受信済み',ts:10});
  t.mock.timers.tick(1000);await settle();
  for(let second=0;second<5;second++){t.mock.timers.tick(1000);await settle();}
  const afterReply=app.requests.length;
  t.mock.timers.tick(14999);await settle();assert.equal(app.requests.length,afterReply,'quiet replies return to the saved 15-second interval');
  t.mock.timers.tick(1);await settle();assert.equal(app.requests.length,afterReply+1);
  await app.controller.sendText('another synthetic request');
  app.document.hidden=true;app.document.dispatchEvent(new Event('visibilitychange'));
  const beforeBackground=app.requests.length;
  t.mock.timers.tick(1000);await settle();assert.equal(app.requests.length,beforeBackground+1,'native background keeps receiving the reply');
  app.emit({sysEvent:{eventType:7}});
  t.mock.timers.tick(130000);await settle();assert.equal(app.requests.length,beforeBackground+1,'system exit stops receives');
});

test('failed sends keep their cadence and repeated receive errors back off without resending', async t => {
  const app=await appFixture(t,fixture(),true);
  await app.controller.saveSettings({...app.controller.state.settings,pollSeconds:15});
  app.setSend(async()=>new Response('{}',{status:503}));
  await assert.rejects(app.controller.sendText('failed synthetic send'),/HTTP 503/);
  const baseline=app.requests.length;
  t.mock.timers.tick(1000);await settle();assert.equal(app.requests.length,baseline);
  app.setSend(async()=>new Response('{}'));
  await app.controller.sendText('successful synthetic send');
  app.setRead(async()=>new Response('{}',{status:503}));
  t.mock.timers.tick(1000);await settle();assert.equal(app.requests.length,baseline+1);
  for(const delay of [2000,4000,8000,30000]){
    const reads=app.requests.length;
    t.mock.timers.tick(delay-1);await settle();assert.equal(app.requests.length,reads);
    t.mock.timers.tick(1);await settle();assert.equal(app.requests.length,reads+1);
  }
  assert.equal(app.sent.length,2,'only the two explicit send attempts reached the relay');
});

test('a manual retry reconciles a lost send receipt and repeated intentional text gets a new ID',async t=>{
  const snapshot=fixture(),app=await appFixture(t,snapshot,true);
  app.setSend(async()=>{throw new TypeError('receipt lost');});
  await assert.rejects(app.controller.sendText('same question'));
  const first=app.sent[0]!;
  assert.equal(JSON.parse(localStorage.getItem('muse-relay-cache-v1')!).pendingChat.id,first.id);
  app.setSend(async()=>new Response('{}'));
  await app.controller.sendText('same question');
  assert.deepEqual(app.sent[1],first,'missing from history: retry the original packet');
  await app.controller.sendText('same question');
  assert.notEqual(app.sent[2]!.id,first.id,'a confirmed send is a new turn next time');
  app.setSend(async()=>{throw new TypeError('receipt lost');});
  await assert.rejects(app.controller.sendText('accepted'));
  const accepted=app.sent.at(-1)!;
  snapshot.messages.push({id:accepted.id,from:'You',type:'text',text:accepted.text,ts:accepted.created_at});
  await app.controller.sendText('accepted');
  assert.equal(app.sent.length,4,'already accepted: no second POST');
  assert.equal(JSON.parse(localStorage.getItem('muse-relay-cache-v1')!).pendingChat,undefined);
});

test('a restarted WebView recovers the pending image send without caching image bytes',async t=>{
  const snapshot=fixture();
  snapshot.capabilities={images:true,audio:true,spaces:true};
  const attachment={name:'demo.png',mime:'image/png',data_base64:'c3ludGhldGlj'};
  let cache='',first:RelayRequest;
  await t.test('lose the receipt and close the first view',async firstView=>{
    const app=await appFixture(firstView,snapshot,true);
    app.setSend(async()=>{throw new TypeError('network');});
    await assert.rejects(app.controller.sendText('with photo',attachment));
    first=app.sent[0]!;
    cache=localStorage.getItem('muse-relay-cache-v1')!;
    assert.ok(!cache.includes(attachment.data_base64));
  });
  await t.test('retry from the recovered cache',async nextView=>{
    const app=await appFixture(nextView,snapshot,true);
    localStorage.setItem('muse-relay-cache-v1',cache);
    await app.controller.reloadSettings();await app.controller.refresh();
    await app.controller.sendText('with photo',{...attachment});
    assert.deepEqual(app.sent[0],first);
  });
});

test('reply polls receive newer text during a blocked G2 transfer and draw the latest version',async t=>{
  const snapshot=fixture(),app=await appFixture(t,snapshot,true);
  await app.controller.sendText('question');
  const ack=deferred<void>();
  app.onCleanup(()=>ack.resolve());
  const rebuild=app.bridge.rebuildPageContainer, upgrade=app.bridge.textContainerUpgrade;
  app.bridge.rebuildPageContainer=async value=>{await ack.promise;return rebuild(value);};
  app.bridge.textContainerUpgrade=async value=>{await ack.promise;return upgrade(value);};
  const answer={id:'slow-display',from:'Muse',reply_to:app.sent[0]!.id,ts:12,type:'text' as const,text:'first'};
  snapshot.messages.push(answer);
  t.mock.timers.tick(1000);await settle();
  const reads=app.requests.length;
  for(const word of ['second','third','fourth','latest']){
    answer.text=word;t.mock.timers.tick(1000);await settle();
    assert.equal(app.controller.state.snapshot.messages.at(-1)?.text,word);
  }
  assert.equal(app.requests.length,reads+4);
  assert.ok(!app.controller.state.readIds.includes(answer.id));
  ack.resolve();await settle();
  assert.match(app.text(),/latest/);
  assert.ok(app.controller.state.readIds.includes(answer.id));
  assert.ok(!app.frames.some(frame=>/Muse: (second|third|fourth)/.test(frame)));
});

test('unchanged reply polls skip cache writes but changed text is persisted',async t=>{
  const snapshot=fixture(),app=await appFixture(t,snapshot,true);
  await app.controller.sendText('cache test');
  t.mock.timers.tick(500);await settle();
  const writes=t.mock.method(localStorage,'setItem');
  const cacheWrites=()=>writes.mock.calls.filter(call=>call.arguments[0]==='muse-relay-cache-v1');
  for(let i=0;i<20;i++){t.mock.timers.tick(500);await settle();}
  assert.equal(cacheWrites().length,0);
  snapshot.messages[0]!.text='changed history';
  t.mock.timers.tick(1000);await settle();t.mock.timers.tick(500);await settle();
  assert.equal(cacheWrites().length,1);
  assert.ok(JSON.parse(cacheWrites()[0]!.arguments[1]!).snapshot.messages.some((m:{text:string})=>m.text==='changed history'));
});

test('a dropped read during a chat recovers the matching reply after two seconds', async t => {
  const snapshot=fixture(),app=await appFixture(t,snapshot,true);
  await app.controller.sendText('recover this answer');
  app.setRead(async()=>{throw new TypeError('Failed to fetch');});
  t.mock.timers.tick(1000);await settle();
  assert.equal(app.controller.state.connected,false);
  snapshot.messages.push({id:'recovered',from:'Muse',type:'text',text:'回復後の回答',reply_to:app.sent[0]!.id,ts:11});
  app.setRead(async()=>response(snapshot));
  t.mock.timers.tick(2000);await settle();
  assert.equal(app.controller.state.connected,true);
  assert.match(app.text(),/回復後の回答/);
  assert.equal(app.sent.length,1);
});

test('contextual selection and dismissal preserve navigation and in-flight requests', async t => {
  const app = await appFixture(t);
  const pending = deferred<Response>();
  app.setRead(() => pending.promise);
  const read = app.controller.refresh();
  await until(() => app.requests.length === 2, 'a refresh is in flight');
  const signal = app.requests.at(-1)!.signal!;
  await app.controller.showMessage('test-message');
  app.overlay(5);
  await until(() => app.items().includes('テストスペース'), 'contextual Spaces should appear after the overlay closes');
  assert.equal(signal.aborted, false, 'overlay dismissal is not app backgrounding');
  // Protobuf omits zero-valued eventType and the first selected index.
  app.emit({ listEvent: { containerID: 3 } });
  await until(() => app.text().includes('テストカードの本文'), 'the next list tap should open the selected space');
  pending.resolve(response(fixture())); await read;
  app.emit({ sysEvent: { eventType: 3 } });
  await until(() => app.items().includes('テストスペース'), 'back from a card should open the space list');
  app.emit({ sysEvent: { eventType: 3 } });
  await until(() => app.items().includes('チャット'), 'back from spaces should open the root');
  app.overlay();
  app.emit({ listEvent: { containerID: 3, currentSelectItemIndex: 0 } });
  await until(() => app.text().includes('テストの返信'), 'closing the overlay without selecting an action must leave taps working');
});

test('ring, temple gestures and contextual actions keep working while the native phone view is hidden', async t => {
  const snapshot=fixture();
  snapshot.spaces[0]!.items[0]!.text=Array.from({length:14},(_,i)=>`背景操作の確認 ${i+1}`).join('\n');
  snapshot.spaces[0]!.items.push({id:'second-card',title:'次のカード',text:'スワイプ後の本文'});
  const app=await appFixture(t,snapshot);
  await app.controller.showSpace('test-space');
  const firstPage=app.text();
  app.document.hidden=true;app.document.dispatchEvent(new Event('visibilitychange'));
  app.emit({sysEvent:{eventSource:2}}); // Ring single tap; protobuf omits eventType=0.
  await until(()=>app.text()!==firstPage,'ring tap should advance the page in background');
  app.emit({textEvent:{eventType:2,containerID:1}});
  await until(()=>app.text().includes('スワイプ後の本文'),'text-container swipe should open the next card');
  const selectedCard=app.text();
  app.document.hidden=false;app.document.dispatchEvent(new Event('visibilitychange'));
  await settle();assert.equal(app.text(),selectedCard,'foreground return must retain the card and page');
  app.document.hidden=true;app.document.dispatchEvent(new Event('visibilitychange'));
  app.emit({sysEvent:{eventType:3,eventSource:1}});
  await until(()=>app.items().includes('テストスペース'),'right temple double tap should return to the spaces list');
  app.emit({listEvent:{containerID:3}});
  await until(()=>app.text().includes('背景操作の確認'),'list selection should still open the space');
  app.overlay(6);
  await until(()=>app.text().includes('テストの返信'),'contextual Chat should open while the phone is hidden');
  app.emit({sysEvent:{eventType:3,eventSource:3}});
  await until(()=>app.items().includes('チャット'),'left temple double tap should return to Home');
});

test('image download errors preserve relay connection and back leaves the failed image without retrying', async t => {
  const snapshot=fixture();snapshot.messages[0]!.image_file='synthetic.png';
  const app=await appFixture(t,snapshot);
  await assert.rejects(app.controller.showMessage('test-message'), /Image download HTTP 503/);
  assert.equal(app.controller.state.connected,true);
  assert.match(app.text(),/画像を取得できませんでした/);
  assert.equal(app.attachmentReads(),1);
  app.emit({sysEvent:{eventType:3}});
  await until(()=>app.items().includes('チャット'),'back should return to the home menu');
  assert.equal(app.attachmentReads(),1,'back must not act as a retry');
  assert.equal(app.controller.state.error,'');
});

test('downloaded images survive snapshot refreshes until their file or version changes', async t => {
  const snapshot=fixture();snapshot.messages[0]!.image_file='synthetic.png';
  const app=await appFixture(t,snapshot);
  app.setAttachment(async()=>new Response(JSON.stringify({mime:'image/png',name:'synthetic.png',data_base64:'c3ludGhldGlj'})));
  await app.controller.loadMessageImage('test-message');
  const downloaded=app.controller.state.snapshot.messages[0]!.image;
  await app.controller.saveSettings({...app.controller.state.settings,language:'de'});
  assert.equal(app.controller.state.connected,true,'a language change must not reset the relay connection');
  assert.equal(app.controller.state.snapshot.messages[0]!.image,downloaded,'a language change must retain downloaded images');
  await app.controller.refresh();
  assert.equal(app.controller.state.snapshot.messages[0]!.image,downloaded);
  await app.controller.loadMessageImage('test-message');
  assert.equal(app.attachmentReads(),1,'unchanged snapshots must reuse the downloaded attachment');
  snapshot.messages[0]!.ts++;
  await app.controller.refresh();
  assert.equal(app.controller.state.snapshot.messages[0]!.image,undefined,'a new version invalidates the attachment');
  await app.controller.loadMessageImage('test-message');
  assert.equal(app.attachmentReads(),2);
});

test('chat opens the latest message and phone read/hide actions survive refresh and can be undone', async t => {
  const snapshot=fixture();
  snapshot.messages=[
    {id:'middle',from:'Muse',type:'text',text:'middle',ts:20},
    {id:'oldest',from:'Muse',type:'text',text:'oldest',ts:10},
    {id:'latest',from:'Muse',type:'text',text:'latest',ts:30},
  ];
  const app=await appFixture(t,snapshot);
  app.emit({listEvent:{containerID:3}});
  await until(()=>app.text().includes('latest'),'Chat should open the newest timestamp');
  await app.controller.markRead(['middle','oldest','missing']);
  assert.ok(app.controller.state.readIds.includes('middle'));
  assert.ok(app.controller.state.readIds.includes('oldest'));
  assert.equal(app.controller.state.readIds.includes('missing'),false);
  await app.controller.hideMessages(['oldest','middle','missing']);
  await app.controller.refresh();
  assert.deepEqual(app.controller.state.hiddenIds,['oldest','middle']);
  assert.equal(app.controller.state.selectedMessageId,'latest');
  assert.equal(app.controller.state.snapshot.messages.length,3,'hiding never deletes relay messages');
  await app.controller.restoreHiddenMessages();
  assert.deepEqual(app.controller.state.hiddenIds,[]);
});

test('chat changes made while a preference save waits are kept and saved afterward', async t => {
  const app=await appFixture(t),pending=deferred<void>();
  let writes=0,lastStored='';
  app.bridge.setLocalStorage=async(_key,value)=>{writes++;if(writes===1)await pending.promise;lastStored=value;return true;};
  const preferenceSave=app.controller.saveSettings({...app.controller.state.settings,language:'de'});
  await until(()=>writes===1,'the preference save should be waiting for native storage');
  await app.controller.markRead(['test-message']);
  await app.controller.hideMessages(['test-message']);
  pending.resolve();await preferenceSave;
  assert.deepEqual(app.controller.state.readIds,['test-message']);
  assert.deepEqual(app.controller.state.hiddenIds,['test-message']);
  assert.deepEqual(JSON.parse(lastStored).readIds,['test-message']);
  assert.deepEqual(JSON.parse(lastStored).hiddenIds,['test-message']);
});

test('a batch of read messages retains existing read markers and can be retried after a storage failure', async t => {
  const snapshot=fixture();
  snapshot.messages=['read','unread-1','unread-2','hidden'].map((id,index)=>({id,from:'Muse',type:'text',text:id,ts:index+1}));
  const app=await appFixture(t,snapshot);
  await app.controller.hideMessages(['hidden']);
  const previous=['read',...Array.from({length:299},(_,i)=>`old-${i}`)];
  app.controller.state.readIds=previous;
  const writeLocal=localStorage.setItem,writeNative=app.bridge.setLocalStorage;
  localStorage.setItem=()=>{throw new Error('Synthetic storage failure');};
  app.bridge.setLocalStorage=async()=>false;
  const ids=['unread-1','unread-2','missing'];
  try {
    await assert.rejects(app.controller.markRead(ids),/Settings save failed/);
    assert.deepEqual(app.controller.state.readIds,previous);
  } finally {
    localStorage.setItem=writeLocal;app.bridge.setLocalStorage=writeNative;
  }
  await app.controller.markRead(ids);
  await app.controller.reloadSettings();
  assert.deepEqual(app.controller.state.readIds.slice(-3),['read','unread-1','unread-2']);
  assert.equal(app.controller.state.readIds.length,300);
  assert.deepEqual(app.controller.state.hiddenIds,['hidden']);
});

test('opening Chat with an empty saved and remote snapshot shows an explicit empty state', async t => {
  const app = await appFixture(t, { messages: [], spaces: [] });
  app.emit({ listEvent: { containerID: 3 } });
  await until(() => app.text().includes('メッセージはありません'), 'empty Chat must not become a blank idle page');
  app.emit({ sysEvent: { eventType: 3 } });
  await until(() => app.items().includes('チャット'), 'the empty state must have a working back gesture');
});

test('refresh survives native background and aborts only on exit', async t => {
  const app = await appFixture(t);
  const holdUntilAborted = (options: RequestInit) => new Promise<Response>((_resolve, reject) => {
    options.signal!.addEventListener('abort', () => reject(new DOMException('Synthetic cancellation', 'AbortError')), { once: true });
  });
  const pending=deferred<Response>();app.setRead(()=>pending.promise);
  const backgroundRead = app.controller.refresh();
  await settle();
  const backgroundSignal = app.requests.at(-1)!.signal!;
  app.document.hidden = true; app.document.dispatchEvent(new Event('visibilitychange'));
  assert.equal(backgroundSignal.aborted,false,'native phone background must not abort pending HTTP');
  pending.resolve(response(fixture()));
  await backgroundRead;
  app.setRead(async()=>response(fixture()));
  const whileHidden = app.requests.length; await app.controller.refresh();
  assert.equal(app.requests.length, whileHidden+1, 'native background must still accept refresh requests');

  app.document.hidden = false; app.document.dispatchEvent(new Event('visibilitychange'));
  await settle();
  app.setRead(holdUntilAborted);
  const exitRead = app.controller.refresh();
  await settle();
  const exitSignal = app.requests.at(-1)!.signal!;
  app.emit({ sysEvent: { eventType: 7 } });
  await until(() => exitSignal.aborted, 'system exit should abort pending HTTP');
  await exitRead;
  const afterExit = app.requests.length; await app.controller.refresh();
  assert.equal(app.requests.length, afterExit, 'system exit must stop further reads');
});

test('a queued list rebuild cannot leave a stale text layout that upgrades a missing container', async () => {
  const display = fakeDisplay(), firstRebuild = deferred<boolean>(), started = deferred<void>();
  const rebuild = display.bridge.rebuildPageContainer;
  let first = true;
  display.bridge.rebuildPageContainer = async page => {
    if (first) { first = false; started.resolve(); await firstRebuild.promise; }
    return rebuild(page);
  };
  const glasses = new Glasses(() => {});
  glasses.bridge = display.bridge as unknown as EvenAppBridge; glasses.ready = true;
  const state = { settings: { ...defaults, language: 'ja' } } as AppState;
  const text = glasses.show(state, 'テスト本文');
  await started.promise;
  const list = glasses.list(state, ['チャット']);
  firstRebuild.resolve(true); await Promise.all([text, list]);
  await glasses.show(state, 'チャットの本文');
  assert.equal(display.operations.includes('upgrade:missing'), false, 'the text page needs rebuilding after the list');
  assert.match(display.text(), /チャットの本文/);

  const overlayDisplay = fakeDisplay(), blocked = deferred<void>(), entered = deferred<void>();
  const overlayRebuild = overlayDisplay.bridge.rebuildPageContainer;
  let blocking = true;
  overlayDisplay.bridge.rebuildPageContainer = async page => {
    if (blocking) { blocking = false; entered.resolve(); await blocked.promise; }
    return overlayRebuild(page);
  };
  const overlayGlasses = new Glasses(() => {});
  overlayGlasses.bridge = overlayDisplay.bridge as unknown as EvenAppBridge; overlayGlasses.ready = true;
  const activeDraw = overlayGlasses.show(state, 'テスト本文');
  await entered.promise;
  const queuedList = overlayGlasses.list(state, ['チャット']);
  overlayGlasses.invalidateRender();
  blocked.resolve(); await Promise.all([activeDraw, queuedList]);
  assert.equal(overlayDisplay.operations.includes('rebuild:list'), false, 'opening an overlay should discard a queued list rebuild');
  await overlayGlasses.show(state, 'メニューを閉じた後の本文');
  assert.match(overlayDisplay.text(), /メニューを閉じた後の本文/);
  assert.equal(overlayDisplay.operations.includes('upgrade:missing'), false);
});

test('native background preserves microphone startup while ring cancellation and system exit close it', async t => {
  const app = await appFixture(t);
  const calls: boolean[] = [];
  let opening = deferred<void>();
  app.bridge.audioControl = async (open = false) => {
    calls.push(open);
    if (open) await opening.promise;
    return true;
  };
  const deadlines = new Set<ReturnType<typeof setTimeout>>(), cleared = new Set<ReturnType<typeof setTimeout>>();
  const schedule = globalThis.setTimeout, cancel = globalThis.clearTimeout;
  t.mock.method(globalThis, 'setTimeout', (callback: (...args: any[]) => void, delay?: number, ...args: any[]) => {
    const timer = schedule(callback, delay, ...args);
    if (delay === 120000) deadlines.add(timer);
    return timer;
  });
  t.mock.method(globalThis, 'clearTimeout', (timer: ReturnType<typeof setTimeout>) => {
    if (deadlines.has(timer)) cleared.add(timer);
    return cancel(timer);
  });

  app.emit({ sysEvent: { eventType: 9 } });
  await until(() => calls.length === 1, 'the microphone open call should be waiting');
  app.document.hidden = true; app.document.dispatchEvent(new Event('visibilitychange'));
  opening.resolve();
  await until(() => app.controller.state.recording&&!app.controller.state.busy, 'microphone startup should finish in native background');
  assert.deepEqual(calls,[true],'phone background must not close the glasses microphone');
  app.emit({sysEvent:{eventType:3,eventSource:2}});
  await until(() => calls.length === 2 && app.controller.state.recording === false, 'ring double tap should cancel in background');
  assert.deepEqual(calls, [true, false]);
  assert.equal([...deadlines].every(timer => cleared.has(timer)), true, 'the cancelled recording deadline must be cleared');

  app.document.hidden = false; app.document.dispatchEvent(new Event('visibilitychange'));
  await settle();
  opening = deferred<void>();
  app.emit({ sysEvent: { eventType: 9 } });
  await until(() => calls.length === 3, 'a second microphone open call should be waiting');
  app.emit({ sysEvent: { eventType: 7 } });
  opening.resolve();
  await until(() => calls.length === 4 && app.controller.state.recording === false, 'system exit cancellation must complete after microphone startup resolves');
  assert.deepEqual(calls, [true, false, true, false]);
  assert.equal(deadlines.size, 2, 'both recordings should have reached their deadline setup');
  assert.equal(cleared.size, deadlines.size, 'no recording deadline should survive either exit path');
});

test('head raise restores the hidden page once and opt-in temple controls send or cancel', async t => {
  const app = await appFixture(t, fixture(), true);
  const imu: boolean[] = [], mic: boolean[] = [];
  Object.assign(app.bridge, {imuControl: async (on: boolean) => { imu.push(on); return true; }});
  app.bridge.audioControl = async (on = false) => { mic.push(on); return true; };
  function pose(degrees: number, times = 1) {
    const a = degrees * Math.PI / 180;
    for (let i = 0; i < times; i++) {
      t.mock.timers.tick(100);
      app.emit({sysEvent:{eventType:8, imuData:{x:Math.sin(a), z:Math.cos(a)}}});
    }
  }
  const neutral = app.controller.measureNeutralPitch();
  await settle(); pose(9, 6);
  assert.ok(Math.abs(await neutral - 9) < 0.001);
  await settle(); assert.deepEqual(imu, [true, false]);
  await app.controller.saveSettings({...app.controller.state.settings, headWake:true, autoHideSeconds:5, headWakeAngle:44, neutralPitch:9});
  await app.controller.showSpace('test-space');
  const prior = app.text();
  t.mock.timers.tick(5000); await settle();
  pose(9); pose(48, 4); await settle(); assert.ok(app.controller.state.displaySleeping);
  pose(55, 3); await settle();
  assert.equal(app.text(), prior); assert.deepEqual(mic, []);
  await app.controller.saveSettings({...app.controller.state.settings,headWakeMic:true});
  t.mock.timers.tick(5000); await settle();
  pose(56, 4); await settle(); assert.ok(app.controller.state.displaySleeping);
  for (const type of [3, 0]) {
    pose(9); pose(55, 3); await settle();
    assert.ok(app.controller.state.recording);
    assert.match(app.text(), /タップ.*送信/);
    app.emit({sysEvent:{eventType:10,eventSource:3}});
    assert.ok(app.controller.state.recording, 'release only ends hold-to-talk');
    app.emit({audioEvent:{audioPcm:new Uint8Array(32000)}});
    app.emit({sysEvent:{eventType:type,eventSource:3}}); await settle();
    assert.equal(app.controller.state.recording,false);
    if(type===3) assert.deepEqual(app.sent,[]);
    t.mock.timers.tick(5000); await settle();
  }
  assert.equal(app.sent.length, 1);
  assert.deepEqual(mic, [true,false,true,false]);
  app.emit({sysEvent:{eventType:7}}); await settle();
  assert.deepEqual(imu, [true,false,true,false]);
});

test('Gadget hold sends one two-minute WAV that fits the deployed relay', async t => {
  const app = await appFixture(t, fixture(), true);
  app.emit({sysEvent:{eventType:9,eventSource:1}}); await settle();
  const frame = new Uint8Array(32000);
  for (let i=0; i<120; i++) {
    assert.ok(app.controller.state.recording);
    app.emit({audioEvent:{audioPcm:frame}});
    t.mock.timers.tick(1000);
  }
  await settle();
  app.emit({sysEvent:{eventType:10,eventSource:1}}); await settle();
  assert.equal(app.sent.length,1);
  const audio = Buffer.from(app.sent[0]!.audio!.data_base64,'base64');
  assert.equal(audio.readUint32LE(24),8000);
  assert.equal(audio.readUInt16LE(34),8);
  assert.equal(audio.readUInt32LE(40)/audio.readUInt32LE(28),120);
  const {validateRequest} = await import('../server/core.mjs');
  assert.doesNotThrow(() => validateRequest(app.sent[0], false));
});

test('two minutes of relay captions respect each socket duration and produce one ordered request', async t => {
  const original = globalThis.WebSocket;
  const sockets: Socket[] = [];
  class Socket {
    static OPEN = 1;
    readyState = 1; bufferedAmount = 0; bytes = 0; index = sockets.length;
    onopen?: () => void; onmessage?: (event:{data:string}) => void;
    constructor() { sockets.push(this); queueMicrotask(() => this.onopen?.()); }
    send(value: string | ArrayBuffer) {
      if (typeof value !== 'string') {
        assert.ok(value.byteLength <= 65536);
        this.bytes += value.byteLength;
        assert.ok(this.bytes <= 30 * 32000);
      } else if (!value) {
        this.onmessage?.({data:JSON.stringify({finished:true, tokens:[{text:'part' + this.index,is_final:true}]})});
      }
    }
    close() { this.readyState = 3; }
  }
  globalThis.WebSocket = Socket as unknown as typeof WebSocket;
  t.after(() => { globalThis.WebSocket = original; });
  const app = await appFixture(t, {...fixture(),capabilities:{audio:true,images:false,spaces:true,live_transcription:true}}, true, {relayToken:'p'.repeat(40)});
  await app.controller.toggleRecording();
  const frame = new Uint8Array(32000);
  for (let i=0; i<120; i++) {
    app.emit({audioEvent:{audioPcm:frame}});
    await settle();
  }
  assert.deepEqual(sockets.map(s => s.bytes), Array(4).fill(960000));
  assert.equal(app.sent.length, 1);
  assert.equal(app.sent[0]!.text, 'part0 part1 part2 part3');
  assert.equal(app.sent[0]!.audio, undefined);
});

test('only a live head-wake utterance endpoint stops capture and sends its finished text once', async t => {
  const sockets: Socket[] = [];
  class Socket {
    static OPEN = 1;
    readyState = 1; bufferedAmount = 0; finishes = 0;
    onopen?: () => void; onmessage?: (e: {data: string}) => void;
    constructor() { sockets.push(this); queueMicrotask(() => this.onopen?.()); }
    send(value: string | ArrayBuffer) { if (value === '') this.finishes++; }
    close() { this.readyState = 3; }
    tokens(tokens: {text: string; is_final: boolean}[], finished = false) {
      this.onmessage?.({data: JSON.stringify({tokens, finished})});
    }
  }
  const original = globalThis.WebSocket;
  globalThis.WebSocket = Socket as unknown as typeof WebSocket;
  t.after(() => { globalThis.WebSocket = original; });
  const app = await appFixture(t, {...fixture(), capabilities:{live_transcription:true}}, true,
    {relayToken:'p'.repeat(40)});
  Object.assign(app.bridge,{imuControl: async () => true});
  await app.controller.saveSettings({...app.controller.state.settings,headWake:true,headWakeMic:true,autoHideSeconds:5});
  const word = (text: string) => ({text, is_final:true});
  const end = word('<end>');
  const frame = new Uint8Array(32000);
  const pose = (degrees: number) => {
    t.mock.timers.tick(100);
    app.emit({sysEvent:{eventType:8,imuData:{x:Math.sin(degrees*Math.PI/180),z:Math.cos(degrees*Math.PI/180)}}});
  };
  async function raise() {
    t.mock.timers.tick(5000); await settle();
    pose(0);pose(55);pose(55);pose(55);await settle();
    assert.equal(app.controller.state.recording,true);
  }
  await raise();
  const first = sockets.at(-1)!;
  first.tokens([end]);
  for (let i=0;i<31;i++) { app.emit({audioEvent:{audioPcm:frame}}); await settle(); }
  const current = sockets.at(-1)!;
  assert.notEqual(first,current);
  first.tokens([word('最初の文。'),end]);
  first.tokens([],true);
  current.tokens([word('次の'),end,{text:'文',is_final:false}]);
  await settle(); assert.equal(app.controller.state.recording,true);
  current.tokens([word('文。'),end]);
  t.mock.timers.tick(800);
  app.emit({audioEvent:{audioPcm:new Uint8Array(3200).fill(32)}});
  t.mock.timers.tick(300); await settle();
  assert.ok(app.controller.state.recording,'resumed audio can precede its first caption');
  current.tokens([{text:'続け',is_final:false}]);
  t.mock.timers.tick(2000); await settle();
  assert.ok(app.controller.state.recording,'new words discard the old endpoint');
  current.tokens([word('続けます。'),end]);
  t.mock.timers.tick(999); await settle();
  assert.ok(app.controller.state.recording);
  t.mock.timers.tick(1); await settle();
  assert.equal(app.controller.state.recording,false);
  assert.equal(current.finishes,1);
  assert.equal(app.sent.length,0,'wait for finalization');
  current.tokens([end]); current.tokens([],true); await settle();
  assert.deepEqual(app.sent.map(request=>request.text),['最初の文。 次の文。続けます。']);

  await raise();
  const cancelled = sockets.at(-1)!;
  app.emit({audioEvent:{audioPcm:frame}});
  cancelled.tokens([word('取り消し'),end]); await settle();
  app.emit({sysEvent:{eventType:3}}); await settle();
  cancelled.tokens([],true); t.mock.timers.tick(2000); await settle();
  assert.equal(app.sent.length,1);

  app.emit({sysEvent:{eventType:9}}); await settle();
  app.emit({audioEvent:{audioPcm:frame}});
  const held=sockets.at(-1)!;
  held.tokens([word('長押し'),end]); await settle();
  assert.equal(held.finishes,0); assert.equal(app.controller.state.recording,true);
  app.emit({sysEvent:{eventType:10}}); await settle(); held.tokens([],true); await settle();
  assert.deepEqual(app.sent.map(request=>request.text),['最初の文。 次の文。続けます。','長押し']);
});

test('only an outstanding turn animates, and its reply removes the image even with a native transfer in flight',async t=>{
  const snapshot=fixture(),app=await appFixture(t,snapshot,true);
  app.controller.state.motions.working={status:'ready',local:true,frames:Array.from({length:16},(_,i)=>Uint8Array.of(i))};
  const ack=deferred<void>();
  let transfers=0;
  t.mock.method(app.bridge,'updateImageRawData',async()=>{
    transfers++;await ack.promise;return ImageRawDataUpdateResult.success;
  });
  await app.controller.sendText('待機を確認');
  assert.equal(transfers,1);assert.match(app.text(),/返信待ち/);
  const id=app.sent.at(-1)!.id;
  snapshot.messages.push({id:'unrelated',from:'Muse',type:'text',text:'別件',reply_to:'older',ts:11});
  await app.controller.refresh();
  assert.equal(app.controller.state.selectedMessageId,id);assert.equal(transfers,1);
  snapshot.messages.push({id:'matching',from:'Muse',type:'text',text:'確認できました',reply_to:id,ts:12});
  const refresh=app.controller.refresh();
  await settle();ack.resolve();await refresh;await settle();
  assert.equal(app.controller.state.selectedMessageId,'matching');
  assert.match(app.text(),/Muse: 確認できました/);assert.doesNotMatch(app.text(),/返信待ち|待機を確認/);
  assert.doesNotMatch(app.controller.state.notice,/応答を待っています/);
  t.mock.timers.tick(5000);await settle();assert.equal(transfers,1);
  await app.controller.showMessage(id);await settle();assert.equal(transfers,1,'a historical input does not start the working motion');
});

test('switching off an available animation stops its transfers and preserves the artwork for reuse', async t => {
  const app = await appFixture(t, fixture(), true, { homeAvatar: 'off', waitingAvatar: 'off' });
  const frames = Array.from({ length: 16 }, (_,i) => Uint8Array.of(i));
  const state = app.controller.state;
  state.motions.idle = { status: 'ready', local: true, frames };
  state.motions.working = { status: 'ready', local: true, frames };
  const transfers = () => app.operations.filter(op => op === 'image').length;
  await app.controller.showGlassesMenu(); await settle();
  assert.equal(transfers(), 0);
  await app.controller.sendText('test message'); await settle();
  assert.match(app.text(), /test message/);
  assert.equal(transfers(), 0);
  await app.controller.saveSettings({ ...state.settings, waitingAvatar: 'animation' }); await settle();
  assert.ok(transfers() > 0);
  assert.match(app.text(), /返信待ち/);
  assert.doesNotMatch(app.text(), /test message/);
  await app.controller.saveSettings({ ...state.settings, waitingAvatar: 'off' }); await settle();
  assert.match(app.text(), /test message/);
  const stopped = transfers();
  t.mock.timers.tick(2000); await settle();
  assert.equal(transfers(), stopped);
  assert.equal(state.motions.working.frames, frames);
  assert.equal(state.settings.images, true);
});

test('a pending read from the previous relay cannot replace or stall custom chat', async t => {
  const app = await appFixture(t);
  const oldRead = deferred<Response>();
  const reading = deferred<void>();
  app.setRead(async () => { reading.resolve(); return oldRead.promise; });
  const pending = app.controller.refresh();
  await reading.promise;
  const next = { messages:[{id:'new-reply', from:'Muse', type:'text' as const, text:'New relay', ts:2}], spaces:[] };
  app.setRead(async () => response(next));
  await app.controller.saveSettings({...app.controller.state.settings, relay:'custom', customRelayUrl:'https://relay.example.test'});
  await until(() => app.controller.state.snapshot.messages[0]?.id === 'new-reply', 'new relay can poll while the old read is pending');
  oldRead.resolve(response(fixture()));
  await pending;
  assert.deepEqual(app.controller.state.snapshot.messages.map(m => m.id), ['new-reply']);
  assert.deepEqual(app.controller.state.selectedSpaceIds, []);
});

test('hidden phone lets G2 send without a fix and attaches only fresh chat location while opted in', async t => {
  const app = await appFixture(t, fixture(), 1_800_000_000_000);
  const pending = deferred<null>();
  let update!: (fix: {latitude:number; longitude:number; timestamp:number}) => void;
  let starts = 0, stops = 0;
  Object.assign(app.bridge, {
    onAppLocationChanged(callback: typeof update) { update = callback; return () => {}; },
    async startAppLocationUpdates() { starts++; return true; },
    async stopAppLocationUpdates() { stops++; return true; },
    getAppLocation: () => pending.promise,
  });
  await app.controller.saveSettings({...app.controller.state.settings, shareLocation:true});
  await settle();
  assert.equal(starts, 1);
  app.document.hidden = true;
  app.document.dispatchEvent(new Event('visibilitychange'));
  async function sendFromGlasses() {
    app.emit({sysEvent:{eventType:9}});
    await settle();
    assert.equal(app.controller.state.recording,true);
    app.emit({audioEvent:{audioPcm:new Uint8Array(24000)}});
    app.emit({sysEvent:{eventType:10}});
    await settle();
    return app.sent.at(-1)!;
  }
  assert.equal(Object.hasOwn(await sendFromGlasses(), 'location'), false);
  const timestamp = Date.now();
  update({latitude:12.125,longitude:-34.5,timestamp});
  assert.deepEqual((await sendFromGlasses()).location, {latitude:12.125,longitude:-34.5,captured_at:timestamp/1000});
  assert.equal(stops,0,'hiding the phone must keep native updates running');
  const input = app.controller.state.snapshot.messages.find(m => m.id === app.sent.at(-1)!.id)!;
  assert.deepEqual(input.sentLocation, app.sent.at(-1)!.location);
  assert.doesNotMatch(input.text, /latitude|12\.125/);
  await app.controller.showMessage(input.id);
  assert.doesNotMatch(app.frames.join('\n'), /latitude|12\.125/);
  await app.controller.requestSpace('test-space');
  assert.equal(Object.hasOwn(app.sent.at(-1)!, 'location'), false);
  t.mock.timers.setTime(timestamp + 300_000);
  await app.controller.sendText('stale');
  assert.equal(Object.hasOwn(app.sent.at(-1)!, 'location'), false);
  assert.equal(app.controller.state.snapshot.messages.find(m => m.id === app.sent.at(-1)!.id)?.sentLocation, undefined);
  await app.controller.saveSettings({...app.controller.state.settings,shareLocation:false});
  update({latitude:12.125,longitude:-34.5,timestamp:Date.now()});
  pending.resolve(null);
  await settle();
  assert.equal(stops,1);
  await app.controller.sendText('off');
  assert.equal(Object.hasOwn(app.sent.at(-1)!, 'location'), false);
});

test('Home settings save chat preferences, preserve the connection and support backing out', async t => {
  const app = await appFixture(t, fixture(), true);
  const before = { ...app.controller.state.settings };
  const tap = async (label: string) => {
    const index = app.items().indexOf(label);
    assert.ok(index >= 0, label);
    app.emit({listEvent: {currentSelectItemIndex: index}});
    await settle();
  };
  const back = async () => { app.emit({sysEvent:{eventType:3}}); await settle(); };
  await tap('設定');
  assert.deepEqual(app.items(), ['チャットに現在地を付ける','画像を使用','チャット表示','返信候補','送信後にチャットへ戻る','自動で非表示','通常の受信間隔']);
  await tap('チャットに現在地を付ける');
  assert.deepEqual(app.items(), ['✓ オフ','オン']);
  await back();
  assert.equal(app.controller.state.settings.shareLocation, false);
  for (const [label, choice] of [
    ['チャットに現在地を付ける', 'オン'], ['位置の取得間隔', '3 分'], ['画像を使用', 'オフ'],
    ['チャット表示', 'メッセージごと'], ['返信候補','Museに任せる'], ['送信後にチャットへ戻る','オフ'], ['自動で非表示','15 秒'], ['通常の受信間隔', '30 秒'],
  ]) {
    await tap(label); await tap(choice);
    assert.ok(app.items().includes('✓ ' + choice));
    await back();
  }
  await back();
  assert.deepEqual(app.items(), ['チャット','スペース','使用状況確認','設定']);
  await app.controller.reloadSettings();
  assert.deepEqual(app.controller.state.settings, {...before,shareLocation:true,locationIntervalMinutes:3,images:false,
    chatLayout:'single',suggestionMode:'auto',returnToChatAfterSend:false,autoHideSeconds:15,pollSeconds:30});
});

test('an older relay, disabled suggestions and an answer without usable choices leave ordinary chat available', async t => {
  const live = fixture(), app = await appFixture(t, live, true, {suggestionMode:'always'});
  await app.controller.sendText('元の質問');
  assert.equal(app.sent[0].kind, 'chat');
  assert.equal(app.sent[0].suggestion_mode, undefined);
  const answer = {id:'answer-old', reply_to:app.sent[0].id, from:'Muse', type:'text' as const, text:'元の回答', ts:12,
    reply_suggestions:['進める','詳しく聞く','見送る']};
  live.messages.push(answer); await app.controller.refresh();
  const ordinary = app.text();
  assert.match(ordinary, /元の回答/); assert.doesNotMatch(ordinary, /返信候補/);
  app.emit({sysEvent:{}}); await settle(); assert.equal(app.text(), ordinary);
  await app.controller.saveSettings({...app.controller.state.settings, suggestionMode:'off'});
  live.capabilities={audio:true, images:false, spaces:true, reply_suggestions:true};
  await app.controller.refresh();
  assert.doesNotMatch(app.text(), /返信候補/);
  await app.controller.sendText('通常の続き'); assert.equal(app.sent[1].suggestion_mode, undefined);
  await app.controller.saveSettings({...app.controller.state.settings, suggestionMode:'auto'});
  await app.controller.sendText('別の質問');
  assert.equal(app.sent[2].suggestion_mode, 'auto');
  const current = {...answer, id:'latest-answer', reply_to:app.sent[2].id, text:'候補がない回答', reply_suggestions:[]};
  live.messages.push(current); await app.controller.refresh();
  assert.match(app.text(), /候補がない回答/); assert.doesNotMatch(app.text(), /返信候補/);
  current.reply_suggestions=['あ'.repeat(40),'詳しく聞く','見送る']; await app.controller.refresh();
  assert.doesNotMatch(app.text(), /返信候補/, 'a choice whose full text would be clipped is never sent');
  current.reply_suggestions=['🦭に任せる','詳しく聞く','見送る']; await app.controller.refresh();
  assert.doesNotMatch(app.text(), /返信候補/, 'a missing G2 glyph cannot silently change a choice');
  await app.controller.showMessage(answer.id); assert.doesNotMatch(app.text(), /返信候補/, 'an earlier exchange stays closed');
});

test('two silent G2 follow-ups send their exact displayed rows once and follow each resulting chat turn', async t => {
  const live: Snapshot = {messages:[], spaces:[], capabilities:{audio:true,images:false,spaces:true,reply_suggestions:true}};
  const app = await appFixture(t, live, true, {suggestionMode:'always', returnToChatAfterSend:false});
  const tap = async () => { app.emit({sysEvent:{eventSource:2}}); await settle(); };
  const choose = (index:number) => app.emit({listEvent:{containerID:14, currentSelectItemIndex:index}});
  app.emit({listEvent:{}}); await settle(); // Enter Chat before sending from the phone.
  await app.controller.sendText('週末の予定を提案して');
  const initial = app.sent[0];
  assert.equal(initial.suggestion_mode, 'always');
  const choices = ['この予定で進める','予算を詳しく聞く','今回は見送る'];
  const firstAnswer = {id:'first-plan', from:'Muse', type:'text' as const, text:Array.from({length:17}, (_,i)=>'日程 '+(i+1)).join('\n'),
    reply_to:initial.id, ts:11, reply_suggestions:choices};
  live.messages.push(firstAnswer); await app.controller.refresh();
  assert.doesNotMatch(app.text(), /返信候補/);
  for (let i=0; i<5 && !app.text().includes('返信候補'); i++) await tap();
  const finalPage = app.text();
  assert.match(finalPage, /日程 17/); assert.match(finalPage, /タップで返信候補/);
  await tap(); assert.deepEqual(app.items(), choices);
  app.emit({sysEvent:{eventType:3}}); await settle();
  assert.equal(app.text(), finalPage); assert.equal(app.sent.length, 1);
  await tap();
  firstAnswer.reply_suggestions = ['別の案で進める', choices[1], choices[2]];
  await app.controller.refresh();
  choose(0); await settle();
  assert.equal(app.sent.length, 1, 'a late selection cannot send a replacement row');
  assert.deepEqual(app.items(), []);
  await tap(); assert.deepEqual(app.items(), firstAnswer.reply_suggestions);
  app.document.hidden = true; app.document.dispatchEvent(new Event('visibilitychange'));
  const receipt = deferred<Response>(); app.setSend(()=>receipt.promise);
  choose(1); choose(1); await settle();
  assert.equal(app.sent.length, 2);
  const first = app.sent[1];
  assert.deepEqual([first.kind, first.text, first.suggestion_for, first.suggestion_mode, first.location],
    ['suggestion_reply', choices[1], firstAnswer.id, 'always', undefined]);
  receipt.resolve(new Response('{}',{status:503})); await settle();
  assert.match(app.text(), /再試行/);
  await app.controller.saveSettings({...app.controller.state.settings, suggestionMode:'auto'});
  t.mock.timers.tick(1000); await settle();
  app.setSend(async()=>new Response('{}')); await tap();
  assert.deepEqual(app.sent[2], first, 'an explicit retry keeps the entire original request');
  assert.equal(app.controller.state.selectedMessageId, first.id); assert.match(app.text(), /返信待ち/);
  const secondChoices = ['この予算で決める','交通費も確認する','決定を保留する'];
  const secondAnswer = {id:'second-plan', from:'Muse', type:'text' as const, text:'合計は5千円です。', ts:13,
    reply_to:first.id, reply_suggestions:secondChoices};
  live.messages.push({id:first.id, from:'You', type:'text', text:first.text, ts:first.created_at}, secondAnswer);
  await app.controller.refresh();
  assert.match(app.text(), /5千円/); await tap(); assert.deepEqual(app.items(), secondChoices);
  choose(0); await settle();
  const second = app.sent[3];
  assert.deepEqual([second.text, second.suggestion_for, second.suggestion_mode], [secondChoices[0], secondAnswer.id, 'auto']);
  assert.notEqual(first.id, second.id);
  live.messages.push({id:second.id, from:'You', type:'text', text:second.text, ts:second.created_at},
    {id:'last', from:'Muse', type:'text', text:'予定をまとめました。', reply_to:second.id, ts:15});
  await app.controller.refresh();
  assert.match(app.text(), /予定をまとめました/);
  assert.deepEqual(app.controller.state.snapshot.messages.filter(row=>row.from==='You').map(row=>row.text).sort(),
    [initial.text, choices[1], secondChoices[0]].sort(), 'phone history contains the initial prompt and one row per actual selection');
});

test('the contextual all-read action preserves chat, hidden messages and future unread arrivals', async t => {
  const live = fixture();
  live.messages.push(...['own','hidden','older','latest'].map((id,i) => ({
    id, from:id==='own'?'You':'Muse', type:'text' as const, text:id, ts:i+2,
  })));
  const app = await appFixture(t, live, true);
  const menu = () => app.menu().map(item => item.itemName);
  assert.deepEqual(menu(), ['全件既読']);
  await app.controller.hideMessages(['hidden']);
  await app.controller.showMessage('latest');
  assert.deepEqual(menu(), ['全件既読','スペース','1件ずつ表示','候補はMuse任せ','候補を毎回依頼']);
  for (const retired of [1,2,4,11]) { app.overlay(retired); await settle(); }
  assert.equal(app.controller.state.recording,false);
  assert.deepEqual(app.controller.state.readIds,['latest']);
  app.overlay(app.menu().find(item => item.itemName==='全件既読')!.itemID); await settle();
  assert.deepEqual(new Set(app.controller.state.readIds), new Set(['test-message','older','latest']));
  assert.deepEqual(app.controller.state.hiddenIds,['hidden']);
  assert.equal(app.controller.state.selectedMessageId,'latest');
  await app.controller.reloadSettings();
  assert.ok(app.controller.state.readIds.includes('older'));
  live.messages.push({id:'future',from:'Muse',type:'text',text:'new',ts:20});
  await app.controller.refresh();
  assert.ok(!app.controller.state.readIds.includes('future'));
  await app.controller.showGlassesMenu();
  app.overlay(app.menu()[0]!.itemID); await settle();
  assert.ok(app.controller.state.readIds.includes('future'));
  assert.deepEqual(app.items(), ['チャット','スペース','使用状況確認','設定']);
});

test('chat menu switches the displayed historical answer, persists its settings and keeps all three shortcuts', async t => {
  const live = fixture();
  live.messages = [
    {id:'input', from:'You', type:'text', text:'古い質問', ts:1},
    {id:'answer', from:'Muse', type:'text', text:'古い回答', reply_to:'input', ts:2},
    {id:'new-input', from:'You', type:'text', text:'別の質問', ts:3},
    {id:'new-answer', from:'Muse', type:'text', text:'別の回答', reply_to:'new-input', ts:4},
  ];
  const app = await appFixture(t, live, true, {savedPrompts:['春','夏','秋']});
  const menu = () => app.menu().map(item => item.itemName);
  assert.deepEqual(menu(), ['全件既読']);
  await app.controller.showSpace('test-space');
  assert.ok(app.menu().every(item => item.itemID < 16));
  await app.controller.showMessage('input');
  assert.equal(app.controller.state.selectedMessageId, 'input');
  assert.match(bodyGeometry(app).body.content, /古い回答/);
  const existing = ['全件既読','スペース','1. 春','2. 夏','3. 秋'];
  assert.deepEqual(menu(), [...existing, '1件ずつ表示','候補はMuse任せ','候補を毎回依頼']);
  assert.equal(new Set(app.menu().map(item => item.itemID)).size, 8);

  const localSet = localStorage.setItem;
  const nativeSet = app.bridge.setLocalStorage;
  localStorage.setItem = () => { throw new Error('storage offline'); };
  app.bridge.setLocalStorage = async () => false;
  app.overlay(16); await settle();
  assert.equal(app.controller.state.settings.chatLayout, 'exchange');
  assert.match(app.text(), /再試行/);
  localStorage.setItem = localSet;
  app.bridge.setLocalStorage = nativeSet;
  app.emit({sysEvent:{}}); await settle();
  assert.equal(app.controller.state.settings.chatLayout, 'single');
  assert.equal(app.controller.state.selectedMessageId, 'answer');
  assert.equal(bodyGeometry(app).input, undefined);
  assert.match(bodyGeometry(app).body.content, /古い回答/);
  assert.deepEqual(menu(), [...existing, '入力と回答を表示','候補はMuse任せ','候補を毎回依頼']);

  app.emit({sysEvent:{eventType:4}});
  app.emit({menuItemClickEvent:{itemID:19}});
  await app.controller.saveSettings({...app.controller.state.settings, theme:'dark'});
  assert.equal(app.controller.state.settings.suggestionMode, 'off', 'the native overlay still owns the screen');
  app.emit({sysEvent:{eventType:5}}); await settle();
  assert.equal(app.controller.state.settings.suggestionMode, 'auto');
  assert.equal(app.controller.state.settings.theme, 'dark');
  app.overlay(17); await settle();
  assert.match(bodyGeometry(app).input.content, /古い質問/);
  assert.match(bodyGeometry(app).body.content, /古い回答/);
  assert.deepEqual(menu(), [...existing,'1件ずつ表示','候補をオフ','候補を毎回依頼']);
  app.emit({sysEvent:{eventType:4}});
  app.emit({menuItemClickEvent:{itemID:20}});
  await app.controller.showMessage('new-answer'); // The phone explicitly opened another message.
  app.emit({sysEvent:{eventType:5}}); await settle();
  assert.equal(app.controller.state.selectedMessageId, 'new-answer');
  await app.controller.reloadSettings();
  assert.equal(app.controller.state.settings.suggestionMode, 'always');
  assert.deepEqual(app.sent, []);
});

test('reply-list menu changes the preference on the same answer without choosing a suggested reply', async t => {
  const live: Snapshot = {messages:[
    {id:'input', from:'You', type:'text', text:'どこに行く？', ts:1},
    {id:'answer', from:'Muse', type:'text', text:'公園に行きましょう。', reply_to:'input', ts:2,
      reply_suggestions:['公園に行く','行き方を聞く','今回は見送る']},
  ], spaces:[], capabilities:{audio:true, images:false, spaces:true, reply_suggestions:true}};
  const app = await appFixture(t, live, true, {suggestionMode:'auto', savedPrompts:['固定','','']});
  const menu = () => app.menu().map(item => item.itemName);
  const openReplies = async () => {
    app.emit({sysEvent:{}}); await settle();
    assert.deepEqual(app.items(), live.messages[1].reply_suggestions);
  };
  await app.controller.showMessage('input'); await openReplies();
  assert.deepEqual(menu(), ['ホーム','1件ずつ表示','候補をオフ','候補を毎回依頼']);
  app.overlay(20); await settle();
  assert.equal(app.controller.state.settings.suggestionMode, 'always');
  assert.equal(app.controller.state.selectedMessageId, 'answer');
  assert.deepEqual(app.items(), []);
  assert.match(bodyGeometry(app).body.content, /公園に行きましょう/);
  await openReplies();
  assert.deepEqual(menu(), ['ホーム','1件ずつ表示','候補をオフ','候補はMuse任せ']);
  app.overlay(16); await settle();
  assert.equal(app.controller.state.settings.chatLayout, 'single');
  assert.match(bodyGeometry(app).body.content, /公園に行きましょう/);
  await openReplies(); app.overlay(18); await settle();
  assert.equal(app.controller.state.settings.suggestionMode, 'off');
  assert.doesNotMatch(app.text(), /タップで返信候補/);
  app.emit({listEvent:{containerID:14, currentSelectItemIndex:0}}); await settle();
  assert.deepEqual(app.sent, []);
  assert.match(bodyGeometry(app).body.content, /公園に行きましょう/);
  await app.controller.sendText('次の質問');
  assert.equal(app.sent.length, 1);
  assert.equal(app.sent[0].suggestion_mode, undefined);
});

test('saved prompts show only their first line and send the full text from Chat and Home', async t => {
  const savedPrompts = ['  日程は？\n箇条書きで。', '', 'Tomorrow?\r\nUse a checklist'];
  const app = await appFixture(t, fixture(), true, {savedPrompts, returnToChatAfterSend:false});
  assert.deepEqual(app.items(),['チャット','スペース','1. 日程は？','3. Tomorrow?','使用状況確認','設定']);
  app.emit({listEvent:{currentSelectItemIndex:0}});
  await settle();
  const prompts = app.menu().filter(item => item.itemID >= 13 && item.itemID <= 15);
  assert.deepEqual(prompts.map(item => item.itemID), [13,15]);
  assert.deepEqual(prompts.map(item => item.itemName), ['1. 日程は？','3. Tomorrow?']);
  for (const {itemName} of prompts) {
    assert.ok(Buffer.byteLength(itemName) <= 32 && getTextWidth(itemName) <= 160);
  }
  app.overlay(13); await settle();
  assert.equal(app.sent.length,1);
  assert.equal(app.sent[0]?.text,savedPrompts[0]);
  await app.controller.showGlassesMenu();
  app.emit({listEvent:{currentSelectItemIndex:3}});
  await settle();
  assert.equal(app.sent[1]?.text,savedPrompts[2]);
  assert.equal(app.controller.state.selectedMessageId,app.sent[1]?.id);
});

for (const relay of ['gadget','gist'] as const) {
  test(`usage on ${relay} accepts only its matching answer and keeps it out of Chat`, async t => {
    const live = fixture();
    const app = await appFixture(t,live,true,{relay,gistId:'0123456789abcdef0123456789abcdef',githubToken:'synthetic'});
    app.emit({listEvent:{currentSelectItemIndex:2}});
    await settle();
    assert.match(app.text(),/Muse の返信待ち/);
    await app.controller.checkUsage();
    assert.equal(app.sent.length,1);
    const req = app.sent[0]!;
    assert.equal(req.text,'Show /subscription-status concisely.');
    assert.equal(req.kind,'chat');
    assert.equal(req.location,undefined);
    live.messages.push({id:'unrelated',from:'Muse',type:'text',text:'different chat',ts:2},
      {id:req.id,from:'You',type:'text',text:req.text,ts:3});
    await app.controller.refresh();
    for (const type of [0,1,2]) app.emit({textEvent:{eventType:type}});
    await settle();
    assert.match(app.text(),/Muse の返信待ち/);
    assert.doesNotMatch(app.text(),/different chat|subscription-status/);
    live.messages.push({id:'usage-reply',from:'Muse',type:'text',text:'Test plan · 450 tokens',ts:4,reply_to:req.id});
    await app.controller.refresh(); await settle();
    assert.match(app.text(),/450 tokens/);
    assert.doesNotMatch(app.text(),/different chat|subscription-status/);
    assert.ok(app.controller.state.snapshot.messages.every(m=>m.id!==req.id&&m.reply_to!==req.id));
    app.emit({textEvent:{eventType:3}}); await settle();
    app.emit({listEvent:{currentSelectItemIndex:2}}); await settle();
    assert.equal(app.sent.length,2);
    await app.controller.refresh(); await settle();
    assert.doesNotMatch(app.text(),/450 tokens/);
    t.mock.timers.tick(120000); await settle();
    assert.match(app.text(),/もう一度確認/);
  });
}
