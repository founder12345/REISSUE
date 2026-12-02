import { readFile } from 'node:fs/promises';

const flags=process.argv.slice(2);
const loaded=flags.includes('--loaded');
const latencyOnly=flags.includes('--latency-only');
if (flags.some(flag=>flag!=='--loaded'&&flag!=='--latency-only') || (loaded&&latencyOnly)) {
  throw Error('Use either --loaded or --latency-only, or omit both to check seeded relevance.');
}

async function corpus(filename) {
  return JSON.parse(await readFile(new URL('../tests/search/'+filename,import.meta.url),'utf8'));
}

const seedCases=await corpus('queries.json');
const loadedCases=loaded?await corpus('loaded-queries.json'):[];
const origin=process.env.SEARCH_TEST_ORIGIN??'http://localhost:3210';
const repeats=Number(process.env.SEARCH_TEST_REPEATS??1);
const concurrency=Number(process.env.SEARCH_TEST_CONCURRENCY??1);
const p95LimitMs=Number(process.env.SEARCH_TEST_P95_LIMIT_MS??300);
if (!Number.isSafeInteger(repeats)||repeats<1||!Number.isSafeInteger(concurrency)||concurrency<1) {
  throw Error('Set positive integer benchmark settings.');
}
if (!Number.isFinite(p95LimitMs)||p95LimitMs<=0) throw Error('Set a positive latency limit.');

async function run({query,expected}) {
  const url=new URL('/api/suggest',origin);
  url.searchParams.set('q',query);
  const start=performance.now();
  const response=await fetch(url,{signal:AbortSignal.timeout(10000)});
  if (!response.ok) throw Error(response.status+' for '+query);
  const data=await response.json();
  const elapsed=performance.now()-start;
  if (!Array.isArray(data?.items)||!Number.isSafeInteger(data.total)||data.total<0) {
    throw Error('Invalid autocomplete response for '+query);
  }
  const products=data.items.filter(item=>item?.kind==='Product');
  if (products.length>5||products.length>data.total||
      products.some(item=>typeof item.href!=='string'||!/^\/products\/[^/?#]+$/.test(item.href))) {
    throw Error('Invalid product suggestions for '+query);
  }
  const slugs=products.map(item=>item.href.slice('/products/'.length));
  if (new Set(slugs).size!==slugs.length) throw Error('Duplicate product suggestions for '+query);
  const rank=expected===null?Number(data.total===0&&slugs.length===0):slugs.indexOf(expected)+1;
  return {query,expected,actual:slugs[0]??null,rank,elapsed};
}

async function sample(cases) {
  const queue=Array.from({length:repeats},()=>cases).flat();
  const results=new Array(queue.length);
  let index=0;
  await Promise.all(Array.from({length:Math.min(concurrency,queue.length)},async ()=>{
    while(index<queue.length) {
      const current=index++;
      results[current]=await run(queue[current]);
    }
  }));
  return results;
}

function relevance(results) {
  const misses=results.filter(row=>row.rank!==1);
  return {
    checked:results.length,passed:results.length-misses.length,
    errors:misses.slice(0,30).map(({query,expected,actual,rank})=>({query,expected,actual,rank})),
  };
}

await run(seedCases[0]);
const workload=await sample(seedCases);
const times=workload.map(row=>row.elapsed).sort((a,b)=>a-b);
const at=percentile=>times[Math.ceil(percentile*times.length)-1];
const p95=at(.95);
const timing={
  p50Ms:Number(at(.5).toFixed(1)),p95Ms:Number(p95.toFixed(1)),
  p99Ms:Number(at(.99).toFixed(1)),maxMs:Number(times.at(-1).toFixed(1)),
};
const seedRelevance=relevance(workload);
const checked=loaded?relevance(await sample(loadedCases)):latencyOnly?null:seedRelevance;
const latencyPassed=p95<=p95LimitMs;
console.log(JSON.stringify({
  mode:loaded?'loaded':latencyOnly?'latency-only':'seeded',
  workload:{cases:seedCases.length,requests:workload.length,concurrency,...timing},
  relevance:checked,
  ...(loaded?{
    latency:{p95LimitMs,passed:latencyPassed},
    seededExpectationsOnLoadedCatalogue:{matched:seedRelevance.passed,checked:seedRelevance.checked},
  }:{}),
},null,2));
if ((checked&&checked.passed!==checked.checked)||(loaded&&!latencyPassed)) process.exitCode=1;
