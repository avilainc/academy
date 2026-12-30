import { randomUUID } from 'node:crypto';
import { createLiveKitTokenThroughN8n, createLiveRoomThroughN8n } from './n8n.ts';

export function trainingCatalog(db, serveMedia) {
  db.exec(`CREATE TABLE IF NOT EXISTS cohorts (
    id TEXT PRIMARY KEY, tenant TEXT NOT NULL, course_id TEXT NOT NULL REFERENCES courses(id),
    name TEXT NOT NULL, starts_at INTEGER NOT NULL, ends_at INTEGER, status TEXT NOT NULL DEFAULT 'scheduled'
  );
  CREATE TABLE IF NOT EXISTS cohort_members (
    cohort_id TEXT NOT NULL REFERENCES cohorts(id), subject TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY(cohort_id,subject)
  );
  CREATE TABLE IF NOT EXISTS live_sessions (
    id TEXT PRIMARY KEY, tenant TEXT NOT NULL, cohort_id TEXT NOT NULL REFERENCES cohorts(id),
    starts_at INTEGER NOT NULL, ends_at INTEGER, status TEXT NOT NULL DEFAULT 'scheduled', recording_id TEXT
  );
  `); try { db.exec('ALTER TABLE live_sessions ADD COLUMN recording_id TEXT'); } catch {}
  db.exec(`
  CREATE TABLE IF NOT EXISTS attendance (
    session_id TEXT NOT NULL REFERENCES live_sessions(id), subject TEXT NOT NULL, present INTEGER NOT NULL DEFAULT 0,
    joined_at INTEGER, left_at INTEGER, PRIMARY KEY(session_id,subject)
  );
  CREATE TABLE IF NOT EXISTS feedback (
    id TEXT PRIMARY KEY, tenant TEXT NOT NULL, session_id TEXT NOT NULL REFERENCES live_sessions(id),
    subject TEXT NOT NULL, rating INTEGER NOT NULL, comment TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL,
    UNIQUE(session_id,subject)
  );
  CREATE TABLE IF NOT EXISTS activities (
    id TEXT PRIMARY KEY, tenant TEXT NOT NULL, cohort_id TEXT NOT NULL REFERENCES cohorts(id),
    title TEXT NOT NULL, instructions TEXT NOT NULL DEFAULT '', due_at INTEGER,
    UNIQUE(tenant,id)
  );
  CREATE TABLE IF NOT EXISTS activity_submissions (
    activity_id TEXT NOT NULL REFERENCES activities(id), subject TEXT NOT NULL,
    answer TEXT NOT NULL, submitted_at INTEGER NOT NULL, PRIMARY KEY(activity_id,subject)
  );`);
  const send = (res, status, data = {}) => res.writeHead(status, {'Content-Type':'application/json'}).end(JSON.stringify(data));
  async function read(req, limit) {
    const parts=[]; let size=0;
    for await (const part of req) { size+=part.length; if(size>limit) throw Error('size'); parts.push(part); }
    return JSON.parse(Buffer.concat(parts).toString());
  }
  const course = (tenant,id) => db.prepare('SELECT id FROM courses WHERE tenant=? AND id=?').get(tenant,id);
  const cohort = (tenant,id) => db.prepare('SELECT * FROM cohorts WHERE tenant=? AND id=?').get(tenant,id);
  function member(tenant, id, subject) { return db.prepare(`SELECT c.id FROM cohorts c JOIN cohort_members m ON m.cohort_id=c.id
    WHERE c.tenant=? AND c.id=? AND m.subject=? AND m.active=1`).get(tenant,id,subject); }
  return async function handle(req,res,tenant,subject,role) {
    const url=new URL(req.url,'http://localhost'); const path=url.pathname;
    const staff=role==='producer'||role==='admin';
    try {
      if(path==='/api/cohorts') {
        if(!staff) {send(res,403);return;}
        if(req.method==='GET') {send(res,200,db.prepare('SELECT * FROM cohorts WHERE tenant=? ORDER BY starts_at,id').all(tenant));return;}
        if(req.method!=='POST') {send(res,405);return;}
        const data=await read(req,8192);
        if(!course(tenant,data.courseId)||typeof data.name!=='string'||!data.name.trim()||data.name.length>160||!Number.isSafeInteger(data.startsAt)) {send(res,400);return;}
        const id=randomUUID(); db.prepare('INSERT INTO cohorts VALUES(?,?,?,?,?, ?,?)').run(id,tenant,data.courseId,data.name.trim(),data.startsAt,data.endsAt??null,'scheduled');
        send(res,201,{id});return;
      }
      const cohortMatch=path.match(/^\/api\/cohorts\/([a-f0-9-]{36})(?:\/(members|sessions))?$/);
      if(cohortMatch) {
        if(!staff) {send(res,403);return;}
        const [,id,action]=cohortMatch; if(!cohort(tenant,id)){send(res,404);return;}
        if(action==='members'&&req.method==='GET') {send(res,200,db.prepare(`SELECT m.subject,m.active FROM cohort_members m JOIN cohorts c ON c.id=m.cohort_id WHERE m.cohort_id=? AND c.tenant=? ORDER BY m.subject`).all(id,tenant));return;}
        if(action==='members'&&req.method==='POST') {const data=await read(req,4096);if(typeof data.subject!=='string'||!data.subject.trim()||data.subject.length>255){send(res,400);return;}db.prepare('INSERT INTO cohort_members VALUES(?,?,1) ON CONFLICT(cohort_id,subject) DO UPDATE SET active=1').run(id,data.subject.trim());send(res,200,{saved:true});return;}
        if(action==='sessions'&&req.method==='GET') {send(res,200,db.prepare('SELECT id,cohort_id,starts_at,ends_at,status,recording_id FROM live_sessions WHERE tenant=? AND cohort_id=? ORDER BY starts_at,id').all(tenant,id));return;}
        if(action==='sessions'&&req.method==='POST') {const data=await read(req,4096);if(!Number.isSafeInteger(data.startsAt)){send(res,400);return;}const sid=randomUUID();db.prepare('INSERT INTO live_sessions VALUES(?,?,?,?,?,?,?)').run(sid,tenant,id,data.startsAt,data.endsAt??null,'scheduled',null);send(res,201,{id:sid});return;}
        send(res,405);return;
      }
      if(path==='/api/student/sessions'&&req.method==='GET') {
        if(!subject){send(res,401);return;}
        send(res,200,db.prepare(`SELECT s.*,c.name AS cohort_name FROM live_sessions s JOIN cohorts c ON c.id=s.cohort_id
          JOIN cohort_members m ON m.cohort_id=c.id AND m.subject=? AND m.active=1 WHERE s.tenant=? ORDER BY s.starts_at`).all(subject,tenant));return;
      }
      const studentReplay=path.match(/^\/api\/student\/sessions\/([a-f0-9-]{36})\/replay$/);
      if(studentReplay&&req.method==='GET') { if(!subject){send(res,401);return;} const row=db.prepare(`SELECT s.* FROM live_sessions s JOIN cohort_members m ON m.cohort_id=s.cohort_id AND m.subject=? AND m.active=1 WHERE s.id=? AND s.tenant=?`).get(subject,studentReplay[1],tenant); if(!row||!row.recording_id){send(res,404);return;} const recording=db.prepare("SELECT * FROM recordings WHERE tenant=? AND id=? AND state='ready'").get(tenant,row.recording_id); if(!recording){send(res,404);return;} await serveMedia(req,res,recording); return; }
      const producerReplay=path.match(/^\/api\/sessions\/([a-f0-9-]{36})\/replay$/);
      if(producerReplay&&req.method==='PATCH') { if(role!=='producer'){send(res,403);return;} const row=db.prepare('SELECT id FROM live_sessions WHERE id=? AND tenant=?').get(producerReplay[1],tenant); if(!row){send(res,404);return;} const data=await read(req,4096); if(data.status!==undefined&&!['scheduled','live','finished','cancelled'].includes(data.status)){send(res,400);return;} if(data.recordingId!==undefined&&!db.prepare("SELECT id FROM recordings WHERE tenant=? AND id=? AND state='ready'").get(tenant,data.recordingId)){send(res,404);return;} db.prepare('UPDATE live_sessions SET status=COALESCE(?,status),recording_id=COALESCE(?,recording_id) WHERE id=? AND tenant=?').run(data.status??null,data.recordingId??null,producerReplay[1],tenant); send(res,200,{saved:true}); return; }
      const room=path.match(/^\/api\/sessions\/([a-f0-9-]{36})\/room$/);
      if(room&&req.method==='POST') { if(role!=='producer'&&role!=='admin'){send(res,403);return;} const row=db.prepare('SELECT s.*,c.name AS cohort_name FROM live_sessions s JOIN cohorts c ON c.id=s.cohort_id WHERE s.id=? AND s.tenant=?').get(room[1],tenant); if(!row){send(res,404);return;} const result=await createLiveRoomThroughN8n({title:row.cohort_name,startsAt:row.starts_at,endsAt:row.ends_at,reference:row.id}); send(res,200,{sessionId:row.id,livekitUrl:process.env.LIVEKIT_URL??'',room:result}); return; }
      const roomToken=path.match(/^\/api\/sessions\/([a-f0-9-]{36})\/room-token$/);
      if(roomToken&&req.method==='POST') { if(!subject){send(res,401);return;} const row=db.prepare('SELECT s.*,c.name AS cohort_name FROM live_sessions s JOIN cohorts c ON c.id=s.cohort_id WHERE s.id=? AND s.tenant=?').get(roomToken[1],tenant); if(!row){send(res,404);return;} if(role!=='producer'&&role!=='admin'&&!member(tenant,row.cohort_id,subject)){send(res,403);return;} const result=await createLiveKitTokenThroughN8n({title:row.cohort_name,startsAt:row.starts_at,endsAt:row.ends_at,sessionId:row.id,tenant,subject,role,reference:row.id}); send(res,200,{sessionId:row.id,livekitUrl:process.env.LIVEKIT_URL??'',room:result}); return; }
      const activity=path.match(/^\/api\/(?:cohorts|student\/cohorts)\/([a-f0-9-]{36})\/activities$/);
      if(activity){
        const cohortId=activity[1];
        if(path.startsWith('/api/cohorts/')&&staff&&req.method==='POST'){const d=await read(req,16384);if(!cohort(tenant,cohortId)||typeof d.title!=='string'||!d.title.trim()||d.title.length>160||typeof d.instructions!=='string'){send(res,400);return;}const id=randomUUID();db.prepare('INSERT INTO activities VALUES(?,?,?,?,?,?)').run(id,tenant,cohortId,d.title.trim(),d.instructions,d.dueAt??null);send(res,201,{id});return;}
        if(path.startsWith('/api/student/')&&subject&&req.method==='GET'){if(!member(tenant,cohortId,subject)){send(res,404);return;}send(res,200,db.prepare(`SELECT a.id,a.title,a.instructions,a.due_at,COALESCE(s.answer,'') AS answer,s.submitted_at
          FROM activities a LEFT JOIN activity_submissions s ON s.activity_id=a.id AND s.subject=?
          WHERE a.tenant=? AND a.cohort_id=? ORDER BY a.due_at,a.id`).all(subject,tenant,cohortId));return;}
        send(res,405);return;
      }
      const submission=path.match(/^\/api\/student\/activities\/([a-f0-9-]{36})\/submission$/);
      if(submission&&req.method==='POST'){if(!subject){send(res,401);return;}const d=await read(req,16384);if(typeof d.answer!=='string'||d.answer.length>50000){send(res,400);return;}const exists=db.prepare(`SELECT a.id FROM activities a JOIN cohort_members m ON m.cohort_id=a.cohort_id WHERE a.tenant=? AND a.id=? AND m.subject=? AND m.active=1`).get(tenant,submission[1],subject);if(!exists){send(res,404);return;}db.prepare(`INSERT INTO activity_submissions VALUES(?,?,?,?) ON CONFLICT(activity_id,subject) DO UPDATE SET answer=excluded.answer,submitted_at=excluded.submitted_at`).run(submission[1],subject,d.answer,Date.now());send(res,200,{saved:true});return;}
      const session=path.match(/^\/api\/sessions\/([a-f0-9-]{36})(?:\/(attendance|feedback))?$/);
      if(session) {
        const [,id,action]=session; const row=db.prepare('SELECT * FROM live_sessions WHERE id=? AND tenant=?').get(id,tenant);if(!row){send(res,404);return;}
        if(!action&&req.method==='PATCH'&&role==='producer'){const data=await read(req,4096);if(data.status!==undefined&&!['scheduled','live','finished','cancelled'].includes(data.status)){send(res,400);return;}if(data.recordingId!==undefined){const recording=db.prepare("SELECT * FROM recordings WHERE tenant=? AND id=? AND state='ready'").get(tenant,data.recordingId);if(!recording){send(res,404);return;}}db.prepare('UPDATE live_sessions SET status=COALESCE(?,status),recording_id=COALESCE(?,recording_id) WHERE id=? AND tenant=?').run(data.status??null,data.recordingId??null,id,tenant);send(res,200,{saved:true});return;}
        if(!action&&req.method==='GET'&&subject&&member(tenant,row.cohort_id,subject)){if(!row.recording_id){send(res,404);return;}const recording=db.prepare("SELECT * FROM recordings WHERE tenant=? AND id=? AND state='ready'").get(tenant,row.recording_id);if(!recording){send(res,404);return;}await serveMedia(req,res,recording);return;}
        if(action==='attendance'&&req.method==='POST') {if(role!=='producer'&&!member(tenant,row.cohort_id,subject)){send(res,403);return;}const data=role==='producer'?await read(req,4096):{present:true};const target=data.subject??subject;if(typeof target!=='string'){send(res,400);return;}db.prepare(`INSERT INTO attendance(session_id,subject,present,joined_at,left_at) VALUES(?,?,?,?,?) ON CONFLICT(session_id,subject) DO UPDATE SET present=excluded.present,joined_at=COALESCE(attendance.joined_at,excluded.joined_at),left_at=excluded.left_at`).run(id,target,Number(data.present!==false),Date.now(),data.leftAt??null);send(res,200,{saved:true});return;}
        if(action==='feedback'&&req.method==='POST') {if(!member(tenant,row.cohort_id,subject)){send(res,403);return;}const data=await read(req,8192);if(!Number.isInteger(data.rating)||data.rating<1||data.rating>5||typeof data.comment!=='string'||data.comment.length>5000){send(res,400);return;}db.prepare(`INSERT INTO feedback VALUES(?,?,?,?,?,?) ON CONFLICT(session_id,subject) DO UPDATE SET rating=excluded.rating,comment=excluded.comment,created_at=excluded.created_at`).run(randomUUID(),tenant,id,subject,data.rating,data.comment,Date.now());send(res,200,{saved:true});return;}
        send(res,405);return;
      }
      send(res,404);
    } catch { if(!res.headersSent)send(res,400,{error:'Dados inválidos'}); }
  };
}
