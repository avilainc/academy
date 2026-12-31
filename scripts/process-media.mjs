import { DatabaseSync } from 'node:sqlite';
import { resolve } from 'node:path';
import { mkdirSync, readFile, rm, writeFile } from 'node:fs/promises';
import { mkdtemp } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';

const directory = process.env.DATA_DIRECTORY ?? './data';
mkdirSync(directory, { recursive: true });
const db = new DatabaseSync(resolve(directory, 'academy.sqlite'));
function run(command, args) { return new Promise((resolve, reject) => { const child=spawn(command,args,{stdio:['ignore','ignore','pipe']}); let error=''; child.stderr.on('data',chunk=>{error+=chunk.toString()}); child.on('error',reject); child.on('close',code=>code===0?resolve():reject(new Error(error.slice(-1200)||`FFmpeg saiu com código ${code}`))); }); }
async function transcode(recording, chunks) {
  const folder=await mkdtemp(resolve(tmpdir(),'avila-media-'));
  try {
    const input=resolve(folder,'input'); const extension=recording.mime.includes('mp4')?'mp4':recording.mime.includes('ogg')?'ogg':'webm'; const output=resolve(folder,'output.'+extension);
    await writeFile(input,Buffer.concat(chunks.map(chunk=>Buffer.from(chunk.data))));
    const args=extension==='mp4'?['-y','-i',input,'-c:v','libx264','-c:a','aac','-movflags','+faststart',output]:extension==='ogg'?['-y','-i',input,'-c:a','libopus',output]:['-y','-i',input,'-c:v','libvpx-vp9','-c:a','libopus',output];
    await run(process.env.FFMPEG_PATH||'ffmpeg',args);
    return readFile(output);
  } finally { await rm(folder,{recursive:true,force:true}); }
}
const jobs = db.prepare("SELECT * FROM media_jobs WHERE status IN ('queued','failed') AND attempts < 3 ORDER BY created LIMIT 10").all();
for (const job of jobs) {
  const now = Date.now();
  db.prepare("UPDATE media_jobs SET status='processing',attempts=attempts+1,updated=? WHERE recording=?").run(now, job.recording);
  try {
    const recording = db.prepare('SELECT * FROM recordings WHERE id=? AND tenant=?').get(job.recording, job.tenant);
    const chunks = db.prepare('SELECT data FROM chunks WHERE recording=? ORDER BY number').all(job.recording);
    if (!recording || !chunks.length || chunks.reduce((sum, chunk) => sum + chunk.data.length, 0) !== recording.bytes) throw new Error('Partes de mídia incompletas.');
    if (process.env.MEDIA_TRANSCODE === 'true') {
      const output = await transcode(recording, chunks);
      if (!output.length || output.length > 1024 ** 3) throw new Error('Saída transcodificada inválida.');
      db.exec('BEGIN IMMEDIATE');
      try {
        db.prepare('DELETE FROM chunks WHERE recording=?').run(job.recording);
        const insert=db.prepare('INSERT INTO chunks(recording,number,data) VALUES(?,?,?)');
        for(let offset=0,number=0;offset<output.length;offset+=8*1024*1024,number++)insert.run(job.recording,number,output.subarray(offset,Math.min(output.length,offset+8*1024*1024)));
        db.prepare('UPDATE recordings SET bytes=?,next_chunk=?,mime=? WHERE id=? AND tenant=?').run(output.length,Math.ceil(output.length/(8*1024*1024)),recording.mime,job.recording,job.tenant);
        db.exec('COMMIT');
      } catch(error) { db.exec('ROLLBACK'); throw error; }
    }
    db.prepare("UPDATE recordings SET state='ready' WHERE id=? AND tenant=?").run(job.recording, job.tenant);
    db.prepare("UPDATE media_jobs SET status='completed',error='',updated=? WHERE recording=?").run(Date.now(), job.recording);
    console.log(JSON.stringify({ recording: job.recording, state: 'ready' }));
  } catch (error) {
    db.prepare("UPDATE recordings SET state='failed' WHERE id=? AND tenant=?").run(job.recording, job.tenant);
    db.prepare("UPDATE media_jobs SET status='failed',error=?,updated=? WHERE recording=?").run(String(error.message ?? error).slice(0, 1000), Date.now(), job.recording);
    console.error(JSON.stringify({ recording: job.recording, state: 'failed', error: String(error.message ?? error) }));
  }
}
db.close();
