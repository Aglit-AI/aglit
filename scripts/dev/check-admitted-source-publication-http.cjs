'use strict';
// Loopback-only GitHub collaborator for check-admitted-source-policy.cjs.
const {isMainThread,workerData}=require('node:worker_threads');
if(isMainThread)throw Error('Owned fixture worker only');
const fs=require('node:fs'),http=require('node:http'),crypto=require('node:crypto'),{execFileSync}=require('node:child_process');
const git=(repo,args)=>execFileSync('git',args,{cwd:repo,encoding:'utf8'}).trim(),json=value=>JSON.stringify(value),digest=value=>'sha256:'+crypto.createHash('sha256').update(value).digest('hex');
function request(s,args){
 const head=s.headOverride||git(s.repo,['rev-parse','HEAD']);
 if(args[0]==='api'){
  if(args[1]==='graphql'){const tag=args.find(v=>v.startsWith('tag='))?.slice(4),r=s.releases?.[tag];return{data:{repository:{release:r?{databaseId:r.id,isDraft:r.draft}:null}}};}
  const route=args.find(v=>v.startsWith('repos/'));if(!route)throw Error('Unknown fixture API');
  if(route.endsWith('/git/ref/heads/master')){const sha=s.racing?((s.count||0)%2===0?head:'f'.repeat(40)):s.unknown?'invalid':head;s.count=(s.count||0)+1;return{ref:'refs/heads/master',object:{type:'commit',sha}};}
  if(route.includes('/compare/')){
   const [from,to]=route.split('/compare/')[1].split('...'),dest=to==='master'?head:to;
   const rows=git(s.repo,['diff','--name-status','--find-renames',from,dest]).split('\n').filter(Boolean).map(line=>{const [status,a,b]=line.split('\t');return{status:status[0]==='R'?'renamed':status==='A'?'added':status==='D'?'removed':'modified',filename:b||a,...(b?{previous_filename:a}:{}),sha:'a'.repeat(40)};});
   return{status:s.diverged?'diverged':from===dest?'identical':'ahead',base_commit:{sha:from},merge_base_commit:{sha:from},files:s.capped?Array.from({length:300},(_,i)=>({filename:'docs/'+i,status:'modified',sha:'a'.repeat(40)})):rows};
  }
  if(route.includes('/contents/')){const [file,rev]=route.split('/contents/')[1].split('?ref='),content=execFileSync('git',['show',rev+':'+file],{cwd:s.repo});return{type:'file',path:file,size:content.length,sha:crypto.createHash('sha1').update(Buffer.from('blob '+content.length+'\0')).update(content).digest('hex'),encoding:'base64',content:content.toString('base64')};}
  if(route.includes('/git/blobs/')){const sha=route.split('/git/blobs/')[1],content=execFileSync('git',['cat-file','blob',sha],{cwd:s.repo});return{sha,size:content.length,encoding:'base64',content:content.toString('base64')};}
  if(route.includes('/releases/assets/')){const id=Number(route.split('/releases/assets/')[1]);for(const r of Object.values(s.releases||{})){const a=r.assets.find(a=>a.id===id);if(a)return{raw:Buffer.from(s.payloads[id],'base64').toString()};}throw Error('Unknown fixture asset');}
  if(route.includes('/releases/tags/')){const r=s.releases?.[route.split('/releases/tags/')[1]];if(!r||r.draft)return{missing:true};return r;}
  if(route.includes('/releases/')){const r=Object.values(s.releases||{}).find(r=>r.id===Number(route.split('/releases/')[1]));if(!r)throw Error('Unknown fixture release');return r;}
  return{private:false,archived:false,permissions:{push:true}};
 }
 if(args[0]!=='release')throw Error('Unknown fixture command');
 const [_,action,tag]=args,option=name=>args[args.indexOf(name)+1];s.releases||={};s.payloads||={};s.mutations||=[];s.attempts||=[];
 const file=action==='upload'?args[3]:null,name=file?.split('/').at(-1),key=action==='create'?(tag.startsWith('updates-')?'os-pointer':'first-write'):action==='upload'&&name==='github-release-mac.json'&&!tag.startsWith('updates-')?'receipt-upload':action==='edit'&&!tag.startsWith('updates-')?'draft-exposure':'asset';
 s.attempts.push(key);if(s.stop===key)return{stopped:true};
 if(action==='create'){s.releases[tag]={id:Object.keys(s.releases).length+1,tag_name:tag,draft:args.includes('--draft'),prerelease:false,assets:[],body:args.includes('--notes-file')?fs.readFileSync(option('--notes-file'),'utf8'):option('--notes'),html_url:'https://example.invalid/fixture/'+tag};}
 else if(action==='upload'){const r=s.releases[tag];if(!r)throw Error('Missing fixture draft');const b=fs.readFileSync(file),id=100+Object.keys(s.payloads).length;r.assets.push({id,name,size:b.length,digest:digest(b),state:'uploaded',updated_at:'2026-10-24T00:00:00Z'});s.payloads[id]=b.toString('base64');}
 else if(action==='edit'){const r=s.releases[tag];if(!r)throw Error('Missing fixture release');if(args.includes('--draft=false'))r.draft=false;if(args.includes('--notes-file'))r.body=fs.readFileSync(option('--notes-file'),'utf8');}
 else throw Error('Unknown fixture mutation');
 s.mutations.push(key);if(s.advanceAfter===key)s.headOverride=s.nextSource;return{raw:''};
}
http.createServer((req,res)=>{try{const s=JSON.parse(fs.readFileSync(workerData.state)),url=new URL(req.url,'http://fixture.invalid');if(url.pathname!=='/gh')throw Error('Unknown fixture endpoint');const args=JSON.parse(url.searchParams.get('args')),value=request(s,args);fs.writeFileSync(workerData.state,json(s),{mode:0o600});const result=value.missing?{status:1,stdout:'HTTP/2 404\n',stderr:''}:value.stopped?{status:73,stdout:'',stderr:'fixture-stopped-at-boundary'}:{status:0,stdout:Object.hasOwn(value,'raw')?value.raw:(args.includes('--include')?'HTTP/2 200\n\n':'')+json(value),stderr:''};res.end(json(result));}catch(e){res.statusCode=500;res.end(json({status:1,stdout:'',stderr:e.message}));}}).listen(0,'127.0.0.1',function(){fs.writeFileSync(workerData.port,String(this.address().port),{mode:0o600});});
