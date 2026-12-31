import { randomUUID } from 'node:crypto';

export function tracksCatalog(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS tracks (
    id TEXT PRIMARY KEY, tenant TEXT NOT NULL, title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
    published INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS track_courses (
    track_id TEXT NOT NULL REFERENCES tracks(id), course_id TEXT NOT NULL REFERENCES courses(id),
    position INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(track_id,course_id)
  );`);
  const send=(res,status,data={})=>res.writeHead(status,{'Content-Type':'application/json'}).end(JSON.stringify(data));
  async function json(req){const chunks=[];for await(const chunk of req)chunks.push(chunk);return JSON.parse(Buffer.concat(chunks).toString()||'{}');}
  return async function handle(req,res,tenant,role){
    if(!['producer','admin'].includes(role)){send(res,403);return true;}
    const url=new URL(req.url,'http://localhost');
    if(url.pathname==='/api/tracks'){
      if(req.method==='GET'){
        const rows=db.prepare('SELECT * FROM tracks WHERE tenant=? ORDER BY created,id').all(tenant);
        for(const row of rows)row.courses=db.prepare(`SELECT c.id,c.title,tc.position FROM track_courses tc JOIN courses c ON c.id=tc.course_id WHERE tc.track_id=? ORDER BY tc.position,c.id`).all(row.id);
        send(res,200,rows);return true;
      }
      if(req.method!=='POST'){send(res,405);return true;}
      const data=await json(req);if(typeof data.title!=='string'||!data.title.trim()||data.title.length>160){send(res,400,{error:'Trilha inválida.'});return true;}
      const id=randomUUID();db.prepare('INSERT INTO tracks VALUES(?,?,?,?,?,?)').run(id,tenant,data.title.trim(),String(data.description??'').slice(0,10000),Number(Boolean(data.published)),Date.now());send(res,201,{id});return true;
    }
    const match=url.pathname.match(/^\/api\/tracks\/([a-f0-9-]{36})(?:\/courses)?$/);if(!match)return false;
    const id=match[1];if(!db.prepare('SELECT id FROM tracks WHERE id=? AND tenant=?').get(id,tenant)){send(res,404);return true;}
    if(req.method==='GET'){send(res,200,db.prepare(`SELECT c.id,c.title,c.description,tc.position FROM track_courses tc JOIN courses c ON c.id=tc.course_id WHERE tc.track_id=? ORDER BY tc.position,c.id`).all(id));return true;}
    if(req.method==='POST'){
      const data=await json(req);if(!Array.isArray(data.courseIds)||data.courseIds.length>100||new Set(data.courseIds).size!==data.courseIds.length){send(res,400,{error:'Cursos inválidos.'});return true;}
      const valid=db.prepare(`SELECT id FROM courses WHERE tenant=? AND id IN (${data.courseIds.map(()=>'?').join(',')})`).all(tenant,...data.courseIds).map(row=>row.id);if(valid.length!==data.courseIds.length){send(res,404);return true;}
      db.exec('BEGIN IMMEDIATE');try{db.prepare('DELETE FROM track_courses WHERE track_id=?').run(id);const insert=db.prepare('INSERT INTO track_courses(track_id,course_id,position) VALUES(?,?,?)');data.courseIds.forEach((courseId,position)=>insert.run(id,courseId,position));db.exec('COMMIT');}catch(error){db.exec('ROLLBACK');throw error;}
      send(res,200,{saved:true});return true;
    }
    send(res,405);return true;
  };
}
