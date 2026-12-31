import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { PostgresDatabase } from '../../persistence/postgres.ts';
import { PostgresTraining } from '../../persistence/training.ts';

test('treinamentos PostgreSQL cobrem turma, encontro, atividade e replay', async t => {
  if (!process.env.DATABASE_URL) { t.skip('DATABASE_URL não configurada para testes PostgreSQL.'); return; }
  const database = new PostgresDatabase(process.env.DATABASE_URL, { maxConnections: 2 });
  const training = new PostgresTraining(database);
  const tenant = `training-${randomUUID().slice(0, 8)}`;
  const courseId = randomUUID();
  const recordingId = randomUUID();
  const subject = 'student-training-test';
  t.after(async () => {
    await database.transaction(tenant, async connection => {
      await connection.query('DELETE FROM activity_submissions');
      await connection.query('DELETE FROM activities');
      await connection.query('DELETE FROM feedback');
      await connection.query('DELETE FROM attendance');
      await connection.query('DELETE FROM live_sessions');
      await connection.query('DELETE FROM cohort_members');
      await connection.query('DELETE FROM cohorts');
      await connection.query('DELETE FROM recordings');
      await connection.query('DELETE FROM courses');
      await connection.query('DELETE FROM academies');
    });
    await database.close();
  });
  await database.transaction(tenant, async connection => {
    await connection.query('INSERT INTO academies(id,name) VALUES($1,$2)', [tenant, tenant]);
    await connection.query('INSERT INTO courses(id,tenant,title,created) VALUES($1,$2,$3,$4)', [courseId, tenant, 'Training course', Date.now()]);
    await connection.query(`INSERT INTO recordings(id,tenant,title,course,unit,mime,state,next_chunk,bytes,created)
      VALUES($1,$2,$3,$4,$5,$6,'ready',0,1,$7)`, [recordingId, tenant, 'Replay', 'Training course', 'Mentoring', 'video/webm', Date.now()]);
  });
  const cohort = await training.createCohort(tenant, courseId, 'Turma local', Date.now());
  assert.ok(cohort?.id);
  assert.ok(await training.addMember(tenant, cohort.id, subject));
  const session = await training.createSession(tenant, cohort.id, Date.now());
  assert.ok(session?.id);
  assert.deepEqual((await training.cohortMembers(tenant, cohort.id)).map(row => row.subject), [subject]);
  assert.equal((await training.sessions(tenant, cohort.id))[0].id, session.id);
  assert.equal((await training.studentSessions(tenant, subject)).length, 1);
  assert.ok(await training.attendance(tenant, session.id, subject));
  assert.ok(await training.feedback(tenant, session.id, subject, 5, 'Excelente'));
  const activity = await training.createActivity(tenant, cohort.id, 'Exercício', 'Responder');
  assert.equal((await training.activities(tenant, cohort.id, subject))[0].answer, '');
  assert.ok(await training.submitActivity(tenant, activity.id, subject, 'Resposta'));
  assert.equal((await training.activities(tenant, cohort.id, subject))[0].answer, 'Resposta');
  assert.equal((await training.setStatus(tenant, session.id, 'live')).status, 'live');
  assert.ok(await training.linkReplay(tenant, session.id, recordingId));
  assert.equal((await training.replay(tenant, session.id, subject)).recording_id, recordingId);
});
