// A real Web Audio renderer catches channel mixing rules that a mock graph cannot.
const test = require('node:test');
const assert = require('node:assert/strict');
const {mkdtempSync, readFileSync, writeFileSync, rmSync} = require('node:fs');
const {tmpdir} = require('node:os');
const path = require('node:path');
const {spawn, spawnSync} = require('node:child_process');
const ts = require('typescript');
const chromium = process.env.CHROMIUM || 'chromium';
const available = spawnSync(chromium, ['--version']).status === 0;

test('stereo, left and right render the correct samples on both outputs, including for mono music', {skip: !available, timeout: 20000}, async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'mcloud-channels-'));
  const html = path.join(dir, 'test.html');
  const js = ts.transpileModule(readFileSync(path.join(__dirname, '../src/Player/SpeakerChannel.ts'), 'utf8'), {compilerOptions: {module:ts.ModuleKind.CommonJS, target:ts.ScriptTarget.ES2020}}).outputText;
  writeFileSync(html, `<script>const exports={};${js}\nwindow.check=async()=>{const rows=[];for(const n of [1,2])for(const mode of ['stereo','left','right']){const ctx=new OfflineAudioContext(2,512,48000),src=ctx.createBufferSource();src.buffer=ctx.createBuffer(n,512,48000);src.buffer.getChannelData(0)[32]=0.25;if(n===2)src.buffer.getChannelData(1)[64]=-0.5;const off=exports.routeSpeakerChannel(ctx,src,ctx.destination,mode);src.start();const out=await ctx.startRendering();rows.push([0,1].map(c=>[out.getChannelData(c)[32],out.getChannelData(c)[64]]));off()}return rows}</script>`);
  const child = spawn(chromium,['--headless=new','--no-sandbox','--disable-gpu','--disable-dev-shm-usage','--remote-debugging-port=0','--user-data-dir='+dir, 'file://'+html],{stdio:['ignore','ignore','pipe']});
  let ws;
  try {
    const endpoint=await new Promise((resolve,reject)=>{let out='';child.stderr.on('data',d=>{out+=d;const m=out.match(/DevTools listening on ws:\/\/127.0.0.1:(\d+)\//);if(m)resolve('http://127.0.0.1:'+m[1])});child.once('exit',code=>reject(Error('Chromium exited: '+code)))});
    let tab;for(let i=0;i<100&&!tab;i++){tab=(await(await fetch(endpoint+'/json/list')).json()).find(p=>p.url.startsWith('file:'));if(!tab)await new Promise(r=>setTimeout(r,30))}
    ws=new WebSocket(tab.webSocketDebuggerUrl);await new Promise((r,j)=>{ws.onopen=r;ws.onerror=j});
    const response=new Promise(resolve=>ws.onmessage=e=>resolve(JSON.parse(e.data)));
    ws.send(JSON.stringify({id:1,method:'Runtime.evaluate',params:{expression:'(async()=>{while(!window.check)await new Promise(r=>setTimeout(r,10));return check()})()',awaitPromise:true,returnByValue:true}}));
    const result=(await response).result;assert.ok(!result.exceptionDetails, result.exceptionDetails?.exception?.description);
    const L=[.25,0],R=[0,-.5];assert.deepEqual(result.result.value, [[L,L],[L,L],[L,L],[L,R],[L,L],[R,R]]);
  } finally {ws?.close();if(child.exitCode===null){const ended=new Promise(r=>child.once('exit',r));child.kill();await ended}rmSync(dir,{recursive:true,force:true,maxRetries:3})}
});
