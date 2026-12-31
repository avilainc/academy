const $ = (selector) => document.querySelector(selector);
const request = async (url, options) => {
  const response = await fetch(url, { credentials: 'same-origin', ...options });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw Error(data.error || `HTTP ${response.status}`);
  return data;
};
const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));

let liveRoom = null;

async function enterLive(id) {
  const status = $('#live-status');
  const area = $('#live-room');
  const tracks = $('#live-tracks');
  status.textContent = 'Solicitando acesso…';
  try {
    const data = await request(`/api/sessions/${id}/room-token`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    if (!data.livekitUrl || !data.room?.token) throw Error('A sala ao vivo ainda não está configurada.');
    const { Room, RoomEvent } = await import('https://unpkg.com/livekit-client/dist/livekit-client.esm.mjs');
    liveRoom = new Room();
    liveRoom.on(RoomEvent.TrackSubscribed, (track) => tracks.appendChild(track.attach()));
    liveRoom.on(RoomEvent.TrackUnsubscribed, (track) => track.detach().forEach((node) => node.remove()));
    await liveRoom.connect(data.livekitUrl, data.room.token);
    await liveRoom.localParticipant.enableCameraAndMicrophone();
    area.hidden = false;
    status.textContent = 'Você está na sala ao vivo.';
  } catch (error) { status.textContent = error.message; }
}

async function load() {
  const sessions = await request('/api/student/sessions');
  const cohortIds = [...new Set(sessions.map((session) => session.cohort_id))];
  const activities = (await Promise.all(cohortIds.map(async (cohortId) => ({ cohortId, items: await request(`/api/student/cohorts/${cohortId}/activities`) })))).flatMap(({ cohortId, items }) => items.map((item) => ({ ...item, cohortId })));
  const sessionsMarkup = sessions.length ? sessions.map((session) => `<article class="card"><h3>${escapeHtml(session.cohort_name)}</h3><p>${new Date(session.starts_at).toLocaleString('pt-BR')}</p><button data-session="${session.id}">Registrar presença</button> <button data-live="${session.id}">Entrar ao vivo</button> <a href="/api/student/sessions/${session.id}/replay">Assistir replay</a><form data-feedback="${session.id}"><label>Nota <input name="rating" type="number" min="1" max="5" required></label><label>Comentário <input name="comment" maxlength="5000"></label><button>Enviar feedback</button></form></article>`).join('') : '<p>Nenhum encontro agendado.</p>';
  const activitiesMarkup = activities.length ? `<section class="card"><h3>Atividades da mentoria</h3>${activities.map((activity) => `<article class="activity-item"><h4>${escapeHtml(activity.title)}</h4><p>${escapeHtml(activity.instructions)}</p>${activity.due_at ? `<small>Entrega até ${new Date(activity.due_at).toLocaleString('pt-BR')}</small>` : ''}<form data-activity-submission="${activity.id}"><label>Sua resposta<textarea name="answer" maxlength="50000" required></textarea></label><button>Enviar resposta</button></form></article>`).join('')}</section>` : '';
  $('#agenda').innerHTML = sessionsMarkup + activitiesMarkup;
  for (const activity of activities) {
    const field = document.querySelector(`[data-activity-submission="${activity.id}"] textarea`);
    if (field) field.value = activity.answer ?? '';
  }
}

async function setupProducer() {
  const producerCard = $('#cohort')?.closest('.card');
  if (!producerCard) return;
  let courses;
  let recordings;
  try { courses = await request('/api/courses'); } catch (error) {
    if (/HTTP (401|403)/.test(error.message)) { producerCard.hidden = true; return; }
    $('#status').textContent = error.message;
    return;
  }
  try { recordings = (await request('/api/recordings')).filter((recording) => recording.state === 'ready'); } catch (error) { $('#status').textContent = error.message; return; }
  const courseInput = producerCard.querySelector('[name="courseId"]');
  courseInput.outerHTML = `<select name="courseId" required><option value="">Selecione o curso</option>${courses.map((course) => `<option value="${course.id}">${escapeHtml(course.title)}</option>`).join('')}</select>`;
  const manager = document.createElement('section');
  manager.className = 'card';
  manager.id = 'producer-cohorts';
  manager.innerHTML = '<h2>Turmas e mentorias</h2><p>Gerencie alunos, encontros e atividades de cada turma.</p><div id="cohort-list">Carregando turmas…</div>';
  producerCard.after(manager);

  async function loadCohorts() {
    const cohorts = await request('/api/cohorts');
    const details = await Promise.all(cohorts.map(async (cohort) => ({ cohort, members: await request(`/api/cohorts/${cohort.id}/members`), sessions: await request(`/api/cohorts/${cohort.id}/sessions`) })));
    $('#cohort-list').innerHTML = details.length ? details.map(({ cohort, members, sessions }) => `<article class="card cohort-item"><h3>${escapeHtml(cohort.name)}</h3><p>Curso: ${escapeHtml(courses.find((course) => course.id === cohort.course_id)?.title || cohort.course_id)}</p><p>Início: ${new Date(cohort.starts_at).toLocaleString('pt-BR')} • Status: ${escapeHtml(cohort.status)}</p><p><strong>Alunos:</strong> ${members.length ? members.map((member) => escapeHtml(member.subject)).join(', ') : 'Nenhum aluno cadastrado.'}</p><div class="training-actions"><form data-member="${cohort.id}"><label>Aluno • subject<input name="subject" required placeholder="ID do aluno"></label><button>Adicionar aluno</button></form><form data-session="${cohort.id}"><label>Encontro<input name="startsAt" type="datetime-local" required></label><label>Fim<input name="endsAt" type="datetime-local"></label><button>Criar encontro</button></form><form data-activity="${cohort.id}"><label>Atividade<input name="title" maxlength="160" required></label><label>Instruções<textarea name="instructions" maxlength="20000" required></textarea></label><label>Entrega<input name="dueAt" type="datetime-local"></label><button>Criar atividade</button></form></div><h4>Encontros • revisão e replay</h4>${sessions.length ? sessions.map((session) => `<div class="session-review"><span>${new Date(session.starts_at).toLocaleString('pt-BR')} • ${escapeHtml(session.status)}${session.recording_id ? ' • replay liberado' : ''}</span><form data-review="${session.id}"><select name="status"><option value="scheduled" ${session.status === 'scheduled' ? 'selected' : ''}>Agendado</option><option value="live" ${session.status === 'live' ? 'selected' : ''}>Ao vivo</option><option value="finished" ${session.status === 'finished' ? 'selected' : ''}>Finalizado</option><option value="cancelled" ${session.status === 'cancelled' ? 'selected' : ''}>Cancelado</option></select><select name="recordingId"><option value="">${session.recording_id ? 'Manter replay atual' : 'Selecionar gravação pronta'}</option>${recordings.map((recording) => `<option value="${recording.id}" ${recording.id === session.recording_id ? 'selected' : ''}>${escapeHtml(recording.title)}</option>`).join('')}</select><button>Salvar revisão</button></form></div>`).join('') : '<p>Nenhum encontro agendado.</p>'}</article>`).join('') : '<p>Nenhuma turma cadastrada.</p>';
  }

  manager.addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.target;
    const data = new FormData(form);
    try {
      if (form.dataset.member) await request(`/api/cohorts/${form.dataset.member}/members`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subject: data.get('subject') }) });
      if (form.dataset.session) await request(`/api/cohorts/${form.dataset.session}/sessions`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ startsAt: new Date(data.get('startsAt')).getTime(), endsAt: data.get('endsAt') ? new Date(data.get('endsAt')).getTime() : null }) });
      if (form.dataset.activity) await request(`/api/cohorts/${form.dataset.activity}/activities`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title: data.get('title'), instructions: data.get('instructions'), dueAt: data.get('dueAt') ? new Date(data.get('dueAt')).getTime() : null }) });
      if (form.dataset.review) await request(`/api/sessions/${form.dataset.review}/replay`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status: data.get('status'), ...(data.get('recordingId') ? { recordingId: data.get('recordingId') } : {}) }) });
      $('#status').textContent = 'Alteração salva.';
      form.reset();
      await loadCohorts();
    } catch (error) { $('#status').textContent = error.message; }
  });

  $('#cohort').addEventListener('submit', async (event) => {
    event.preventDefault();
    const data = new FormData(event.target);
    try {
      const result = await request('/api/cohorts', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ courseId: data.get('courseId'), name: data.get('name'), startsAt: new Date(data.get('startsAt')).getTime() }) });
      $('#status').textContent = `Turma criada: ${result.id}`;
      event.target.reset();
      await loadCohorts();
    } catch (error) { $('#status').textContent = error.message; }
  });
  await loadCohorts();
}

$('#agenda').addEventListener('click', async (event) => {
  const live = event.target.dataset.live;
  if (live) { await enterLive(live); return; }
  const id = event.target.dataset.session;
  if (!id) return;
  try { await request(`/api/sessions/${id}/attendance`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }); event.target.textContent = 'Presença registrada'; } catch (error) { alert(error.message); }
});
$('#agenda').addEventListener('submit', async (event) => {
  event.preventDefault();
  const data = new FormData(event.target);
  try {
    if (event.target.dataset.feedback) { await request(`/api/sessions/${event.target.dataset.feedback}/feedback`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ rating: Number(data.get('rating')), comment: String(data.get('comment') || '') }) }); event.target.insertAdjacentHTML('afterend', '<p>Feedback enviado.</p>'); }
    if (event.target.dataset.activitySubmission) { await request(`/api/student/activities/${event.target.dataset.activitySubmission}/submission`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ answer: String(data.get('answer') || '') }) }); event.target.insertAdjacentHTML('afterend', '<p>Resposta enviada.</p>'); }
  } catch (error) { alert(error.message); }
});
$('#leave-live').addEventListener('click', async () => { if (liveRoom) { await liveRoom.disconnect(); liveRoom = null; } $('#live-room').hidden = true; $('#live-tracks').replaceChildren(); $('#live-status').textContent = 'Você saiu da sala.'; });
$('#reload').addEventListener('click', () => load().catch((error) => $('#agenda').textContent = error.message));
load().catch((error) => $('#agenda').textContent = error.message);
setupProducer().catch((error) => { $('#status').textContent = error.message; });
