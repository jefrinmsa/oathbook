const node = (tag, text, cls) => {
  const item = document.createElement(tag);
  item.textContent = text;
  if (cls) item.className = cls;
  return item;
};
const $ = (id) => document.getElementById(id);
const rpcUrl = 'https://ethereum-sepolia-rpc.publicnode.com';
const feed = '0x694AA1769357215DE4FAC081bf1f309aDC325306';
const staleAfterSeconds = 7200;
let replay;
let stopPlayback = () => {};
let observeGraph = () => {};
let requestId = 0;
async function call(to, data) {
  const response = await fetch(rpcUrl, { method:'POST', headers:{'Content-Type':'application/json'},
    body:JSON.stringify({jsonrpc:'2.0',id:++requestId,method:'eth_call',params:[{to,data},'latest']}),
    signal:AbortSignal.timeout(9000) });
  if (!response.ok) throw Error('RPC unavailable');
  const { result, error } = await response.json();
  if (error || !/^0x[0-9a-f]+$/i.test(result)) throw Error('RPC did not return a reading');
  return result.slice(2);
}
const word = (hex, n) => BigInt('0x' + hex.slice(n*64, (n+1)*64));
function bytesAt(hex) {
  const offset = Number(word(hex,0))*2;
  const length = Number(BigInt('0x'+hex.slice(offset,offset+64)));
  return hex.slice(offset+64,offset+64+length*2);
}
function decodeString(hex) {
  return new TextDecoder().decode(Uint8Array.from(bytesAt(hex).match(/../g) ?? [], x => parseInt(x,16)));
}
const ts = (seconds) => new Date(seconds*1000).toLocaleString(undefined,{dateStyle:'medium',timeStyle:'short'});
const labels = { publish:'ENS plan published', commit:'Bond posted', lp:'LP prepared', swap:'Committed swap', settle:'Bond refunded' };
function render(r) {
  $('name').textContent = r.name;
  $('mode').textContent = r.mode;
  $('trade-summary').textContent = 'Play a verified Sepolia trade in under 20 seconds, or step through it at your own pace.';
  showWalkthrough(r);
  $('lp-status').textContent = r.timeline.some(row=>row.step==='lp') ? 'LP repositioning confirmed before the swap window.' :
    'This trade used manually seeded liquidity. The reactive LP comparison below is simulated.';
  $('metrics').replaceChildren(...(r.outcome === 'neutral-refund' ? [
    ['Swap skipped','Committed swap could not execute'],
    [r.bond+' test USD','Bond returned after the reference wait'],
  ] : [
    [Number(r.input).toFixed(0)+' USD','Test tokens spent'],
    [Number(r.output).toFixed(4)+' WETH','Test tokens received'],
    [r.fee+' bps','Hook-selected fee'],
  ]).map(([value,label])=>{const box=node('div','');box.append(node('strong',value),node('span',label));return box;}));
  showReceipts(r);
}
function showReceipts(r) {
  $('timeline').replaceChildren(...r.timeline.map(({step,timestamp,hash,block})=>{
    const item=node('li',''), link=node('a','Receipt ↗');
    if (!r.fork && /^0x[a-fA-F0-9]{64}$/.test(hash)) link.href='https://sepolia.etherscan.io/tx/'+hash;
    link.setAttribute('aria-label','View '+labels[step]+' receipt');
    const evidence=node('details',''), hashText=node('code',hash);
    evidence.append(node('summary','Transaction details'),node('p',(r.fork?'Sepolia fork':'Ethereum Sepolia')+' · Block '+block+' · '+new Date(timestamp*1000).toISOString()),hashText);
    item.append(node('strong',labels[step]),node('span',ts(timestamp),'timeline-time'));
    if (!r.fork) item.append(link);
    item.append(evidence);
    return item;
  }));
}
function showWalkthrough(r) {
  stopPlayback();
  observeGraph();
  const stages = {
    publish: ['Announce the trade', 'The treasury agent publishes the amount, minimum output, and trading window under its ENS name.', 'Treasury agent', 'ENS', r.input+' test USD planned · minimum '+r.minimum+' test WETH'],
    commit: ['Lock a deposit', 'The agent puts up a deposit to back its promise. Oathbook holds it until settlement.', 'Treasury agent', 'Bond vault', r.bond+' test USD locked'],
    lp: ['Prepare liquidity', 'The liquidity bot reads the ENS plan, checks the deposit, and moves its liquidity closer to the pool price before the window opens.', 'Liquidity bot', 'Uniswap pool', 'Liquidity repositioned before the trade'],
    swap: ['Execute the swap', 'The agent trades through the pool during the window. The hook applies the fee for the committed trade.', 'Treasury agent', 'Uniswap pool', r.output ? r.input+' test USD in · '+Number(r.output).toFixed(4)+' test WETH out · '+r.fee+' bps' : 'Swap confirmed. Verifying fill and fee.'],
    settle: ['Return the deposit', r.outcome === 'neutral-refund' ?
      'The committed swap could not execute. The required reference data remained missing after the wait, so Oathbook refunded the bond without reputation credit.' :
      'After the window closes, Oathbook verifies settlement and returns the bond for a completed trade.',
      'Bond vault', 'Treasury agent', r.bond+' test USD returned'],
  };
  let index = r.fork ? Math.max(0,r.timeline.length-1) : 0;
  let clock;
  const last = r.timeline.length - 1;
  const participants = ['Treasury agent','ENS','Bond vault','Liquidity bot','Uniswap pool'];
  const badges = participants.map(label => node('strong',label));
  const route = node('span','','graph-route');
  route.setAttribute('aria-hidden','true');
  const graph = $('actors');
  graph.replaceChildren(...badges,route);
  function drawRoute() {
    const source=graph.querySelector('.from');
    const target=graph.querySelector('.to');
    if (!source || !target) return;
    const bounds=graph.getBoundingClientRect();
    const center = element => {
      const box=element.getBoundingClientRect();
      return [box.left-bounds.left+box.width/2,box.top-bounds.top+box.height/2];
    };
    const [x,y]=center(source), [endX,endY]=center(target);
    route.style.left=x+'px';
    route.style.top=y+'px';
    route.style.width=Math.hypot(endX-x,endY-y)+'px';
    route.style.transform='rotate('+Math.atan2(endY-y,endX-x)+'rad)';
  }
  const observer=new ResizeObserver(drawRoute);
  observer.observe(graph);
  observeGraph=()=>observer.disconnect();
  function showTerms(stage) {
    $('terms').replaceChildren(...[
      ['Spend', r.input+' test USD'],
      ['Minimum output', r.minimum+' test WETH'],
      ['Window', r.opensAt ? ts(r.opensAt)+' – '+ts(r.closesAt) : 'Awaiting published terms'],
      ['Bond', r.bond+' test USD'],
      ['Outcome', stage === 'settle' && (r.output || r.outcome) ? 'Bond returned in full' : 'See settlement step'],
      ['Commitment ID', r.commitment],
    ].flatMap(([label,value])=>[node('dt',label),node('dd',value)]));
  }
  function stop() {
    clearInterval(clock);
    clock = undefined;
    $('play-fill')?.classList.remove('run');
    $('play').textContent = 'Play';
  }
  stopPlayback = stop;
  function show() {
    const [title, explanation, from, to, movement] = stages[r.timeline[index].step];
    $('step').textContent = 'Step '+(index+1)+' of '+r.timeline.length;
    $('action').textContent = title;
    $('explanation').textContent = explanation;
    $('movement').textContent = movement;
    for (const badge of badges) {
      badge.classList.toggle('from',badge.textContent===from);
      badge.classList.toggle('to',badge.textContent===to);
    }
    graph.setAttribute('aria-label',from+' to '+to);
    route.classList.remove('active');
    drawRoute();
    requestAnimationFrame(()=>route.classList.add('active'));
    showTerms(r.timeline[index].step);
    [...$('progress').children].forEach((li, i) => { li.dataset.state = i < index ? 'done' : i === index ? 'current' : 'next'; li.firstChild.toggleAttribute('aria-current', i === index); });
    const scene = $('scene'); scene.classList.remove('enter'); void scene.offsetWidth; scene.classList.add('enter');
    const fill = $('play-fill'); fill.classList.remove('run'); void fill.offsetWidth; if (clock) fill.classList.add('run');
    $('back').disabled = index === 0;
    $('next').disabled = index === last;
  }
  $('back').onclick = () => { stop(); index--; show(); };
  $('next').onclick = () => { stop(); index++; show(); };
  $('play').onclick = () => {
    if (clock) return stop();
    if (index === last) { index = 0; show(); }
    $('play').textContent = 'Pause';
    $('play-fill').classList.add('run');
    clock = setInterval(() => {
      index++;
      show();
      if (index === last) stop();
    }, 4500);
  };
  // A clickable rail of the five steps: done, current, still to come.
  const shortName = { publish: 'Announce', commit: 'Deposit', lp: 'Liquidity', swap: 'Swap', settle: 'Return' };
  $('progress').replaceChildren(...r.timeline.map((item, i) => {
    const li = node('li', '');
    const button = node('button', '');
    button.type = 'button';
    button.append(node('span', String(i + 1).padStart(2, '0'), 'n'), node('span', shortName[item.step] ?? item.step, 'label'));
    button.setAttribute('aria-label', 'Go to step ' + (i + 1) + ': ' + stages[item.step][0]);
    button.onclick = () => { stop(); index = i; show(); };
    li.append(button);
    return li;
  }));
  $('walkthrough').hidden = false;
  show();
}
let loadingRun = false;
async function watchFork(id) {
  if (loadingRun) return;
  loadingRun = true;
  $('run-demo').disabled = true;
  $('return-replay').hidden = false;
  let count = 0;
  try {
    for (;;) {
      const response = await fetch('./api/runs/'+id);
      if (!response.ok) throw Error('Fork session is unavailable.');
      const run = await response.json();
      $('fork-status').textContent = run.status === 'failed' ? run.error :
        run.status === 'complete' ? 'Fork demo complete. Verified against the fork receipts.' :
        'Fork demo running · '+run.events.length+' confirmed steps';
      if (run.replay) {
        render({...run.replay,fork:true,mode:'Fork demo'});
        $('trade-summary').textContent='Completed in your isolated Sepolia fork.';
      } else if (run.events.length > count) {
        count = run.events.length;
        $('mode').textContent='Fork demo';
        const pending={fork:true,input:run.input,minimum:run.minimum,bond:'1',timeline:run.events,
          ...run.window,commitment:run.events.find(event=>event.commitment)?.commitment ?? 'Awaiting LP verification'};
        $('metrics').replaceChildren();
        $('lp-status').textContent='';
        $('trade-summary').textContent='Watching your isolated Sepolia fork.';
        showWalkthrough(pending);
        showReceipts(pending);
      }
      if (run.status !== 'running') return;
      await new Promise(resolve=>setTimeout(resolve,750));
    }
  } catch (error) {
    $('fork-status').textContent=error.message;
  } finally {
    loadingRun=false;
    $('run-demo').disabled=false;
  }
}
$('fork-form').addEventListener('submit',async event=>{
  event.preventDefault();
  if (loadingRun || $('run-demo').disabled) return;
  $('run-demo').disabled=true;
  $('fork-status').textContent='Starting an isolated Sepolia fork…';
  try {
    const response=await fetch('./api/runs',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify(Object.fromEntries(new FormData(event.currentTarget)))});
    const run=await response.json();
    if (!response.ok) throw Error(run.error);
    sessionStorage.setItem('oathbook-fork-run',run.id);
    await watchFork(run.id);
  } catch(error) {
    $('fork-status').textContent=error.message;
  } finally {
    $('run-demo').disabled=false;
  }
});
$('return-replay').onclick=()=>{
  sessionStorage.removeItem('oathbook-fork-run');
  location.reload();
};
async function refresh() {
  $('refresh').disabled=true;
  try {
    const [hex,decimals]=await Promise.all([call(feed,'0xfeaf968c'),call(feed,'0x313ce567')]);
    const answer=word(hex,1), at=Number(word(hex,3)), d=Number(word(decimals,0)), now=Date.now()/1000;
    if(answer===0n || answer >= 2n**255n || at===0 || at>now+60 || d>18) throw Error('Invalid oracle result');
    const value=Number(answer)/10**d;
    const stale=now-at>staleAfterSeconds;
    $('price').textContent=(stale?'Stale · ':'')+value.toLocaleString('en-US',{style:'currency',currency:'USD'});
    $('updated').textContent='Updated '+ts(at)+'. Demo freshness threshold: 2 hours.';
  } catch {
    $('price').textContent='Live price unavailable';
    $('updated').textContent='The oracle did not supply a usable reading.';
  } finally {
    $('refresh').disabled=false;
  }
  if(!replay) return;
  try {
    const {address,textData,addressData,historicalPlan}=replay.currentEns;
    const [result,resolved]=await Promise.all([call(address,textData),call(address,addressData)]);
    const value=decodeString(bytesAt(result)), agent=bytesAt(resolved);
    if(agent.length!==64 || BigInt('0x'+agent)===0n) throw Error('No resolved address');
    $('ens').textContent='Agent 0x'+agent.slice(-40)+' · '+(value===historicalPlan?'Current plan matches this replay.':'Current plan differs from this replay.');
  } catch { $('ens').textContent='Current ENS records unavailable. The historical receipts remain available.'; }
}
const comparison=[
    ['No announcement',30,9.920546,0.099862,0.034426],
    ['Announcement, same fee',30,9.936976,0.194571,0.001777],
    ['Announcement, discount',15,9.951877,0.180041,-0.008156],
];
for(const [label,fee,output,cost,net] of comparison){
  const row=node('tr','');
  row.append(node('th',label),node('td',fee+' bps'),node('td',output.toFixed(6)),node('td',net.toFixed(6),net<0?'loss':'gain'));
  row.firstChild.scope='row'; $('results').append(row);
  const line=node('div','','chart-row'), track=node('span','','track'), bar=node('span','','bar');
    bar.style.setProperty('--amount',cost/Math.max(...comparison.map(scenario => scenario[3]))*100+'%'); bar.style.display='block';track.append(bar);
  line.append(node('span',label),track,node('span',cost.toFixed(6))); $('chart').append(line);
}
$('refresh').addEventListener('click',refresh);
try {
  const response=await fetch('./replay.json');
  if(!response.ok) throw Error('Evidence unavailable');
  replay=await response.json();
  render(replay);
  const run = sessionStorage.getItem('oathbook-fork-run');
  if (run) void watchFork(run);
} catch { $('trade-summary').textContent='Verified replay unavailable. Please reload.'; }
void refresh();
