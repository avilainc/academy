import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { S3Client, GetObjectCommand } from '@aws-sdk/client-s3';
const manifest=JSON.parse(await readFile(process.argv[2]??'','utf8'));
const endpoint=new URL(process.env.R2_ENDPOINT);const client=new S3Client({endpoint:endpoint.origin,region:'auto',forcePathStyle:true,credentials:{accessKeyId:process.env.R2_ACCESS_KEY_ID,secretAccessKey:process.env.R2_SECRET_ACCESS_KEY}});const response=await client.send(new GetObjectCommand({Bucket:process.env.R2_BUCKET,Key:manifest.key}));const chunks=[];for await(const chunk of response.Body)chunks.push(chunk);const data=Buffer.concat(chunks);const digest=createHash('sha256').update(data).digest('hex');client.destroy();
if(data.length!==manifest.bytes||digest!==manifest.sha256)throw Error('Backup externo inválido.');
console.log(JSON.stringify({valid:true,key:manifest.key,bytes:data.length,sha256:digest}));
