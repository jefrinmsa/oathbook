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
  $('metrics').replaceChildren(...[
    [Number(r.input).toFixed(0)+' USD','Test tokens spent'],
    [Number(r.output).toFixed(4)+' WETH','Test tokens received'],
    [r.fee+' bps','Hook-selected fee'],
  ].map(([value,label])=>{const box=node('div','');box.append(node('strong',value),node('span',label));return box;}));
  $('timeline').replaceChildren(...r.timeline.map(({step,timestamp,hash})=>{
    const item=node('li',''), link=node('a','Receipt ↗');
    if (/^0x[a-fA-F0-9]{64}$/.test(hash)) link.href='https://sepolia.etherscan.io/tx/'+hash;
    link.setAttribute('aria-label','View '+labels[step]+' receipt');
    item.append(node('strong',labels[step]),node('span',ts(timestamp),'timeline-time'),link);
    return item;
  }));
}
function showWalkthrough(r) {
  const stages = {
    publish: ['Announce the trade', 'The treasury agent publishes the amount, minimum output, and trading window under its ENS name.', 'Treasury agent', 'ENS', r.input+' test USD planned · minimum '+r.minimum+' test WETH'],
    commit: ['Lock a deposit', 'The agent puts up a deposit to back its promise. Oathbook holds it until settlement.', 'Treasury agent', 'Bond vault', r.bond+' test USD locked'],
    lp: ['Prepare liquidity', 'The liquidity bot reads the ENS plan, checks the deposit, and moves its liquidity closer to the pool price before the window opens.', 'Liquidity bot', 'Uniswap pool', 'Liquidity repositioned before the trade'],
    swap: ['Execute the swap', 'The agent trades through the pool during the window. The hook applies the fee for the committed trade.', 'Treasury agent', 'Uniswap pool', r.input+' test USD in · '+Number(r.output).toFixed(4)+' test WETH out · '+r.fee+' bps'],
    settle: ['Return the deposit', 'After the window closes, Oathbook settles the commitment and refunds the deposit because the swap was completed.', 'Bond vault', 'Treasury agent', r.bond+' test USD returned'],
  };
  let index = 0;
  let clock;
  const last = r.timeline.length - 1;
  function stop() {
    clearInterval(clock);
    clock = undefined;
    $('play').textContent = 'Play';
  }
  function show() {
    const [title, explanation, from, to, movement] = stages[r.timeline[index].step];
    $('step').textContent = 'Step '+(index+1)+' of '+r.timeline.length;
    $('action').textContent = title;
    $('explanation').textContent = explanation;
    $('movement').textContent = movement;
    $('actors').replaceChildren(node('strong',from),node('span','→','transfer'),node('strong',to));
    $('back').disabled = index === 0;
    $('next').disabled = index === last;
  }
  $('back').onclick = () => { stop(); index--; show(); };
  $('next').onclick = () => { stop(); index++; show(); };
  $('play').onclick = () => {
    if (clock) return stop();
    if (index === last) { index = 0; show(); }
    $('play').textContent = 'Pause';
    clock = setInterval(() => {
      index++;
      show();
      if (index === last) stop();
    }, 4500);
  };
  $('walkthrough').hidden = false;
  show();
}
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
  ['No announcement',30,9.920546,0.090527,0.034118],
  ['Announcement, same fee',30,9.936976,0.169102,-0.004743],
  ['Announcement, discount',15,9.951877,0.154199,-0.014676],
];
for(const [label,fee,output,cost,net] of comparison){
  const row=node('tr','');
  row.append(node('th',label),node('td',fee+' bps'),node('td',output.toFixed(6)),node('td',net.toFixed(6),net<0?'loss':'gain'));
  row.firstChild.scope='row'; $('results').append(row);
  const line=node('div','','chart-row'), track=node('span','','track'), bar=node('span','','bar');
  bar.style.setProperty('--amount',cost/0.18*100+'%'); bar.style.display='block';track.append(bar);
  line.append(node('span',label),track,node('span',cost.toFixed(6))); $('chart').append(line);
}
$('refresh').addEventListener('click',refresh);
try {
  const response=await fetch('./replay.json');
  if(!response.ok) throw Error('Evidence unavailable');
  replay=await response.json();
  render(replay);
} catch { $('trade-summary').textContent='Verified replay unavailable. Please reload.'; }
void refresh();
