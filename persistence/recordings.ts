import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { sha256 } from './objects.ts';

export class UploadConflict extends Error {}
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const normalize = row => row ? { ...row, bytes: Number(row.bytes), created: Number(row.created) } : null;
const exec = promisify(execFile);

export class PostgresRecordings {
  private database;
  private objects;
  constructor(database, objects) { this.database = database; this.objects = objects; }

  async create(tenant, data) {
    if (!data || !['title','course','unit'].every(key => typeof data[key] === 'string' && data[key].trim() && data[key].length <= 160) ||
      typeof data.mime !== 'string' || data.mime.length > 255 || !/^(video|audio)\/(webm|mp4|ogg)(;.*)?$/.test(data.mime) ||
      (data.uploadId !== undefined && !uuid.test(data.uploadId))) throw new Error('Metadados inválidos.');
    const id = data.uploadId ?? randomUUID();
    return this.database.transaction(tenant, async connection => {
      const inserted = await connection.query(`INSERT INTO recordings(id,tenant,title,course,unit,mime,created)
        VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(id) DO NOTHING RETURNING id`,
        [id,tenant,data.title.trim(),data.course.trim(),data.unit.trim(),data.mime,Date.now()]);
      const row = (await connection.query('SELECT * FROM recordings WHERE tenant=$1 AND id=$2', [tenant, id])).rows[0];
      if (!row || !['title','course','unit'].every(key => row[key] === data[key].trim()) || row.mime !== data.mime) {
        throw new UploadConflict('Identificador de upload em conflito.');
      }
      return { id, created: Boolean(inserted.rowCount) };
    });
  }

  async list(tenant) {
    return this.database.transaction(tenant, async connection =>
      (await connection.query('SELECT id,title,course,unit,mime,state,bytes,created,next_chunk FROM recordings WHERE tenant=$1 ORDER BY created DESC,id', [tenant])).rows.map(normalize));
  }

  async jobs(tenant) {
    return this.database.transaction(tenant, async connection =>
      (await connection.query(`SELECT j.recording_id AS recording,j.status,j.attempts,j.error,j.created,j.updated,r.title,r.state,r.bytes
        FROM media_jobs j JOIN recordings r ON r.tenant=j.tenant AND r.id=j.recording_id
        WHERE j.tenant=$1 ORDER BY j.updated DESC,j.recording_id LIMIT 100`, [tenant])).rows.map(normalize));
  }

  async retry(tenant, recordingId) {
    return this.database.transaction(tenant, async connection => {
      const job = (await connection.query('SELECT recording_id FROM media_jobs WHERE tenant=$1 AND recording_id=$2 FOR UPDATE', [tenant, recordingId])).rows[0];
      if (!job) return null;
      const now = Date.now();
      await connection.query("UPDATE recordings SET state='processing' WHERE tenant=$1 AND id=$2", [tenant, recordingId]);
      await connection.query("UPDATE media_jobs SET status='queued',attempts=0,error='',updated=$1 WHERE tenant=$2 AND recording_id=$3", [now, tenant, recordingId]);
      return { recording: recordingId, state: 'processing', status: 'queued' };
    });
  }

  async find(tenant, id) {
    return this.database.transaction(tenant, async connection =>
      normalize((await connection.query('SELECT * FROM recordings WHERE tenant=$1 AND id=$2', [tenant, id])).rows[0]));
  }

  async putPart(tenant, id, number, data) {
    if (!Number.isSafeInteger(number) || number < 0 || number > 2147483646 ||
      !Buffer.isBuffer(data) || !data.length || data.length > 8 * 1024 * 1024) throw new Error('Parte inválida.');
    const digest = sha256(data);
    return this.database.transaction(tenant, async connection => {
      // Serialize object confirmation, next part and completion for this recording.
      const row = normalize((await connection.query('SELECT * FROM recordings WHERE tenant=$1 AND id=$2 FOR UPDATE', [tenant, id])).rows[0]);
      if (!row) return null;
      if (row.state !== 'uploading') throw new UploadConflict('Upload já encerrado.');
      if (number < row.next_chunk) {
        const previous = (await connection.query('SELECT bytes,digest FROM media_parts WHERE tenant=$1 AND recording_id=$2 AND number=$3', [tenant,id,number])).rows[0];
        if (!previous || previous.bytes !== data.length || previous.digest !== digest) throw new UploadConflict('Parte repetida divergente.');
        return { saved: true };
      }
      if (number !== row.next_chunk || row.bytes + data.length > 1024 * 1024 * 1024) throw new UploadConflict('Sequência ou limite de upload inválido.');
      const key = `${tenant}/recordings/${id}/${number}-${digest}`;
      // Confirm a durable immutable object before its metadata. A failed DB commit may leave an
      // unreferenced object; never delete it here because a retry may already have referenced it.
      await this.objects.put(key, data, digest);
      await connection.query('INSERT INTO media_parts(tenant,recording_id,number,bytes,digest,object_key) VALUES($1,$2,$3,$4,$5,$6)',
        [tenant,id,number,data.length,digest,key]);
      await connection.query('UPDATE recordings SET next_chunk=next_chunk+1,bytes=bytes+$1 WHERE tenant=$2 AND id=$3', [data.length,tenant,id]);
      return { saved: true };
    });
  }

  async complete(tenant, id, expected) {
    if (!expected || !Number.isSafeInteger(expected.bytes) || !Number.isSafeInteger(expected.chunks) ||
      expected.bytes <= 0 || expected.chunks <= 0) throw new Error('Confirme os contadores do upload.');
    return this.database.transaction(tenant, async connection => {
      const row = normalize((await connection.query('SELECT * FROM recordings WHERE tenant=$1 AND id=$2 FOR UPDATE', [tenant,id])).rows[0]);
      if (!row) return null;
      const totals = (await connection.query(`SELECT COUNT(*) AS count,COALESCE(SUM(bytes),0) AS bytes,
        MIN(number) AS first,MAX(number) AS last FROM media_parts WHERE tenant=$1 AND recording_id=$2`, [tenant,id])).rows[0];
      if (!['uploading','processing','ready'].includes(row.state) || row.bytes !== expected.bytes || row.next_chunk !== expected.chunks ||
        Number(totals.count) !== row.next_chunk || Number(totals.bytes) !== row.bytes || totals.first !== 0 || totals.last !== row.next_chunk-1) {
        throw new UploadConflict('Upload incompleto ou contadores divergentes.');
      }
      if (row.state === 'processing') return { ready: false, state: 'processing' };
      if (row.state === 'ready') return { ready: true, state: 'ready' };
      const duration = expected.durationSeconds;
      if (duration !== undefined && (!Number.isFinite(duration) || duration < 0 || duration > 604800)) throw new Error('Duração inválida.');
      if (process.env.MEDIA_ASYNC_PROCESSING === 'true') {
        await connection.query("UPDATE recordings SET state='processing',duration_seconds=$1 WHERE tenant=$2 AND id=$3", [duration ?? null,tenant,id]);
        await connection.query(`INSERT INTO media_jobs(recording_id,tenant,status,attempts,error,created,updated)
          VALUES($1,$2,'queued',0,'',$3,$3) ON CONFLICT(recording_id) DO UPDATE SET status='queued',error='',updated=$3`, [id,tenant,Date.now()]);
        return { ready: false, state: 'processing' };
      }
      await connection.query("UPDATE recordings SET state='ready',duration_seconds=$1 WHERE tenant=$2 AND id=$3", [duration ?? null,tenant,id]);
      return { ready: true, state: 'ready' };
    });
  }

  async processPending(tenant, transcode = false) {
    const job = await this.database.transaction(tenant, async connection => {
      const row=(await connection.query("SELECT j.recording_id,r.mime FROM media_jobs j JOIN recordings r ON r.tenant=j.tenant AND r.id=j.recording_id WHERE j.tenant=$1 AND j.status IN ('queued','failed') AND j.attempts<3 ORDER BY j.created LIMIT 1 FOR UPDATE",[tenant])).rows[0];
      if(!row)return null;
      await connection.query("UPDATE media_jobs SET status='processing',attempts=attempts+1,updated=$1 WHERE tenant=$2 AND recording_id=$3",[Date.now(),tenant,row.recording_id]);
      const parts=(await connection.query('SELECT number,bytes,digest,object_key FROM media_parts WHERE tenant=$1 AND recording_id=$2 ORDER BY number',[tenant,row.recording_id])).rows;
      return { ...row, parts };
    });
    if(!job)return null;
    try {
      const buffers=[];for(const part of job.parts){const data=await this.objects.get(part.object_key);if(data.length!==Number(part.bytes)||sha256(data)!==part.digest)throw Error('Integridade da mídia inválida.');buffers.push(data);}
      let output=Buffer.concat(buffers);let mime=job.mime;
      if(transcode){const folder=await mkdtemp(resolve(tmpdir(),'avila-pg-media-'));try{const ext=mime.includes('mp4')?'mp4':mime.includes('ogg')?'ogg':'webm';const input=resolve(folder,'input');const target=resolve(folder,'output.'+ext);await writeFile(input,output);const args=ext==='mp4'?['-y','-i',input,'-c:v','libx264','-c:a','aac','-movflags','+faststart',target]:ext==='ogg'?['-y','-i',input,'-c:a','libopus',target]:['-y','-i',input,'-c:v','libvpx-vp9','-c:a','libopus',target];await exec(process.env.FFMPEG_PATH||'ffmpeg',args);output=await readFile(target);}finally{await rm(folder,{recursive:true,force:true});}}
      await this.database.transaction(tenant,async connection=>{const current=(await connection.query('SELECT next_chunk FROM recordings WHERE tenant=$1 AND id=$2 FOR UPDATE',[tenant,job.recording_id])).rows[0];const chunks=[];for(let offset=0,number=0;offset<output.length;offset+=8*1024*1024,number++){const data=output.subarray(offset,Math.min(output.length,offset+8*1024*1024));const digest=sha256(data);const key=`${tenant}/recordings/${job.recording_id}/${number}-${digest}`;await this.objects.put(key,data,digest);chunks.push({number,bytes:data.length,digest,key});}await connection.query('DELETE FROM media_parts WHERE tenant=$1 AND recording_id=$2',[tenant,job.recording_id]);for(const part of chunks)await connection.query('INSERT INTO media_parts(tenant,recording_id,number,bytes,digest,object_key) VALUES($1,$2,$3,$4,$5,$6)',[tenant,job.recording_id,part.number,part.bytes,part.digest,part.key]);await connection.query("UPDATE recordings SET state='ready',bytes=$1,next_chunk=$2 WHERE tenant=$3 AND id=$4",[output.length,chunks.length,tenant,job.recording_id]);await connection.query("UPDATE media_jobs SET status='completed',error='',updated=$1 WHERE tenant=$2 AND recording_id=$3",[Date.now(),tenant,job.recording_id]);});
      return {recording:job.recording_id,state:'ready'};
    } catch(error) { await this.database.transaction(tenant,c=>c.query("UPDATE recordings SET state='failed' WHERE tenant=$1 AND id=$2",[tenant,job.recording_id]).then(()=>c.query("UPDATE media_jobs SET status='failed',error=$1,updated=$2 WHERE tenant=$3 AND recording_id=$4",[String(error.message??error).slice(0,1000),Date.now(),tenant,job.recording_id])));throw error; }
  }

  // Caller authorizes the producer/student before obtaining media. RLS also enforces tenant.
  async manifest(tenant, id) {
    return this.database.transaction(tenant, async connection => {
      const row = normalize((await connection.query("SELECT * FROM recordings WHERE tenant=$1 AND id=$2 AND state='ready'", [tenant,id])).rows[0]);
      if (!row) return null;
      const parts = (await connection.query('SELECT number,bytes,digest,object_key FROM media_parts WHERE tenant=$1 AND recording_id=$2 ORDER BY number', [tenant,id])).rows;
      if (parts.length !== row.next_chunk || parts.reduce((sum,part) => sum+part.bytes,0) !== row.bytes || parts.some((part,index) => part.number !== index)) {
        throw new Error('Manifesto de mídia inconsistente.');
      }
      return { ...row, parts };
    }, 'REPEATABLE READ');
  }

  async *readRange(tenant, id, start = 0, end = undefined) {
    const manifest = await this.manifest(tenant,id);
    if (!manifest) throw new Error('Mídia indisponível.');
    end ??= manifest.bytes-1;
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start || end >= manifest.bytes) throw new Error('Intervalo inválido.');
    let offset = 0;
    for (const part of manifest.parts) {
      if (offset > end) break;
      if (offset + part.bytes > start) {
        const data = await this.objects.get(part.object_key);
        if (data.length !== part.bytes || sha256(data) !== part.digest) throw new Error('Integridade da mídia inválida.');
        yield data.subarray(Math.max(0,start-offset),Math.min(data.length,end-offset+1));
      }
      offset += part.bytes;
    }
  }
}
