import { S3Client, GetObjectCommand } from '@aws-sdk/client-s3';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
if(process.env.RESTORE_CONFIRM!=='AVILA_RESTORE')throw Error('Defina RESTORE_CONFIRM=AVILA_RESTORE para confirmar uma restauração destrutiva.');
if(!process.env.RESTORE_DATABASE_URL)throw Error('RESTORE_DATABASE_URL não configurada.');
const key=process.env.BACKUP_OBJECT_KEY;if(!key)throw Error('BACKUP_OBJECT_KEY não configurada.');
const client=new S3Client({endpoint:new URL(process.env.R2_ENDPOINT).origin,region:'auto',forcePathStyle:true,credentials:{accessKeyId:process.env.R2_ACCESS_KEY_ID,secretAccessKey:process.env.R2_SECRET_ACCESS_KEY}});
const response=await client.send(new GetObjectCommand({Bucket:process.env.R2_BUCKET,Key:key}));const chunks=[];for await(const chunk of response.Body)chunks.push(chunk);client.destroy();
const folder=await mkdtemp(resolve(tmpdir(),'avila-restore-'));const dump=resolve(folder,'academy.dump');await writeFile(dump,Buffer.concat(chunks));
try{await promisify(execFile)(process.env.PG_RESTORE_PATH||'pg_restore',['--dbname',process.env.RESTORE_DATABASE_URL,'--clean','--if-exists','--no-owner','--no-privileges','--single-transaction',dump],{maxBuffer:10*1024*1024});console.log(JSON.stringify({restored:true,key}))}finally{await rm(folder,{recursive:true,force:true})}
