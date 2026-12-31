import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PostgresDatabase } from '../../persistence/postgres.ts';

const run = promisify(execFile);

test('migrador transfere uma cópia populada e permanece idempotente', async t => {
  if (!process.env.DATABASE_URL) { t.skip('DATABASE_URL não configurada para testes PostgreSQL.'); return; }
  const sourceDirectory = await mkdtemp(join(tmpdir(), 'academy-migration-source-'));
  const objectDirectory = await mkdtemp(join(tmpdir(), 'academy-migration-objects-'));
  const sqlite = new DatabaseSync(join(sourceDirectory, 'academy.sqlite'));
  const tenant = `migration-${randomUUID().slice(0, 8)}`;
  const recordingId = randomUUID();
  const courseId = randomUUID();
  const moduleId = randomUUID();
  const lessonId = randomUUID();
  const enrollmentId = randomUUID();
  const attachmentId = randomUUID();
  const video = Buffer.from('video-part-for-migration');
  const attachment = Buffer.from('guide-for-migration');
  const digest = data => createHash('sha256').update(data).digest('hex');
  sqlite.exec(`
    CREATE TABLE recordings (id TEXT PRIMARY KEY, tenant TEXT, title TEXT, course TEXT, unit TEXT, mime TEXT, state TEXT, next_chunk INTEGER, bytes INTEGER, created INTEGER, duration_seconds REAL);
    CREATE TABLE chunks (recording TEXT, number INTEGER, data BLOB, PRIMARY KEY(recording,number));
    CREATE TABLE courses (id TEXT PRIMARY KEY, tenant TEXT, title TEXT, description TEXT, created INTEGER);
    CREATE TABLE modules (id TEXT PRIMARY KEY, tenant TEXT, course_id TEXT, title TEXT, position INTEGER);
    CREATE TABLE lessons (id TEXT PRIMARY KEY, tenant TEXT, module_id TEXT, recording_id TEXT, title TEXT, description TEXT, position INTEGER, published INTEGER);
    CREATE TABLE attachments (id TEXT PRIMARY KEY, tenant TEXT, lesson_id TEXT, name TEXT, mime TEXT, bytes INTEGER, digest TEXT, data BLOB);
    CREATE TABLE enrollments (id TEXT PRIMARY KEY, tenant TEXT, course_id TEXT, subject TEXT, active INTEGER);
    CREATE TABLE progress (tenant TEXT, enrollment_id TEXT, lesson_id TEXT, seconds REAL, completed INTEGER, updated INTEGER);
    CREATE TABLE billing_settings (tenant TEXT PRIMARY KEY, pix_minutes INTEGER, card_minutes INTEGER, boleto_days INTEGER, support_phone TEXT, updated INTEGER);
    CREATE TABLE academy_members (tenant TEXT, subject TEXT, role TEXT, active INTEGER, created INTEGER, PRIMARY KEY(tenant,subject));
  `);
  sqlite.prepare('INSERT INTO recordings VALUES(?,?,?,?,?,?,?,?,?,?,?)').run(recordingId, tenant, 'Migrated lesson', 'Course', 'Module', 'video/webm', 'ready', 1, video.length, Date.now(), 42);
  sqlite.prepare('INSERT INTO chunks VALUES(?,?,?)').run(recordingId, 0, video);
  sqlite.prepare('INSERT INTO courses VALUES(?,?,?,?,?)').run(courseId, tenant, 'Course', 'Description', Date.now());
  sqlite.prepare('INSERT INTO modules VALUES(?,?,?,?,?)').run(moduleId, tenant, courseId, 'Module', 0);
  sqlite.prepare('INSERT INTO lessons VALUES(?,?,?,?,?,?,?,?)').run(lessonId, tenant, moduleId, recordingId, 'Lesson', 'Description', 0, 1);
  sqlite.prepare('INSERT INTO attachments VALUES(?,?,?,?,?,?,?,?)').run(attachmentId, tenant, lessonId, 'guide.txt', 'text/plain', attachment.length, digest(attachment), attachment);
  sqlite.prepare('INSERT INTO enrollments VALUES(?,?,?,?,?)').run(enrollmentId, tenant, courseId, 'student-1', 1);
  sqlite.prepare('INSERT INTO progress VALUES(?,?,?,?,?,?)').run(tenant, enrollmentId, lessonId, 12, 0, Date.now());
  sqlite.prepare('INSERT INTO billing_settings VALUES(?,?,?,?,?,?)').run(tenant, 10, 20, 2, '+55 11 99999-0000', Date.now());
  sqlite.prepare('INSERT INTO academy_members VALUES(?,?,?,?,?)').run(tenant, 'oidc-member-1', 'producer', 1, Date.now());
  sqlite.close();

  const database = new PostgresDatabase(process.env.DATABASE_URL, { maxConnections: 2 });
  t.after(async () => {
    await database.transaction(tenant, async connection => {
      await connection.query('DELETE FROM progress');
      await connection.query('DELETE FROM billing_settings');
      await connection.query('DELETE FROM members');
      await connection.query('DELETE FROM enrollments');
      await connection.query('DELETE FROM attachments');
      await connection.query('DELETE FROM lessons');
      await connection.query('DELETE FROM modules');
      await connection.query('DELETE FROM courses');
      await connection.query('DELETE FROM media_parts');
      await connection.query('DELETE FROM recordings');
      await connection.query('DELETE FROM academies');
    });
    await database.close();
    await rm(sourceDirectory, { recursive: true, force: true });
    await rm(objectDirectory, { recursive: true, force: true });
  });
  const env = { ...process.env, DATA_DIRECTORY: sourceDirectory, OBJECTS_DIRECTORY: objectDirectory };
  await run(process.execPath, ['scripts/migrate-sqlite-to-postgres.mjs'], { env });
  await run(process.execPath, ['scripts/migrate-sqlite-to-postgres.mjs'], { env });
  const counts = await database.transaction(tenant, async connection => (await connection.query(`SELECT
    (SELECT count(*) FROM recordings WHERE tenant=$1) AS recordings,
    (SELECT count(*) FROM media_parts WHERE tenant=$1) AS parts,
    (SELECT count(*) FROM courses WHERE tenant=$1) AS courses,
    (SELECT count(*) FROM attachments WHERE tenant=$1) AS attachments,
    (SELECT count(*) FROM enrollments WHERE tenant=$1) AS enrollments,
    (SELECT count(*) FROM progress WHERE tenant=$1) AS progress,
    (SELECT count(*) FROM billing_settings WHERE tenant=$1) AS billing_settings,
    (SELECT support_phone FROM billing_settings WHERE tenant=$1) AS support_phone,
    (SELECT count(*) FROM members WHERE tenant=$1) AS members,
    (SELECT duration_seconds FROM recordings WHERE tenant=$1 AND id=$2) AS duration`, [tenant, recordingId])).rows[0]);
  assert.deepEqual({ ...counts, duration: Number(counts.duration) }, { recordings: '1', parts: '1', courses: '1', attachments: '1', enrollments: '1', progress: '1', billing_settings: '1', members: '1', support_phone: '+55 11 99999-0000', duration: 42 });
});
