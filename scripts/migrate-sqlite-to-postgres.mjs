import { DatabaseSync } from 'node:sqlite';
import { resolve } from 'node:path';
import { PostgresDatabase } from '../persistence/postgres.ts';
import { FileObjects, R2Objects, sha256 } from '../persistence/objects.ts';

const source = resolve(process.env.DATA_DIRECTORY ?? './data', 'academy.sqlite');
const database = new PostgresDatabase(process.env.DATABASE_URL);
const objects = process.env.R2_ENDPOINT
  ? new R2Objects({ endpoint: process.env.R2_ENDPOINT, bucket: process.env.R2_BUCKET,
    accessKeyId: process.env.R2_ACCESS_KEY_ID, secretAccessKey: process.env.R2_SECRET_ACCESS_KEY })
  : new FileObjects(process.env.OBJECTS_DIRECTORY ?? './data/objects');
const sqlite = new DatabaseSync(source, { readOnly: true });
const sqliteTables = new Set(sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(row => row.name));
const hasTable = name => sqliteTables.has(name);
const tenantTables = ['academy_settings', 'academy_domains', 'academy_members', 'recordings', 'courses', 'enrollments', 'attachments', 'cohorts', 'payment_events', 'billing_settings', 'affiliates', 'leads', 'contracts', 'subscriptions', 'refund_requests', 'tracks'];
const tenantQueries = tenantTables.filter(hasTable).map(table => `SELECT DISTINCT tenant FROM ${table} WHERE tenant IS NOT NULL`);
const tenants = tenantQueries.length
  ? sqlite.prepare(tenantQueries.join(' UNION ')).all().map(row => row.tenant)
  : [];
const pgTime = value => {
  if (value === null || value === undefined) return null;
  const raw = String(value);
  const date = typeof value === 'number' || /^\d+$/.test(raw) ? new Date(Number(value)) : new Date(value);
  if (!Number.isFinite(date.getTime())) throw new Error(`Data inválida: ${value}`);
  return date.toISOString();
};

async function migrateTenant(tenant) {
  let counts = {
    recordings: 0, chunks: 0, courses: 0, modules: 0, lessons: 0, attachments: 0,
    enrollments: 0, progress: 0, cohorts: 0, cohort_members: 0, live_sessions: 0,
    attendance: 0, feedback: 0, activities: 0, activity_submissions: 0,
    tenant_limits: 0, usage_daily: 0, payment_events: 0, billing_settings: 0,
    academy_settings: 0, domains: 0, members: 0, tracks: 0, track_courses: 0,
    affiliates: 0, leads: 0, contracts: 0, subscriptions: 0, refunds: 0, commissions: 0, commercial_audit: 0
  };
  await database.transaction(tenant, async connection => {
    await connection.query(`INSERT INTO academies(id,name) VALUES($1,$2)
      ON CONFLICT(id) DO NOTHING`, [tenant, tenant]);
    if (hasTable('academy_settings')) {
      const settings = sqlite.prepare('SELECT * FROM academy_settings WHERE tenant=?').get(tenant);
      if (settings) {
        await connection.query(`UPDATE academy.academies SET name=$1,color=$2,logo_url=$3,favicon_url=$4,email_from_name=$5,email_reply_to=$6,email_footer=$7,template=$8,theme=$9 WHERE id=$10`,
          [settings.name, settings.color, settings.logo_url ?? '', settings.favicon_url ?? '', settings.email_from_name ?? '', settings.email_reply_to ?? '', settings.email_footer ?? '', settings.template ?? 'grid', settings.theme ?? 'dark', tenant]);
        counts.academy_settings++;
      }
    }
    if (hasTable('academy_members')) {
      for (const member of sqlite.prepare('SELECT * FROM academy_members WHERE tenant=? ORDER BY created,subject').all(tenant)) {
        await connection.query(`INSERT INTO academy.members(tenant,subject,role,active)
          VALUES($1,$2,$3,$4) ON CONFLICT(tenant,subject) DO UPDATE SET role=excluded.role,active=excluded.active`,
          [tenant, member.subject, member.role, Boolean(member.active)]);
        counts.members++;
      }
    }
    if (hasTable('academy_domains')) {
      for (const domain of sqlite.prepare('SELECT * FROM academy_domains WHERE tenant=? ORDER BY hostname').all(tenant)) {
        await connection.query(`INSERT INTO academy.domains(hostname,tenant,verification_token,verified_at,created_at)
          VALUES($1,$2,$3,$4,$5) ON CONFLICT(hostname) DO UPDATE SET tenant=excluded.tenant,verification_token=excluded.verification_token,verified_at=excluded.verified_at`,
          [domain.hostname, tenant, domain.verification_token ?? '', pgTime(domain.verified_at), pgTime(domain.created ?? Date.now())]);
        counts.domains++;
      }
    }
    for (const row of sqlite.prepare('SELECT * FROM recordings WHERE tenant=? ORDER BY created,id').all(tenant)) {
      await connection.query(`INSERT INTO recordings(id,tenant,title,course,unit,mime,state,next_chunk,bytes,duration_seconds,created)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT(tenant,id) DO NOTHING`,
        [row.id, tenant, row.title, row.course, row.unit, row.mime, row.state, row.next_chunk, row.bytes, row.duration_seconds ?? null, row.created]);
      counts.recordings++;
      for (const part of sqlite.prepare('SELECT number,data FROM chunks WHERE recording=? ORDER BY number').all(row.id)) {
        const data = Buffer.from(part.data);
        const digest = sha256(data);
        const key = `${tenant}/recordings/${row.id}/${part.number}-${digest}`;
        await objects.put(key, data, digest);
        await connection.query(`INSERT INTO media_parts(tenant,recording_id,number,bytes,digest,object_key)
          VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(tenant,recording_id,number) DO NOTHING`,
          [tenant, row.id, part.number, data.length, digest, key]);
        counts.chunks++;
      }
    }
    for (const course of sqlite.prepare('SELECT * FROM courses WHERE tenant=? ORDER BY created,id').all(tenant)) {
      await connection.query(`INSERT INTO courses(id,tenant,title,description,created) VALUES($1,$2,$3,$4,$5)
        ON CONFLICT(tenant,id) DO NOTHING`, [course.id, tenant, course.title, course.description, course.created]);
      counts.courses++;
      for (const module of sqlite.prepare('SELECT * FROM modules WHERE course_id=? ORDER BY position,id').all(course.id)) {
        await connection.query(`INSERT INTO modules(id,tenant,course_id,title,position) VALUES($1,$2,$3,$4,$5)
          ON CONFLICT(tenant,id) DO NOTHING`, [module.id, tenant, course.id, module.title, module.position]);
        counts.modules++;
        for (const lesson of sqlite.prepare('SELECT * FROM lessons WHERE module_id=? ORDER BY position,id').all(module.id)) {
          await connection.query(`INSERT INTO lessons(id,tenant,module_id,recording_id,title,description,position,published)
            VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(tenant,id) DO NOTHING`,
            [lesson.id, tenant, module.id, lesson.recording_id, lesson.title, lesson.description, lesson.position, Boolean(lesson.published)]);
          counts.lessons++;
          for (const file of sqlite.prepare('SELECT * FROM attachments WHERE lesson_id=?').all(lesson.id)) {
            const data = Buffer.from(file.data);
            const key = `${tenant}/attachments/${file.id}-${file.digest}`;
            await objects.put(key, data, file.digest);
            await connection.query(`INSERT INTO attachments(id,tenant,lesson_id,name,mime,bytes,digest,object_key)
              VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(id) DO NOTHING`,
              [file.id, tenant, lesson.id, file.name, file.mime, file.bytes, file.digest, key]);
            counts.attachments++;
          }
        }
      }
    }
    if (hasTable('tracks')) {
      for (const track of sqlite.prepare('SELECT * FROM tracks WHERE tenant=? ORDER BY created,id').all(tenant)) {
        await connection.query(`INSERT INTO academy.tracks(id,tenant,title,description,published,created)
          VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(tenant,id) DO NOTHING`,
          [track.id, tenant, track.title, track.description ?? '', Boolean(track.published), track.created]);
        counts.tracks++;
        if (hasTable('track_courses')) {
          for (const item of sqlite.prepare('SELECT * FROM track_courses WHERE track_id=? ORDER BY position,course_id').all(track.id)) {
            await connection.query(`INSERT INTO academy.track_courses(tenant,track_id,course_id,position)
              VALUES($1,$2,$3,$4) ON CONFLICT(tenant,track_id,course_id) DO NOTHING`,
              [tenant, track.id, item.course_id, item.position ?? 0]);
            counts.track_courses++;
          }
        }
      }
    }
    for (const row of sqlite.prepare('SELECT * FROM enrollments WHERE tenant=?').all(tenant)) {
      await connection.query(`INSERT INTO enrollments(id,tenant,course_id,subject,active) VALUES($1,$2,$3,$4,$5)
        ON CONFLICT(tenant,id) DO NOTHING`, [row.id, tenant, row.course_id, row.subject, Boolean(row.active)]);
      counts.enrollments++;
      for (const progress of sqlite.prepare('SELECT * FROM progress WHERE enrollment_id=?').all(row.id)) {
        await connection.query(`INSERT INTO progress(tenant,enrollment_id,lesson_id,seconds,completed,updated)
          VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(tenant,enrollment_id,lesson_id) DO NOTHING`,
          [tenant, row.id, progress.lesson_id, progress.seconds, Boolean(progress.completed), progress.updated]);
        counts.progress++;
      }
    }

    if (hasTable('cohorts')) {
      for (const cohort of sqlite.prepare('SELECT * FROM cohorts WHERE tenant=? ORDER BY starts_at,id').all(tenant)) {
        await connection.query(`INSERT INTO cohorts(id,tenant,course_id,name,starts_at,ends_at,status)
          VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(tenant,id) DO NOTHING`,
          [cohort.id, tenant, cohort.course_id, cohort.name, pgTime(cohort.starts_at), pgTime(cohort.ends_at), cohort.status]);
        counts.cohorts++;
        if (hasTable('cohort_members')) {
          for (const member of sqlite.prepare('SELECT * FROM cohort_members WHERE cohort_id=?').all(cohort.id)) {
            await connection.query(`INSERT INTO cohort_members(tenant,cohort_id,subject,active)
              VALUES($1,$2,$3,$4) ON CONFLICT(tenant,cohort_id,subject) DO NOTHING`,
              [tenant, cohort.id, member.subject, Boolean(member.active)]);
            counts.cohort_members++;
          }
        }
      }
    }

    if (hasTable('live_sessions')) {
      for (const session of sqlite.prepare(`SELECT * FROM live_sessions WHERE tenant=? ORDER BY starts_at,id`).all(tenant)) {
        await connection.query(`INSERT INTO live_sessions(id,tenant,cohort_id,starts_at,ends_at,status,recording_id)
          VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(tenant,id) DO NOTHING`,
          [session.id, tenant, session.cohort_id, pgTime(session.starts_at), pgTime(session.ends_at), session.status, session.recording_id ?? null]);
        counts.live_sessions++;
        if (hasTable('attendance')) {
          for (const attendance of sqlite.prepare('SELECT * FROM attendance WHERE session_id=?').all(session.id)) {
            await connection.query(`INSERT INTO attendance(tenant,session_id,subject,present,joined_at,left_at)
              VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(tenant,session_id,subject) DO NOTHING`,
              [tenant, session.id, attendance.subject, Boolean(attendance.present), pgTime(attendance.joined_at), pgTime(attendance.left_at)]);
            counts.attendance++;
          }
        }
        if (hasTable('feedback')) {
          for (const feedback of sqlite.prepare('SELECT * FROM feedback WHERE tenant=? AND session_id=?').all(tenant, session.id)) {
            await connection.query(`INSERT INTO feedback(id,tenant,session_id,subject,rating,comment,created_at)
              VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(tenant,session_id,subject) DO NOTHING`,
              [feedback.id, tenant, session.id, feedback.subject, feedback.rating, feedback.comment, pgTime(feedback.created_at)]);
            counts.feedback++;
          }
        }
      }
    }

    if (hasTable('activities')) {
      for (const activity of sqlite.prepare('SELECT * FROM activities WHERE tenant=? ORDER BY id').all(tenant)) {
        await connection.query(`INSERT INTO activities(id,tenant,cohort_id,title,instructions,due_at)
          VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(tenant,id) DO NOTHING`,
          [activity.id, tenant, activity.cohort_id, activity.title, activity.instructions, pgTime(activity.due_at)]);
        counts.activities++;
        if (hasTable('activity_submissions')) {
          for (const submission of sqlite.prepare('SELECT * FROM activity_submissions WHERE activity_id=?').all(activity.id)) {
            await connection.query(`INSERT INTO activity_submissions(tenant,activity_id,subject,answer,submitted_at)
              VALUES($1,$2,$3,$4,$5) ON CONFLICT(tenant,activity_id,subject) DO NOTHING`,
              [tenant, activity.id, submission.subject, submission.answer, pgTime(submission.submitted_at)]);
            counts.activity_submissions++;
          }
        }
      }
    }

    if (hasTable('academy_limits')) {
      const limits = sqlite.prepare('SELECT * FROM academy_limits WHERE tenant=?').get(tenant);
      if (limits) {
        await connection.query(`INSERT INTO tenant_limits(tenant,storage_bytes,video_minutes,updated_at)
          VALUES($1,$2,$3,$4) ON CONFLICT(tenant) DO NOTHING`,
          [tenant, limits.storage_bytes, limits.video_minutes, pgTime(limits.updated)]);
        counts.tenant_limits++;
      }
    }
    if (hasTable('usage_daily')) {
      for (const usage of sqlite.prepare('SELECT * FROM usage_daily WHERE tenant=? ORDER BY day').all(tenant)) {
        await connection.query(`INSERT INTO usage_daily(tenant,day,storage_bytes,video_minutes)
          VALUES($1,$2,$3,$4) ON CONFLICT(tenant,day) DO NOTHING`,
          [tenant, usage.day, usage.storage_bytes, usage.video_minutes]);
        counts.usage_daily++;
      }
    }
    if (hasTable('payment_events')) {
      for (const event of sqlite.prepare('SELECT * FROM payment_events WHERE tenant=? ORDER BY created,id').all(tenant)) {
        await connection.query(`INSERT INTO payment_events(id,tenant,provider,external_id,event_type,status,payload,created_at)
          VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,$8) ON CONFLICT(provider,external_id) DO NOTHING`,
          [event.id, tenant, event.provider, event.external_id, event.event_type, event.status, event.payload, pgTime(event.created)]);
        counts.payment_events++;
      }
    }
    if (hasTable('billing_settings')) {
      const settings = sqlite.prepare('SELECT * FROM billing_settings WHERE tenant=?').get(tenant);
      if (settings) {
        await connection.query(`INSERT INTO billing_settings(tenant,pix_minutes,card_minutes,boleto_days,support_phone,updated_at)
          VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(tenant) DO NOTHING`,
          [tenant, settings.pix_minutes, settings.card_minutes, settings.boleto_days, settings.support_phone ?? '', pgTime(settings.updated)]);
        counts.billing_settings++;
      }
    }
    if (hasTable('affiliates')) {
      for (const row of sqlite.prepare('SELECT * FROM affiliates WHERE tenant=? ORDER BY created,id').all(tenant)) {
        await connection.query(`INSERT INTO academy.affiliates(id,tenant,name,email,commission_bps,status,created_at)
          VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(id) DO NOTHING`,
          [row.id, tenant, row.name, row.email, row.commission_bps, row.status, pgTime(row.created)]);
        counts.affiliates++;
      }
    }
    if (hasTable('leads')) {
      for (const row of sqlite.prepare('SELECT * FROM leads WHERE tenant=? ORDER BY created,id').all(tenant)) {
        await connection.query(`INSERT INTO academy.leads(id,tenant,name,email,phone,product,status,notes,created_at,updated_at)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT(id) DO NOTHING`,
          [row.id, tenant, row.name, row.email, row.phone ?? '', row.product ?? '', row.status, row.notes ?? '', pgTime(row.created), pgTime(row.updated ?? row.created)]);
        counts.leads++;
      }
    }
    if (hasTable('contracts')) {
      for (const row of sqlite.prepare('SELECT * FROM contracts WHERE tenant=? ORDER BY created,id').all(tenant)) {
        await connection.query(`INSERT INTO academy.contracts(id,tenant,customer,title,amount_cents,status,starts_at,ends_at,created_at)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT(id) DO NOTHING`,
          [row.id, tenant, row.customer, row.title, row.amount_cents, row.status, pgTime(row.starts_at), pgTime(row.ends_at), pgTime(row.created)]);
        counts.contracts++;
      }
    }
    if (hasTable('subscriptions')) {
      for (const row of sqlite.prepare('SELECT * FROM subscriptions WHERE tenant=? ORDER BY created,id').all(tenant)) {
        await connection.query(`INSERT INTO academy.subscriptions(id,tenant,customer,title,amount_cents,interval,status,next_charge,created_at)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT(id) DO NOTHING`,
          [row.id, tenant, row.customer, row.title, row.amount_cents, row.interval, row.status, row.next_charge ? String(row.next_charge).slice(0, 10) : null, pgTime(row.created)]);
        counts.subscriptions++;
      }
    }
    if (hasTable('refund_requests')) {
      for (const row of sqlite.prepare('SELECT * FROM refund_requests WHERE tenant=? ORDER BY created,id').all(tenant)) {
        await connection.query(`INSERT INTO academy.refund_requests(id,tenant,customer,reference,reason,amount_cents,status,created_at,updated_at)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT(id) DO NOTHING`,
          [row.id, tenant, row.customer, row.reference, row.reason, row.amount_cents, row.status, pgTime(row.created), pgTime(row.updated ?? row.created)]);
        counts.refunds++;
      }
    }
    if (hasTable('affiliate_commissions')) {
      for (const row of sqlite.prepare('SELECT * FROM affiliate_commissions WHERE tenant=? ORDER BY created,id').all(tenant)) {
        await connection.query(`INSERT INTO academy.affiliate_commissions(id,tenant,affiliate_id,payment_reference,amount_cents,commission_cents,status,created_at,paid_at)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT(id) DO NOTHING`,
          [row.id, tenant, row.affiliate_id, row.payment_reference, row.amount_cents, row.commission_cents, row.status, pgTime(row.created), pgTime(row.paid_at)]);
        counts.commissions++;
      }
    }
    if (hasTable('commercial_audit')) {
      for (const row of sqlite.prepare('SELECT * FROM commercial_audit WHERE tenant=? ORDER BY created,id').all(tenant)) {
        await connection.query(`INSERT INTO academy.commercial_audit(id,tenant,resource,resource_id,from_status,to_status,actor,created_at)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(id) DO NOTHING`,
          [row.id, tenant, row.resource, row.resource_id, row.from_status ?? null, row.to_status, row.actor, pgTime(row.created)]);
        counts.commercial_audit++;
      }
    }
  }, 'SERIALIZABLE');
  return counts;
}

try {
  if (!tenants.length) console.log('Nenhum tenant encontrado em', source);
  for (const tenant of tenants) console.log(tenant, await migrateTenant(tenant));
} finally {
  sqlite.close();
  if (objects.close) objects.close();
  await database.close();
}
