import { openStore, type Client } from './store.ts';

// Gera dados fictícios e determinísticos para explorar o painel localmente.
// Todos os eventos passam por store.ingest, o mesmo caminho da coleta HTTP.
//   node analytics/seed.ts [--days 90] [--reset]

const DAY = 86_400_000;
const MINUTE = 60_000;
const args = process.argv.slice(2);
const days = Math.min(Math.max(Number(args[args.indexOf('--days') + 1]) || 90, 1), 180);
const reset = args.includes('--reset');

function random(seed: number) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const AGENTS: Array<[number, string]> = [
  [40, 'Mozilla/5.0 (Linux; Android 14; SM-A546E) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36'],
  [22, 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1'],
  [22, 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'],
  [7, 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_6) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15'],
  [5, 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0'],
  [2, 'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0'],
  [2, 'Mozilla/5.0 (Linux; Android 13; SM-X200) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36']
];
const SOURCES: Array<[number, string, string]> = [
  [30, 'google', 'https://www.google.com/'], [22, 'direct', ''], [16, 'instagram', 'https://l.instagram.com/'],
  [10, 'youtube', 'https://www.youtube.com/'], [8, 'whatsapp', 'https://web.whatsapp.com/'], [6, 'newsletter', ''],
  [3, 'chatgpt', 'https://chatgpt.com/'], [3, 'facebook', 'https://m.facebook.com/'], [2, 'linkedin', 'https://www.linkedin.com/']
];
const FIRST = ['Ana', 'Bruno', 'Carla', 'Diego', 'Eduarda', 'Felipe', 'Gabriela', 'Henrique', 'Isabela', 'João', 'Larissa', 'Marcos', 'Natália', 'Otávio', 'Paula', 'Rafael', 'Sabrina', 'Tiago', 'Vanessa', 'William'];
const LAST = ['Almeida', 'Barbosa', 'Cardoso', 'Duarte', 'Esteves', 'Ferreira', 'Gomes', 'Lima', 'Moreira', 'Nogueira', 'Oliveira', 'Pereira', 'Ribeiro', 'Santos', 'Teixeira'];
const CITIES = ['Belo Horizonte', 'Curitiba', 'Goiânia', 'Recife', 'São Paulo', 'Porto Alegre', 'Campinas', 'Cuiabá'];
const ROLES = ['Engenharia civil', 'Topografia', 'Arquitetura', 'Agrimensura', 'Estudante', 'Geoprocessamento'];

interface Config {
  id: string; name: string; origin: string; daily: number; seed: number;
  courses: Array<{ slug: string; title: string; price: number }>;
  posts: string[];
}

const PROJECTS: Config[] = [
  {
    id: 'abraao', name: 'Academia do Abraão', origin: 'http://abraao.localhost:3000', daily: 95, seed: 7,
    courses: [
      { slug: 'topografia-com-drone', title: 'Topografia com drone', price: 497 },
      { slug: 'qgis-para-engenharia', title: 'QGIS para engenharia', price: 397 },
      { slug: 'civil-3d-essencial', title: 'Civil 3D essencial', price: 597 }
    ],
    posts: ['como-escolher-um-drone-para-mapeamento', 'rtk-ou-ppk', 'curvas-de-nivel-no-qgis', 'georreferenciamento-de-imoveis-rurais']
  },
  {
    id: 'demo', name: 'Academia de demonstração', origin: 'http://demo.localhost:3000', daily: 32, seed: 11,
    courses: [
      { slug: 'gestao-de-obras', title: 'Gestão de obras', price: 347 },
      { slug: 'orcamento-com-sinapi', title: 'Orçamento com SINAPI', price: 297 }
    ],
    posts: ['cronograma-fisico-financeiro', 'bdi-na-pratica']
  }
];

type Action = { t: number; message: any; server?: boolean };
interface Visit { start: number; ip: string; agent: string; actions: Action[] }

function simulate(config: Config, now: number) {
  const rand = random(config.seed);
  const pick = <T,>(items: T[]) => items[Math.floor(rand() * items.length)];
  const weighted = <T,>(items: Array<[number, ...any[]]>): any => {
    const total = items.reduce((sum, item) => sum + item[0], 0);
    let r = rand() * total;
    for (const item of items) { r -= item[0]; if (r <= 0) return item; }
    return items[items.length - 1];
  };
  const visits: Visit[] = [];
  let visitorNumber = 0;
  const today = Math.floor((now - 3 * 3_600_000) / DAY) * DAY + 3 * 3_600_000; // meia-noite em Brasília

  function newVisitor() {
    visitorNumber++;
    return { ip: `10.${(visitorNumber >> 16) & 255}.${(visitorNumber >> 8) & 255}.${visitorNumber & 255}`, agent: weighted(AGENTS)[1] as string };
  }

  function visit(start: number, who: { ip: string; agent: string }, script: (step: (message: any, gap?: number, server?: boolean) => void, page: (path: string, extra?: Record<string, unknown>) => void) => void) {
    const actions: Action[] = [];
    let t = start;
    const step = (message: any, gap = 8 + rand() * 70, server = false) => {
      t += Math.round(gap * 1000);
      if (t > now) return;
      actions.push({ t, message, server });
    };
    const page = (path: string, extra: Record<string, unknown> = {}) =>
      step({ type: 'track', payload: { name: 'page_view', properties: { __url: config.origin + path, __title: path, __language: 'pt-BR', ...extra } } });
    script(step, page);
    if (actions.length) visits.push({ start, ...who, actions });
    return t;
  }

  function studentReturn(profileId: string, who: { ip: string; agent: string }, course: { slug: string; title: string }, after: number, lesson: number) {
    let next = after;
    let current = lesson;
    const returns = 1 + Math.floor(rand() * 6);
    for (let i = 0; i < returns; i++) {
      next += (0.5 + rand() * 5) * DAY;
      if (next > now) break;
      const source = rand() < 0.3 ? 'https://web.whatsapp.com/' : '';
      visit(next, who, (step, page) => {
        page('/aluno', { ...(source ? { __referrer: source } : {}) });
        // Visitas de aluno já identificado enviam o profileId em cada evento.
        const lessons = 1 + Math.floor(rand() * 3);
        for (let l = 0; l < lessons; l++) {
          current++;
          step({ type: 'track', payload: { name: 'page_view', profileId, properties: { __url: `${config.origin}/aluno/aulas/${course.slug}-${current}`, __title: 'Aula ' + current } } });
          step({ type: 'track', payload: { name: 'lesson_started', profileId, properties: { course: course.slug, lesson: current } } }, 3);
          if (rand() < 0.72) step({ type: 'track', payload: { name: 'lesson_completed', profileId, properties: { course: course.slug, lesson: current } } }, 240 + rand() * 900);
          if (rand() < 0.2) step({ type: 'track', payload: { name: 'attachment_downloaded', profileId, properties: { course: course.slug, file: 'material-aula-' + current + '.pdf' } } }, 20);
        }
      });
    }
  }

  function firstVisit(start: number) {
    const who = newVisitor();
    const source = weighted(SOURCES) as [number, string, string];
    const course = pick(config.courses);
    const utm = source[1] === 'newsletter' ? '?utm_source=newsletter&utm_medium=email&utm_campaign=turma-dezembro'
      : source[1] === 'instagram' && rand() < 0.5 ? '?utm_source=instagram&utm_medium=social&utm_campaign=reels-' + course.slug : '';
    const landing = source[1] === 'google' && rand() < 0.6 ? '/blog/' + pick(config.posts)
      : source[1] === 'direct' && rand() < 0.5 ? '/' : rand() < 0.65 ? '/cursos/' + course.slug : '/';
    let purchase: { profileId: string; at: number } | null = null;
    const end = visit(start, who, (step, page) => {
      page(landing + utm, source[2] ? { __referrer: source[2] } : {});
      if (rand() < 0.38) return; // rejeição
      if (!landing.startsWith('/cursos/')) {
        if (rand() < 0.5) page('/cursos');
        if (rand() < 0.12) step({ type: 'track', payload: { name: 'search', properties: { query: pick(['drone', 'qgis', 'curso gratuito', 'certificado', 'civil 3d', 'orçamento']) } } });
        page('/cursos/' + course.slug);
      }
      step({ type: 'track', payload: { name: 'course_viewed', properties: { course: course.slug, price: course.price } } }, 2);
      if (rand() < 0.25) page('/sobre');
      if (rand() < 0.62) return;
      step({ type: 'track', payload: { name: 'cta_clicked', properties: { course: course.slug, location: rand() < 0.7 ? 'hero' : 'rodape' } } });
      page('/cadastro');
      step({ type: 'track', payload: { name: 'signup_started', properties: { course: course.slug } } }, 4);
      if (rand() < 0.3) return;
      const first = pick(FIRST), last = pick(LAST);
      const profileId = 'sub-' + config.id + '-' + visitorNumber.toString(36).padStart(5, '0');
      step({ type: 'identify', payload: { profileId, firstName: first, lastName: last,
        email: `${first}.${last}.${visitorNumber}`.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '') + '@example.com',
        properties: { cidade: pick(CITIES), area: pick(ROLES) } } }, 40 + rand() * 60);
      step({ type: 'track', payload: { name: 'signup_completed', profileId, properties: { course: course.slug } } }, 1);
      page('/checkout/' + course.slug);
      const method = rand() < 0.62 ? 'pix' : rand() < 0.85 ? 'cartao' : 'boleto';
      step({ type: 'track', payload: { name: 'checkout_started', profileId, properties: { course: course.slug, price: course.price, method } } }, 3);
      if (rand() < 0.42) return;
      // Confirmação de pagamento chega pelo servidor (webhook) com o profileId.
      step({ type: 'track', payload: { name: 'purchase_completed', profileId, properties: { course: course.slug, value: course.price, method } } }, 30 + rand() * 120, true);
      page('/aluno');
      step({ type: 'track', payload: { name: 'lesson_started', profileId, properties: { course: course.slug, lesson: 1 } } }, 10);
      if (rand() < 0.6) step({ type: 'track', payload: { name: 'lesson_completed', profileId, properties: { course: course.slug, lesson: 1 } } }, 300 + rand() * 600);
      purchase = { profileId, at: 0 };
    });
    if (purchase) studentReturn((purchase as any).profileId, who, course, end, 1);
  }

  for (let d = days - 1; d >= 0; d--) {
    const dayStart = today - d * DAY;
    const weekday = new Date(dayStart - 3 * 3_600_000).getUTCDay();
    const growth = 0.75 + 0.4 * (1 - d / days);
    const factor = (weekday === 0 ? 0.6 : weekday === 6 ? 0.72 : 1) * growth * (0.85 + rand() * 0.3);
    const count = Math.round(config.daily * factor);
    for (let i = 0; i < count; i++) {
      // Picos pela manhã e à noite no horário de Brasília.
      const hour = weighted([[1, 0], [0.5, 1], [0.3, 2], [0.3, 5], [1, 6], [3, 7], [5, 8], [7, 9], [7, 10], [6, 11], [4, 12], [5, 13], [5, 14], [5, 15], [5, 16], [4, 17], [5, 18], [7, 19], [8, 20], [8, 21], [5, 22], [3, 23]])[1];
      const start = dayStart + hour * 3_600_000 + Math.floor(rand() * 3_600_000);
      if (start < now) firstVisit(start);
    }
  }
  // Algumas visitas nos últimos minutos para o painel ao vivo.
  for (let i = 0; i < 6 + Math.floor(rand() * 6); i++) firstVisit(now - Math.floor(rand() * 25 * MINUTE) - 5 * MINUTE);
  return visits.sort((a, b) => a.start - b.start);
}

const store = openStore(process.env.ANALYTICS_DATA_DIRECTORY ?? './data');
const now = Date.now();
try {
  for (const config of PROJECTS) {
    const exists = store.db.prepare('SELECT 1 FROM projects WHERE id=?').get(config.id);
    if (exists && !reset) { console.log(`Projeto ${config.id} já existe; use --reset para recriar os dados de demonstração.`); continue; }
    if (exists) store.db.prepare('DELETE FROM projects WHERE id=?').run(config.id);
    store.createProject(config.id, config.name);
    const browser = store.createClient(config.id, 'Site ' + config.name, 'browser', [config.origin]);
    const server = store.createClient(config.id, 'Servidor da Academy', 'server');
    const browserClient = store.client(browser.id) as Client;
    const serverClient = store.client(server.id) as Client;
    const visits = simulate(config, now);
    // Eventos de cada visita são intercalados em ordem global de tempo, como na produção.
    const queue = visits.flatMap(v => v.actions.map(action => ({ ...action, ip: v.ip, agent: v.agent }))).sort((a, b) => a.t - b.t);
    store.db.exec('PRAGMA synchronous=OFF');
    for (const action of queue) {
      store.ingest(action.server ? serverClient : browserClient, action.message, { ip: action.ip, agent: action.agent, now: action.t });
    }
    store.db.exec('PRAGMA synchronous=NORMAL');
    const events = (store.db.prepare('SELECT COUNT(*) AS n FROM events WHERE project_id=?').get(config.id) as any).n;
    console.log(`${config.name}: ${visits.length} visitas, ${events} eventos.`);
    console.log(`  cliente do navegador ${browser.id} (origem ${config.origin})`);
    console.log(`  cliente do servidor ${server.id}; segredo exibido só agora: ${server.secret}`);
  }
} finally {
  store.close();
}
