const $ = id => document.getElementById(id);
const form = $('live-terms');
const fields = [...form.querySelectorAll('input')];
const stages = {publish:'ENS plan published',approve:'Bond tokens approved',bond:'Bond posted',lp:'LP liquidity prepared',swapApproval:'Swap input approved',swap:'Swap confirmed',settle:'Bond settled'};
const chain = '0xaa36a7';
const originalBook = '0x1010253fc9d4496be4327cf386353806294092b5';
let wallet;
let activeBook;
let session;
let busy = false;
let noticeSeconds = 3600;

const storage = () => 'oathbook-live-'+wallet.toLowerCase()+'-'+activeBook.toLowerCase();
const status = value => {
  $('live-status').textContent=$('live-workspace').hidden ? value : '';
  $('live-action-status').textContent=$('live-workspace').hidden ? '' : value;
};
const localTime = value => {
  const date = new Date(value);
  return new Date(date.getTime()-date.getTimezoneOffset()*60000).toISOString().slice(0,16);
};
const utc = value => {
  const date=new Date(value);
  if (!Number.isFinite(date.getTime())) throw Error('Choose a valid trade window.');
  return date.toISOString();
};
async function request(action,terms={},hash) {
  const response=await fetch('./api/live-judge?'+new URLSearchParams({
    action,wallet,...terms,...(hash ? {hash} : {}),
  }),{cache:'no-store'});
  if (!response.headers.get('content-type')?.includes('application/json')) {
    throw Error('The public Sepolia signing service is unavailable.');
  }
  const result=await response.json();
  if (!response.ok) throw Error(result.error || 'The Sepolia request failed.');
  return result;
}
function save() { sessionStorage.setItem(storage(),JSON.stringify(session)); }
function render() {
  const entries=session?.receipts || {};
  $('live-new').hidden=!entries.settle;
  $('live-new').disabled=busy;
  fields.forEach(field=>{ field.disabled=busy || !!entries.publish || !!session?.pending; });
  $('live-connect').disabled=busy;
  $('live-suggest').disabled=busy || !!entries.publish || !!session?.pending;
  $('live-publish').disabled=busy || !!entries.publish || (!!session?.pending && session.pending.stage!=='publish');
  $('live-post').disabled=busy || !entries.publish || !!entries.bond;
  $('live-swap').hidden=!entries.bond || !!entries.swap || !!entries.settle;
  const now=Date.now();
  const opens=Date.parse(session?.terms?.opensAt);
  const closes=Date.parse(session?.terms?.closesAt);
  const time=value=>new Date(value).toLocaleTimeString();
  $('live-timing').textContent=!entries.bond ? '' : entries.settle ? 'Bond settled.' :
    now<opens ? 'Swap opens at '+time(opens)+'. You can approve the swap input now.' :
    now<closes ? (entries.swap ? 'Swap confirmed. Settlement opens at '+time(closes)+'.' : 'Swap is open until '+time(closes)+'.') :
    entries.swap ? 'Settlement is available. The refund appears here once confirmed.' :
      'Swap window closed. Settlement uses the missed-trade rules.';
  $('live-swap').disabled=(!session?.pending && (now<opens || now>=closes)) || busy || session?.pending?.stage==='settle';
  const approveSwap=$('live-approve-swap');
  approveSwap.hidden=!entries.bond || !!entries.swapApproval || !!entries.swap || !!entries.settle || (now>=closes && session?.pending?.stage!=='swapApproval');
  approveSwap.disabled=busy || (!!session?.pending && session.pending.stage!=='swapApproval');
  approveSwap.textContent=session?.pending?.stage==='swapApproval' ? 'Verify swap approval' : 'Approve swap input';
  $('live-settle').hidden=!entries.bond || !!entries.settle;
  $('live-settle').disabled=(now<closes && !session?.pending) || busy || (!!session?.pending && session.pending.stage!=='settle');
  $('live-swap').textContent=session?.pending ? 'Verify pending swap transaction' : 'Execute committed swap';
  $('live-settle').textContent=session?.pending?.stage==='settle' ? 'Verify settlement' : 'Settle bond';
  $('live-edit').hidden=!entries.publish || !!entries.bond;
  $('live-edit').disabled=busy || !!session?.pending;
  $('live-post').textContent=!entries.publish ? 'Publish before posting bond' :
    session?.pending && session.pending.stage!=='publish' ? 'Verify pending transaction' : 'Post bond';
  $('live-publish').textContent=session?.pending?.stage==='publish' ? 'Verify pending publication' : 'Publish plan';
  $('live-ens-node').classList.toggle('confirmed',!!entries.publish);
  $('live-vault-node').classList.toggle('confirmed',!!entries.bond);
  const cutoff=Date.parse(form.elements.opensAt.value)-noticeSeconds*1000;
  if (Number.isFinite(cutoff)) {
    const ended=cutoff<Date.now();
    $('live-notice').textContent=(ended && !entries.bond ? 'Bond deadline passed. ' : 'Post bond by ')+
      new Date(cutoff).toLocaleString()+'. The pool requires '+noticeSeconds/60+' minutes of advance notice.';
  }
  $('live-lp-status').textContent=!entries.bond ? '' : entries.lp ? 'LP preparation confirmed.' :
    (session.bondChecked ? 'Dashboard verified the bond. ' : '')+
    (now<opens ? 'Waiting for LP preparation before '+time(opens)+'.' : 'No LP preparation receipt found yet.');
  $('live-commitment').hidden=!entries.bond;
  $('live-commitment').textContent=entries.bond ? 'Commitment ID '+entries.bond.commitment : '';
  const receipts=$('live-receipts');
  const signature=JSON.stringify(entries);
  if (receipts.dataset.signature===signature) return;
  receipts.dataset.signature=signature;
  receipts.replaceChildren(...Object.entries(entries).map(([stage,receipt])=>{
    const item=document.createElement('li');
    const link=document.createElement('a');
    link.href='https://sepolia.etherscan.io/tx/'+receipt.hash;
    link.textContent=stages[stage];
    item.append(link,document.createTextNode(' · Block '+receipt.block+' · '+new Date(receipt.timestamp).toLocaleString()+' · '+receipt.hash+(receipt.detail ? ' · '+receipt.detail : '')));
    return item;
  }));
}
async function checkSigner() {
  if (await ethereum.request({method:'eth_chainId'})!==chain) throw Error('Switch MetaMask to Sepolia.');
  const [selected]=await ethereum.request({method:'eth_accounts'});
  if (!selected || selected.toLowerCase()!==wallet.toLowerCase()) throw Error('Reconnect the Oathbook Judge wallet.');
}
async function confirmPending() {
  const {stage,hash}=session.pending;
  status('Waiting for '+stages[stage].toLowerCase()+' on Sepolia…');
  for(let attempt=0;attempt<35;attempt++) {
    await checkSigner();
    const receipt=await ethereum.request({method:'eth_getTransactionReceipt',params:[hash]});
    if (receipt) {
      if (receipt.status!=='0x1') {
        delete session.pending;
        save();
        throw Error('The transaction reverted. Review it before trying again.');
      }
      session.receipts[stage]=await request('verify-'+stage,session.terms,hash);
      delete session.pending;
      save();
      status(stages[stage]+' on public Sepolia.');
      return stage;
    }
    await new Promise(resolve=>setTimeout(resolve,2000));
  }
  throw Error('The transaction is still pending. Use the verify button to check it again.');
}
async function sign(stage,transaction) {
  await checkSigner();
  status('Review this transaction in MetaMask.');
  const hash=await ethereum.request({method:'eth_sendTransaction',params:[transaction]});
  session.pending={stage,hash};
  save();
  return confirmPending();
}
async function run(action) {
  if (busy) return;
  busy=true;
  render();
  try { await action(); } catch(error) { status(error.message); }
  finally { busy=false; render(); }
}
$('live-connect').onclick=()=>run(async()=>{
  if (!window.ethereum) throw Error('Open this page with MetaMask to connect.');
  const [selected]=await ethereum.request({method:'eth_requestAccounts'});
  if (!selected) throw Error('Choose the Oathbook Judge account in MetaMask.');
  if (await ethereum.request({method:'eth_chainId'})!==chain) {
    await ethereum.request({method:'wallet_switchEthereumChain',params:[{chainId:chain}]});
  }
  $('live-workspace').hidden=true;
  session=undefined;
  wallet=selected;
  const config=await request('connect');
  activeBook=config.book || originalBook;
  noticeSeconds=config.noticeSeconds ?? noticeSeconds;
  const legacy=activeBook.toLowerCase()===originalBook ? sessionStorage.getItem('oathbook-live-'+wallet.toLowerCase()) : null;
  session=JSON.parse(sessionStorage.getItem(storage()) || legacy || 'null') || {receipts:{}};
  const terms=session.terms || config;
  form.elements.opensAt.value=localTime(terms.opensAt);
  form.elements.closesAt.value=localTime(terms.closesAt);
  form.elements.input.value=session.terms?.input || '10';
  form.elements.minimum.value=session.terms?.minimum || '9';
  $('live-identity').textContent=config.name;
  $('live-bond').textContent=config.bond+' test USD';
  $('live-balance').textContent=config.balance===undefined ? '' : 'Wallet balance: '+config.balance+' test USD';
  $('live-workspace').hidden=false;
  status(session.pending ? 'A previous transaction is pending verification.' : 'Oathbook Judge connected on Sepolia.');
});
form.elements.opensAt.addEventListener('input',render);
$('live-suggest').onclick=()=>run(async()=>{
  const config=await request('connect');
  form.elements.opensAt.value=localTime(config.opensAt);
  form.elements.closesAt.value=localTime(config.closesAt);
  status('Suggested times refreshed. You can still edit both.');
});
$('live-edit').onclick=()=>{
  if (busy || session?.pending || session?.receipts.bond) return;
  session={receipts:{}};
  save();
  status('Edit the terms and publish them again before posting a bond.');
  render();
};
form.onsubmit=event=>{
  event.preventDefault();
  if (!wallet || busy) return;
  const {input,minimum,opensAt,closesAt}=Object.fromEntries(new FormData(form));
  void run(async()=>{
    if (session.pending) { await confirmPending(); return; }
    session.terms={input,minimum,opensAt:utc(opensAt),closesAt:utc(closesAt),nonce:String(Date.now())};
    const {transaction}=await request('publish',session.terms);
    await sign('publish',transaction);
  });
};
$('live-post').onclick=()=>run(async()=>{
  if (!session?.receipts.publish || session.receipts.bond) return;
  if (session.pending) { if (await confirmPending()==='bond') return; }
  let prepared=await request('bond',session.terms);
  if (prepared.approvalRequired) {
    const {transaction}=await request('approve',session.terms);
    await sign('approve',transaction);
    prepared=await request('bond',session.terms);
  }
  if (!prepared.transaction) throw Error('The bond allowance is still missing.');
  await sign('bond',prepared.transaction);
});
$('live-approve-swap').onclick=()=>run(async()=>{
  if (session.pending) { await confirmPending(); return; }
  const {transaction}=await request('swapApproval',session.terms);
  await sign('swapApproval',transaction);
});
$('live-swap').onclick=()=>run(async()=>{
  if (!session?.receipts.bond || session.receipts.swap || session.receipts.settle) return;
  if (session.pending && await confirmPending()==='swap') return;
  let prepared=await request('swap',session.terms);
  if (prepared.approvalRequired) {
    const {transaction}=await request('swapApproval',session.terms);
    await sign('swapApproval',transaction);
    prepared=await request('swap',session.terms);
  }
  if (!prepared.transaction) throw Error('The swap input allowance is still missing.');
  await sign('swap',prepared.transaction);
});
$('live-settle').onclick=()=>run(async()=>{
  if (!session?.receipts.bond || session.receipts.settle) return;
  if (session.pending) { await confirmPending(); return; }
  const {transaction}=await request('settle',session.terms);
  await sign('settle',transaction);
});

$('live-new').onclick=()=>run(async()=>{
  if (!session?.receipts.settle) return;
  const config=await request('connect');
  session={receipts:{}};
  save();
  form.elements.opensAt.value=localTime(config.opensAt);
  form.elements.closesAt.value=localTime(config.closesAt);
  status('Review the terms and publish a new plan.');
});
setInterval(render,1000);
setInterval(async()=>{
  const trade=session;
  const bond=trade?.receipts.bond;
  if (busy || !bond || trade.pending || trade.receipts.settle || Date.now()<Date.parse(trade.terms.closesAt)) return;
  try {
    const result=await request('settlement-status',{...trade.terms,fromBlock:bond.block});
    if (!result.pending && session===trade && !busy && !trade.pending) {
      trade.receipts.settle=result;
      save();
      status('Bond settlement confirmed on Sepolia.');
      render();
    }
  } catch {
    // A temporary read failure will be retried on the next poll.
  }
},12000);

setInterval(async()=>{
  const trade=session;
  const bond=trade?.receipts.bond;
  if (busy || !bond || trade.receipts.lp || trade.receipts.settle) return;
  try {
    const result=await request('lp-status',{...trade.terms,fromBlock:bond.block});
    if (session!==trade || busy) return;
    if (result.pending) trade.bondChecked=result.bondChecked;
    else trade.receipts.lp=result;
    save();
    render();
  } catch {
    // A temporary read failure will be retried on the next poll.
  }
},8000);
