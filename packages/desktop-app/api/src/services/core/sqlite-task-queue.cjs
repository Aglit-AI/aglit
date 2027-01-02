'use strict';
// Runs only on the existing SQLite writer. No network or filesystem reads inside transactions.
module.exports = db => {
  db.exec(`
    CREATE TABLE IF NOT EXISTS tq_batches(
      scope TEXT, batch TEXT, config TEXT NOT NULL, mode TEXT NOT NULL DEFAULT 'importing',
      offset INTEGER DEFAULT 0, duplicate INTEGER DEFAULT 0, rejected INTEGER DEFAULT 0,
      queued INTEGER DEFAULT 0, dispatched INTEGER DEFAULT 0, running INTEGER DEFAULT 0,
      blocked INTEGER DEFAULT 0, terminal INTEGER DEFAULT 0, origin TEXT, reason TEXT, turn INTEGER DEFAULT 0,
      PRIMARY KEY(scope,batch));
    CREATE INDEX IF NOT EXISTS tq_mode ON tq_batches(mode);
    CREATE INDEX IF NOT EXISTS tq_due ON tq_batches(scope,mode,turn);
    CREATE TABLE IF NOT EXISTS tq_items(
      n INTEGER PRIMARY KEY,scope TEXT,batch TEXT,line INTEGER,work TEXT,dedup TEXT,file TEXT,
      body TEXT, fixed TEXT, owner TEXT, task TEXT, state TEXT, reason TEXT, checked INTEGER DEFAULT 0,
      UNIQUE(scope,work), UNIQUE(scope,dedup));
    CREATE INDEX IF NOT EXISTS tq_page ON tq_items(scope,batch,n);
    CREATE INDEX IF NOT EXISTS tq_state ON tq_items(scope,batch,state,n);
    CREATE INDEX IF NOT EXISTS tq_pull ON tq_items(scope,batch,state,fixed,n);
    CREATE INDEX IF NOT EXISTS tq_poll ON tq_items(scope,batch,checked,n) WHERE task IS NOT NULL AND state!='terminal';
    CREATE UNIQUE INDEX IF NOT EXISTS tq_writer ON tq_items(scope,file) WHERE owner IS NOT NULL AND state!='terminal';
    CREATE INDEX IF NOT EXISTS tq_active ON tq_items(scope,owner,state) WHERE owner IS NOT NULL AND state IN ('dispatched','running');
    CREATE TABLE IF NOT EXISTS tq_scan(scope TEXT,batch TEXT,fixed TEXT,after INTEGER,PRIMARY KEY(scope,batch,fixed));
    CREATE TABLE IF NOT EXISTS tq_isolation(scope TEXT,batch TEXT,binding TEXT NOT NULL,owner TEXT,closed INTEGER DEFAULT 0,PRIMARY KEY(scope,batch));
    CREATE TABLE IF NOT EXISTS tq_turn(scope TEXT, owner TEXT, last INTEGER, PRIMARY KEY(scope,owner));
    CREATE TABLE IF NOT EXISTS tq_chunks(scope TEXT,batch TEXT,offset INTEGER,digest TEXT,PRIMARY KEY(scope,batch,offset));
    CREATE TRIGGER IF NOT EXISTS tq_counts AFTER UPDATE OF state ON tq_items WHEN OLD.state!=NEW.state BEGIN
      UPDATE tq_batches SET
        queued=queued+(NEW.state='queued')-(OLD.state='queued'),
        dispatched=dispatched+(NEW.state='dispatched')-(OLD.state='dispatched'),
        running=running+(NEW.state='running')-(OLD.state='running'),
        blocked=blocked+(NEW.state='blocked')-(OLD.state='blocked'),
        terminal=terminal+(NEW.state='terminal')-(OLD.state='terminal')
      WHERE scope=NEW.scope AND batch=NEW.batch;
    END;`);
  let placementTurn = 0;
  return ({scope,op,batch,before,rows,config,digest,origin,cursor=0,state,reason,n,task,owner,owners,limit,used})=>{
    const now=Date.now();
    const get=(sql,...a)=>db.prepare(sql).get(scope,...a);
    const all=(sql,...a)=>db.prepare(sql).all(scope,...a);
    const run=(sql,...a)=>db.prepare(sql).run(scope,...a);
    const current=()=>get('SELECT * FROM tq_batches WHERE scope=? AND batch=?',batch);
    const summary=()=>{const b=current(); if (!b) return {batch,mode:'absent',offset:0};
      b.canRunOne=b.mode==='paused'&&b.origin===null&&b.queued>0&&!b.dispatched&&!b.running&&!b.blocked&&!b.terminal;
      delete b.origin;delete b.config;delete b.scope;delete b.turn;return b;};
    function apply(){
      if(op==='hasQueued')return !!get("SELECT 1 FROM tq_batches WHERE scope=? AND mode='active' AND queued>0 LIMIT 1");
      if(op==='has')return !!db.prepare("SELECT 1 FROM tq_batches WHERE mode IN ('active','once','draining') LIMIT 1").get();
      if(op==='next'){
        // A 30s age bonus vanishes in a backlog of hundreds of single-site
        // batches. Reserve every fourth turn for the oldest batch of any kind.
        // Keep explicit first dispatch and draining transitions responsive.
        const preferPlacement = ++placementTurn % 4 !== 0;
        const b=get(`SELECT * FROM tq_batches
          WHERE scope=? AND mode IN ('active','once','draining')
          ORDER BY CASE WHEN ? AND (queued>0 OR mode!='active') THEN 0 ELSE 1 END,
            turn, batch LIMIT 1`,Number(preferPlacement));
        if(!b)return null;
        db.prepare('UPDATE tq_batches SET turn=? WHERE scope=? AND batch=?').run(now,scope,b.batch);
        return b;
      }
      if(op==='config')return current()?.config;
      if(op==='page')return {...summary(),items:all('SELECT n,line,state,owner,task,reason FROM tq_items WHERE scope=? AND batch=? AND n>?'+(state?' AND state=?':'')+' ORDER BY n LIMIT 50',batch,cursor,...(state?[state]:[]))};
      if(op==='append'){
        run('INSERT OR IGNORE INTO tq_batches(scope,batch,config) VALUES(?,?,?)',batch,config);
        const b=current();
        if(b.config!==config)throw Error('Manifest configuration changed');
        const old=get('SELECT digest FROM tq_chunks WHERE scope=? AND batch=? AND offset=?',batch,before);
        if(old?.digest===digest)return summary();
        if(old || before!==b.offset || b.mode!=='importing')throw Error('Manifest changed or out of order');
        let duplicate=0,rejected=0;
        const add=db.prepare('INSERT INTO tq_items(scope,batch,line,work,dedup,file,body,fixed,state,reason) VALUES(?,?,?,?,?,?,?,?,?,?)');
        for(const [i,r] of rows.entries()){
          let error=r.error;
          if(!error){
            const prior=get('SELECT work,dedup,body FROM tq_items WHERE scope=? AND work=?',r.work) ||
              get('SELECT work,dedup,body FROM tq_items WHERE scope=? AND dedup=?',r.dedup);
            if(prior){
              if(prior.work===r.work && prior.dedup===r.dedup && prior.body===r.body){duplicate++;continue;}
              error='Conflicting site, scope or idempotency key';
            }
          }
          if(error)rejected++;
          add.run(scope,batch,before+i+1,error?null:r.work,error?null:r.dedup,error?null:r.file,
            error?null:r.body,error?null:r.fixed,error?'blocked':'queued',error||null);
        }
        run('INSERT INTO tq_chunks VALUES(?,?,?,?)',batch,before,digest);
        db.prepare('UPDATE tq_batches SET offset=offset+?,duplicate=duplicate+?,rejected=rejected+?,queued=queued+?,blocked=blocked+? WHERE scope=? AND batch=?')
          .run(rows.length,duplicate,rejected,rows.length-duplicate-rejected,rejected,scope,batch);
        return summary();
      }
      const b=current();if(!b)throw Error('Unknown queue');
      // Lock the already-issued row before crossing the network. A timeout
      // leaves an inert batch, recoverable only with the original identifiers.
      if(op==='inspectIsolation'||op==='lockIsolation'||op==='unlockIsolation'){
        if(!origin||b.origin!==origin||!task||!digest)throw Error('Require original source and run');
        const lock=get('SELECT binding,owner,closed FROM tq_isolation WHERE scope=? AND batch=?',batch);
        if(state==='unisolate'&&!lock)throw Error('No local isolation to clear');
        if(lock && lock.binding!==digest)throw Error('Different run already selected');
        if(lock?.closed){
          if(state!=='unisolate')throw Error('Run isolation already closed');
          return op==='inspectIsolation'?{owner:lock.owner,task,closed:true}:summary();
        }
        if(b.blocked!==1||b.rejected||b.dispatched||b.running||b.terminal)
          throw Error('Require a single blocked Run one assignment');
        const item=get("SELECT n,owner,task FROM tq_items WHERE scope=? AND batch=? AND state='blocked' AND task=?",batch,task);
        if(!item?.owner||lock&&lock.owner!==item.owner)throw Error('Missing original queue assignment');
        if(op==='unlockIsolation'){
          if(!lock||!['isolated','paused'].includes(b.mode))throw Error('No matching isolated run');
          if(b.mode==='isolated'){
            run('UPDATE tq_isolation SET closed=1 WHERE scope=? AND batch=?',batch);
            // Reconcile only this receipt on the next normal observation.
            db.prepare("UPDATE tq_items SET state='dispatched',checked=0,reason='Verify original execution' WHERE n=?").run(item.n);
            run("UPDATE tq_batches SET mode='draining',reason='Reconciling original assignment' WHERE scope=? AND batch=?",batch);
          }
          return summary();
        }
        if(lock ? b.mode!=='isolated' : b.mode!=='paused'||b.reason!=='One dispatch processed. Review the task before starting more.')
          throw Error('Require a paused Run one batch awaiting review');
        if(op==='inspectIsolation')return item;
        if(!lock){
          db.prepare('INSERT INTO tq_isolation(scope,batch,binding,owner) VALUES(?,?,?,?)').run(scope,batch,digest,item.owner);
          run("UPDATE tq_batches SET mode='isolated',reason='Original run only. Confirm team isolation before resuming.' WHERE scope=? AND batch=?",batch);
        }
        return summary();
      }
      if(op==='seal' && b.mode==='importing' && before===b.offset)run("UPDATE tq_batches SET mode='paused' WHERE scope=? AND batch=?",batch);
      // A first dispatch is a durable batch transition. Replaying the command,
      // including after a lost acknowledgement, must never grant a second row.
      if(op==='once'){
        if(!summary().canRunOne||!origin)
          throw Error('Run one requires a fresh paused batch without blocked rows. Check its current state.');
        db.prepare("UPDATE tq_batches SET mode='once',origin=?,reason=NULL WHERE scope=? AND batch=?").run(origin,scope,batch);
      }
      if(op==='start' && b.mode==='isolated')throw Error('Isolated original run. Continuous refill is disabled.');
      if(op==='start' && b.mode==='paused')db.prepare("UPDATE tq_batches SET mode='active',origin=?,reason=NULL WHERE scope=? AND batch=?").run(origin,scope,batch);
      if(op==='pause' && (b.mode==='active'||b.mode==='once'))run("UPDATE tq_batches SET mode='paused' WHERE scope=? AND batch=?",batch);
      if(op==='reason' && ['active','once','draining'].includes(b.mode))db.prepare('UPDATE tq_batches SET reason=? WHERE scope=? AND batch=?').run(reason,scope,batch);
      if(op==='poll'){
        if(b.mode==='draining'&&!b.dispatched&&!b.running){
          run("UPDATE tq_batches SET mode='paused',reason='One dispatch processed. Review the task before starting more.' WHERE scope=? AND batch=?",batch);
          return [];
        }
        if(!b.queued&&!b.dispatched&&!b.running&&b.blocked===b.rejected){
          run("UPDATE tq_batches SET mode='finished' WHERE scope=? AND batch=?",batch);
          return [];
        }
        const result=all("SELECT n,owner,task FROM tq_items WHERE scope=? AND batch=? AND task IS NOT NULL AND state!='terminal' AND checked<? ORDER BY checked,n LIMIT 8",batch,now-30000);
        for(const r of result)db.prepare('UPDATE tq_items SET checked=? WHERE n=?').run(now,r.n);
        db.prepare("UPDATE tq_items SET state='blocked',reason='Unknown submission. Inspect original task before linking.' WHERE scope=? AND batch=? AND state='dispatched' AND task IS NULL AND checked<?").run(scope,batch,now-180000);
        return result;
      }
      if(op==='claim'){
        if((b.mode!=='active'&&b.mode!=='once')||!b.queued||b.origin!==origin)return null;
        const pending=owner=>get("SELECT count(*) count FROM tq_items WHERE scope=? AND batch=? AND state='dispatched'"+(owner?' AND owner=?':''),batch,...(owner?[owner]:[])).count;
        if(limit===0 || (limit!==undefined && used+pending()>=limit))return null;
        const ranked=owners.map(o=>({...o,last:get('SELECT last FROM tq_turn WHERE scope=? AND owner=?',o.id)?.last||0}))
          .sort((a,b)=>a.last-b.last||a.score-b.score);
        for(const o of ranked){
          if(o.free<=pending(o.id))continue;
          // Capacity reports can lag a cross-batch handoff. Allow a single
          // low-load placement on a swap warning until a fresh sample arrives.
          if(o.swapWarning && now-o.last<90000)continue;
          const pick=fixed=>{
            // Continue after a blocked page so a long series for one file
            // cannot starve unrelated work. Fetch task text only on a hit.
            const after=get('SELECT after FROM tq_scan WHERE scope=? AND batch=? AND fixed=?',batch,fixed)?.after||0;
            const page=all(`SELECT i.n, EXISTS(SELECT 1 FROM tq_items w WHERE w.scope=i.scope
              AND w.file=i.file AND w.owner IS NOT NULL AND w.state!='terminal') held
              FROM tq_items i WHERE i.scope=? AND i.batch=? AND i.state='queued' AND i.fixed=? AND i.n>?
              ORDER BY i.n LIMIT 128`,batch,fixed,after);
            const hit=page.find(row=>!row.held);
            run('INSERT OR REPLACE INTO tq_scan VALUES(?,?,?,?)',batch,fixed,hit?hit.n:page.length===128?page[127].n:0);
            return hit && get('SELECT n,body FROM tq_items WHERE scope=? AND n=?',hit.n);
          };
          const item=pick(o.id)||pick('');
          if(!item)continue;
          db.prepare("UPDATE tq_items SET owner=?,state='dispatched',checked=?,reason='Awaiting task receipt' WHERE n=?").run(o.id,now,item.n);
          run('INSERT OR REPLACE INTO tq_turn VALUES(?,?,?)',o.id,now);
          // Spend the one claim in the same savepoint as the writer reservation,
          // before network I/O. Draining batches can observe but cannot claim.
          run("UPDATE tq_batches SET mode=CASE WHEN mode='once' THEN 'draining' ELSE mode END,reason=NULL WHERE scope=? AND batch=?",batch);
          return {...item,owner:o.id};
        }
        return null;
      }
      if(op==='unsent'){
        // Return only the original preflight claim. Keep manual pauses and
        // any ambiguous sibling receipt intact, including in one-shot mode.
        if(!origin||origin!==b.origin||!owner)return summary();
        const released=db.prepare(`UPDATE tq_items SET owner=NULL,state='queued',checked=0,reason=NULL
          WHERE scope=? AND batch=? AND n=? AND owner=? AND task IS NULL
          AND state='dispatched' AND reason='Awaiting task receipt'`).run(scope,batch,n,owner);
        if(released.changes && (b.mode==='active'||b.mode==='draining'))
          run("UPDATE tq_batches SET mode='paused',reason='No task sent. Verify source and access before resuming.' WHERE scope=? AND batch=?",batch);
        return summary();
      }
      if(op==='receipt' && !task && (b.mode==='active'||b.mode==='draining'))db.prepare("UPDATE tq_batches SET mode='paused',reason=? WHERE scope=? AND batch=?").run(reason,scope,batch);
      if(op==='receipt')db.prepare("UPDATE tq_items SET task=?,state=?,reason=?,checked=0 WHERE scope=? AND batch=? AND n=? AND task IS NULL AND owner IS NOT NULL").run(task,state,reason,scope,batch,n);
      if(op==='observe')db.prepare("UPDATE tq_items SET state=?,reason=? WHERE scope=? AND batch=? AND n=? AND task=? AND state!='terminal'").run(state,reason,scope,batch,n,task);
      return summary();
    }
    db.exec('SAVEPOINT queue_write');
    try{const out=apply();db.exec('RELEASE queue_write');return out;}
    catch(e){db.exec('ROLLBACK TO queue_write');db.exec('RELEASE queue_write');throw e;}
  };
};
