import { randomUUID } from 'node:crypto';

export class PostgresTraining {
  private database;
  constructor(database) { this.database = database; }
  async cohorts(tenant) { return this.database.transaction(tenant, async c => (await c.query('SELECT id,course_id,name,starts_at,ends_at,status FROM cohorts WHERE tenant=$1 ORDER BY starts_at,id',[tenant])).rows); }
  async cohortMembers(tenant, cohortId) { return this.database.transaction(tenant, async c => (await c.query('SELECT subject,active FROM cohort_members WHERE tenant=$1 AND cohort_id=$2 ORDER BY subject', [tenant, cohortId])).rows); }
  async sessions(tenant, cohortId) { return this.database.transaction(tenant, async c => (await c.query('SELECT id,cohort_id,starts_at,ends_at,status,recording_id FROM live_sessions WHERE tenant=$1 AND cohort_id=$2 ORDER BY starts_at,id', [tenant, cohortId])).rows); }
  async createCohort(tenant, courseId, name, startsAt, endsAt = null) {
    if (typeof courseId !== 'string' || typeof name !== 'string' || !name.trim() || name.length > 160 || !startsAt) throw new Error('Turma inválida.');
    return this.database.transaction(tenant, async c => {
      const course = await c.query('SELECT id FROM courses WHERE tenant=$1 AND id=$2', [tenant,courseId]); if (!course.rowCount) return null;
      return (await c.query(`INSERT INTO cohorts(id,tenant,course_id,name,starts_at,ends_at) VALUES($1,$2,$3,$4,$5,$6)
        RETURNING id,course_id,name,starts_at,ends_at,status`, [randomUUID(), tenant, courseId, name.trim(), new Date(startsAt), endsAt ? new Date(endsAt) : null])).rows[0];
    });
  }
  async addMember(tenant, cohortId, subject) { return this.database.transaction(tenant, async c => { if (!(await c.query('SELECT 1 FROM cohorts WHERE tenant=$1 AND id=$2',[tenant,cohortId])).rowCount) return null; return (await c.query(`INSERT INTO cohort_members(tenant,cohort_id,subject) VALUES($1,$2,$3)
    ON CONFLICT(tenant,cohort_id,subject) DO UPDATE SET active=true RETURNING cohort_id,subject,active`, [tenant, cohortId, subject])).rows[0] ?? null; }); }
  async createSession(tenant, cohortId, startsAt, endsAt = null) { return this.database.transaction(tenant, async c => { if (!(await c.query('SELECT 1 FROM cohorts WHERE tenant=$1 AND id=$2',[tenant,cohortId])).rowCount) return null; return (await c.query(`INSERT INTO live_sessions(id,tenant,cohort_id,starts_at,ends_at) VALUES($1,$2,$3,$4,$5)
    RETURNING id,cohort_id,starts_at,ends_at,status`, [randomUUID(), tenant, cohortId, new Date(startsAt), endsAt ? new Date(endsAt) : null])).rows[0] ?? null; }); }
  async session(tenant, sessionId) { return this.database.transaction(tenant, async c => (await c.query(`SELECT s.id,s.starts_at,s.ends_at,c.name AS cohort_name FROM live_sessions s JOIN cohorts c ON c.tenant=s.tenant AND c.id=s.cohort_id WHERE s.tenant=$1 AND s.id=$2`, [tenant, sessionId])).rows[0] ?? null); }
  async canJoin(tenant, sessionId, subject) { return this.database.transaction(tenant, async c => Boolean((await c.query(`SELECT 1 FROM live_sessions s JOIN cohort_members m ON m.tenant=s.tenant AND m.cohort_id=s.cohort_id WHERE s.tenant=$1 AND s.id=$2 AND m.subject=$3 AND m.active`, [tenant, sessionId, subject])).rowCount)); }
  async linkReplay(tenant, sessionId, recordingId) { return this.database.transaction(tenant, async c => { const media = await c.query("SELECT id FROM recordings WHERE tenant=$1 AND id=$2 AND state='ready'", [tenant, recordingId]); if (!media.rowCount) return null; return (await c.query('UPDATE live_sessions SET recording_id=$1 WHERE tenant=$2 AND id=$3 RETURNING id,recording_id', [recordingId, tenant, sessionId])).rows[0] ?? null; }); }
  async setStatus(tenant, sessionId, status) { if (!['scheduled','live','finished','cancelled'].includes(status)) throw new Error('Status inválido.'); return this.database.transaction(tenant, async c => (await c.query('UPDATE live_sessions SET status=$1 WHERE tenant=$2 AND id=$3 RETURNING id,status', [status, tenant, sessionId])).rows[0] ?? null); }
  async replay(tenant, sessionId, subject) { return this.database.transaction(tenant, async c => (await c.query(`SELECT s.recording_id FROM live_sessions s JOIN cohort_members m ON m.tenant=s.tenant AND m.cohort_id=s.cohort_id
    JOIN recordings r ON r.tenant=s.tenant AND r.id=s.recording_id AND r.state='ready' WHERE s.tenant=$1 AND s.id=$2 AND m.subject=$3 AND m.active`, [tenant, sessionId, subject])).rows[0] ?? null); }
  async studentSessions(tenant, subject) { return this.database.transaction(tenant, async c => (await c.query(`SELECT s.id,s.cohort_id,s.starts_at,s.ends_at,s.status,c.name AS cohort_name
    FROM live_sessions s JOIN cohorts c ON c.tenant=s.tenant AND c.id=s.cohort_id JOIN cohort_members m ON m.tenant=c.tenant AND m.cohort_id=c.id
    WHERE s.tenant=$1 AND m.subject=$2 AND m.active ORDER BY s.starts_at`, [tenant, subject])).rows); }
  async attendance(tenant, sessionId, subject, present = true) { return this.database.transaction(tenant, async c => { const member = await c.query(`SELECT m.subject FROM live_sessions s JOIN cohort_members m ON m.tenant=s.tenant AND m.cohort_id=s.cohort_id
    WHERE s.tenant=$1 AND s.id=$2 AND m.subject=$3 AND m.active`, [tenant, sessionId, subject]); if (!member.rowCount) return null; return (await c.query(`INSERT INTO attendance(tenant,session_id,subject,present,joined_at)
    VALUES($1,$2,$3,$4,now()) ON CONFLICT(tenant,session_id,subject) DO UPDATE SET present=EXCLUDED.present,joined_at=COALESCE(attendance.joined_at,EXCLUDED.joined_at)
    RETURNING session_id,subject,present`, [tenant, sessionId, subject, present])).rows[0]; }); }
  async feedback(tenant, sessionId, subject, rating, comment) { if (!Number.isInteger(rating) || rating < 1 || rating > 5 || typeof comment !== 'string' || comment.length > 5000) throw new Error('Feedback inválido.'); return this.database.transaction(tenant, async c => { const member = await c.query(`SELECT m.subject FROM live_sessions s JOIN cohort_members m ON m.tenant=s.tenant AND m.cohort_id=s.cohort_id
    WHERE s.tenant=$1 AND s.id=$2 AND m.subject=$3 AND m.active`, [tenant, sessionId, subject]); if (!member.rowCount) return null; return (await c.query(`INSERT INTO feedback(id,tenant,session_id,subject,rating,comment)
    VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(tenant,session_id,subject) DO UPDATE SET rating=EXCLUDED.rating,comment=EXCLUDED.comment,created_at=now()
    RETURNING id,rating,comment`, [randomUUID(), tenant, sessionId, subject, rating, comment])).rows[0]; }); }
  async createActivity(tenant, cohortId, title, instructions, dueAt = null) { if (typeof title !== 'string' || !title.trim() || title.length > 160 || typeof instructions !== 'string' || instructions.length > 20000) throw new Error('Atividade inválida.'); return this.database.transaction(tenant, async c => { if (!(await c.query('SELECT 1 FROM cohorts WHERE tenant=$1 AND id=$2',[tenant,cohortId])).rowCount) return null; return (await c.query(`INSERT INTO activities(id,tenant,cohort_id,title,instructions,due_at) VALUES($1,$2,$3,$4,$5,$6)
    RETURNING id,title,instructions,due_at`, [randomUUID(), tenant, cohortId, title.trim(), instructions, dueAt ? new Date(dueAt) : null])).rows[0]; }); }
  async activities(tenant, cohortId, subject) { return this.database.transaction(tenant, async c => (await c.query(`SELECT a.id,a.title,a.instructions,a.due_at,COALESCE(s.answer,'') AS answer,s.submitted_at
    FROM activities a JOIN cohort_members m ON m.tenant=a.tenant AND m.cohort_id=a.cohort_id
    LEFT JOIN activity_submissions s ON s.tenant=a.tenant AND s.activity_id=a.id AND s.subject=$3
    WHERE a.tenant=$1 AND a.cohort_id=$2 AND m.subject=$3 AND m.active ORDER BY a.due_at,a.id`, [tenant, cohortId, subject])).rows); }
  async submitActivity(tenant, activityId, subject, answer) { if (typeof answer !== 'string' || answer.length > 50000) throw new Error('Resposta inválida.'); return this.database.transaction(tenant, async c => { const member = await c.query(`SELECT m.subject FROM activities a JOIN cohort_members m ON m.tenant=a.tenant AND m.cohort_id=a.cohort_id
    WHERE a.tenant=$1 AND a.id=$2 AND m.subject=$3 AND m.active`, [tenant, activityId, subject]); if (!member.rowCount) return null; return (await c.query(`INSERT INTO activity_submissions(tenant,activity_id,subject,answer) VALUES($1,$2,$3,$4)
    ON CONFLICT(tenant,activity_id,subject) DO UPDATE SET answer=EXCLUDED.answer,submitted_at=now() RETURNING submitted_at`, [tenant, activityId, subject, answer])).rows[0]; }); }
}
