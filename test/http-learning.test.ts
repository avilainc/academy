import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { catalog } from '../catalog.ts';

function request(url, method, payload) {
  const req = Readable.from(payload === undefined ? [] : [Buffer.isBuffer(payload) ? payload : Buffer.from(JSON.stringify(payload))]);
  req.url = url; req.method = method; req.headers = { host: 'localhost:3000', origin: 'http://localhost:3000' };
  return req;
}
async function call(store, req, subject = 'producer', role = 'producer') {
  let status; let body = ''; const res = { headersSent: false, writeHead(code) { status = code; this.headersSent = true; return this; }, end(value = '') { body += String(value); } };
  await store.handle(req, res, 'abraao', subject, role); return { status, body: body ? JSON.parse(body) : null };
}

test('contrato HTTP local publica aula, entrega ao aluno, salva progresso e revoga acesso', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'academy-http-learning-')); const store = catalog(directory);
  t.after(async () => { store.close(); await rm(directory, { recursive: true, force: true }); });
  const recording = await call(store, request('/api/recordings', 'POST', { title: 'Aula', course: 'Curso', unit: 'Módulo', mime: 'video/webm' }));
  assert.equal(recording.status, 201);
  assert.equal((await call(store, request(`/api/recordings/${recording.body.id}/chunks?number=0`, 'PUT', Buffer.from('video')))).status, 200);
  assert.equal((await call(store, request(`/api/recordings/${recording.body.id}/complete`, 'POST', { bytes: 5, chunks: 1 }))).status, 200);
  const course = await call(store, request('/api/courses', 'POST', { title: 'Curso HTTP', description: 'Aluno' }));
  const cohort = await call(store, request('/api/cohorts', 'POST', { courseId: course.body.id, name: 'Turma HTTP', startsAt: Date.now() }));
  assert.equal(cohort.status, 201);
  assert.equal((await call(store, request(`/api/cohorts/${cohort.body.id}/members`, 'POST', { subject: 'student' }))).status, 200);
  const session = await call(store, request(`/api/cohorts/${cohort.body.id}/sessions`, 'POST', { startsAt: Date.now() }));
  assert.equal(session.status, 201);
  const members = await call(store, request(`/api/cohorts/${cohort.body.id}/members`, 'GET'));
  assert.equal(members.status, 200);
  assert.deepEqual(members.body, [{ subject: 'student', active: 1 }]);
  const sessions = await call(store, request(`/api/cohorts/${cohort.body.id}/sessions`, 'GET'));
  assert.equal(sessions.status, 200);
  assert.equal(sessions.body[0].id, session.body.id);
  assert.equal((await call(store, request(`/api/sessions/${session.body.id}/replay`, 'PATCH', { status: 'finished', recordingId: recording.body.id }))).status, 200);
  const agenda = await call(store, request('/api/student/sessions', 'GET'), 'student', 'student');
  assert.equal(agenda.status, 200);
  assert.equal(agenda.body[0].cohort_name, 'Turma HTTP');
  const activity = await call(store, request(`/api/cohorts/${cohort.body.id}/activities`, 'POST', { title: 'Exercício', instructions: 'Responder' }));
  assert.equal(activity.status, 201);
  const activities = await call(store, request(`/api/student/cohorts/${cohort.body.id}/activities`, 'GET'), 'student', 'student');
  assert.equal(activities.status, 200); assert.equal(activities.body[0].answer, '');
  assert.equal((await call(store, request(`/api/student/activities/${activity.body.id}/submission`, 'POST', { answer: 'Resposta salva' }), 'student', 'student')).status, 200);
  const activitiesAfterSubmit = await call(store, request(`/api/student/cohorts/${cohort.body.id}/activities`, 'GET'), 'student', 'student');
  assert.equal(activitiesAfterSubmit.body[0].answer, 'Resposta salva');
  const domain = await call(store, request('/api/admin/domains', 'POST', { hostname: 'cursos.example.test' }));
  assert.equal(domain.status, 201); assert.equal(domain.body.hostname, 'cursos.example.test');
  assert.equal((await call(store, request('/api/admin/domains', 'GET'))).body[0].hostname, 'cursos.example.test');
  assert.equal((await call(store, request('/api/admin/domains/cursos.example.test/verify', 'POST'))).status, 400);
  assert.equal((await call(store, request('/api/admin/domains/cursos.example.test', 'DELETE'))).status, 200);
  const module = await call(store, request(`/api/courses/${course.body.id}/modules`, 'POST', { title: 'Módulo 1' }));
  const lesson = await call(store, request(`/api/courses/${module.body.id}/lessons`, 'POST', { recordingId: recording.body.id, title: 'Aula 1' }));
  assert.equal((await call(store, request(`/api/courses/${lesson.body.id}`, 'PATCH', { published: true }))).status, 200);
  assert.equal((await call(store, request('/api/enrollments', 'POST', { courseId: course.body.id, subject: 'student' }))).status, 200);
  const visible = await call(store, request('/api/student/courses', 'GET'), 'student', 'student');
  assert.equal(visible.status, 200); assert.equal(visible.body[0].modules[0].lessons[0].title, 'Aula 1');
  assert.equal((await call(store, request(`/api/student/lessons/${lesson.body.id}/progress`, 'POST', { seconds: 12, completed: true }), 'student', 'student')).status, 200);
  const enrollment = (await call(store, request('/api/enrollments', 'GET'), 'producer', 'producer')).body[0];
  assert.equal((await call(store, request(`/api/enrollments/${enrollment.id}`, 'PATCH', { active: false }))).status, 200);
  assert.deepEqual((await call(store, request('/api/student/courses', 'GET'), 'student', 'student')).body, []);
});
