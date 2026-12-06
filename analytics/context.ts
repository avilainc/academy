import { createHash } from 'node:crypto';

// Contexto derivado de cada requisição de coleta: navegador, sistema, tipo de
// dispositivo, origem do tráfego e identificador anônimo sem cookie.

const BOT = /bot\b|bot\/|crawl|spider|slurp|facebookexternalhit|headless|lighthouse|preview|monitor|curl\/|wget\/|python-requests|go-http-client/i;

export function isBot(agent: string) {
  return !agent || BOT.test(agent);
}

export function parseAgent(agent: string) {
  const browser =
    /Edg(e|A|iOS)?\//.test(agent) ? 'Edge' :
    /OPR\/|Opera/.test(agent) ? 'Opera' :
    /SamsungBrowser\//.test(agent) ? 'Samsung Internet' :
    /CriOS\/|Chrome\//.test(agent) ? 'Chrome' :
    /FxiOS\/|Firefox\//.test(agent) ? 'Firefox' :
    /Version\/[\d.]+.*Safari\//.test(agent) ? 'Safari' : 'Outro';
  const os =
    /Windows NT/.test(agent) ? 'Windows' :
    /iPhone|iPad|iPod/.test(agent) ? 'iOS' :
    /Android/.test(agent) ? 'Android' :
    /CrOS/.test(agent) ? 'ChromeOS' :
    /Mac OS X|Macintosh/.test(agent) ? 'macOS' :
    /Linux/.test(agent) ? 'Linux' : 'Outro';
  const device =
    /iPad|Tablet/.test(agent) || (/Android/.test(agent) && !/Mobile/.test(agent)) ? 'Tablet' :
    /Mobi|iPhone|iPod|Android/.test(agent) ? 'Celular' : 'Desktop';
  return { browser, os, device };
}

const SOURCES: Array<[RegExp, string, string]> = [
  [/(^|\.)google\.[a-z.]+$/, 'Google', 'busca'],
  [/(^|\.)bing\.com$/, 'Bing', 'busca'],
  [/(^|\.)duckduckgo\.com$/, 'DuckDuckGo', 'busca'],
  [/(^|\.)yahoo\.com$/, 'Yahoo', 'busca'],
  [/(^|\.)instagram\.com$/, 'Instagram', 'social'],
  [/(^|\.)facebook\.com$|^fb\.me$/, 'Facebook', 'social'],
  [/(^|\.)youtube\.com$|^youtu\.be$/, 'YouTube', 'social'],
  [/^t\.co$|(^|\.)twitter\.com$|(^|\.)x\.com$/, 'X', 'social'],
  [/(^|\.)linkedin\.com$|^lnkd\.in$/, 'LinkedIn', 'social'],
  [/(^|\.)whatsapp\.com$|^wa\.me$/, 'WhatsApp', 'social'],
  [/(^|\.)tiktok\.com$/, 'TikTok', 'social'],
  [/(^|\.)chatgpt\.com$|^chat\.openai\.com$/, 'ChatGPT', 'ia'],
  [/(^|\.)perplexity\.ai$/, 'Perplexity', 'ia'],
  [/^mail\.google\.com$|(^|\.)outlook\.(com|live\.com)$/, 'E-mail', 'email']
];

export function classifyReferrer(referrer: string | undefined, origin: string | undefined) {
  if (!referrer) return null;
  let url: URL;
  try { url = new URL(referrer); } catch { return null; }
  if (!/^https?:$/.test(url.protocol)) return null;
  if (origin && url.origin === origin) return null; // navegação interna
  const host = url.hostname.toLowerCase().replace(/^www\./, '');
  for (const [pattern, name, type] of SOURCES) if (pattern.test(host)) return { url: url.origin + url.pathname, name, type };
  return { url: url.origin + url.pathname, name: host, type: 'referência' };
}

export function parsePage(address: string | undefined) {
  if (!address) return null;
  let url: URL;
  try { url = new URL(address); } catch { return null; }
  if (!/^https?:$/.test(url.protocol)) return null;
  const utm = (key: string) => url.searchParams.get('utm_' + key)?.slice(0, 120) || null;
  return {
    origin: url.origin,
    path: (url.pathname || '/').slice(0, 512),
    utm_source: utm('source'), utm_medium: utm('medium'), utm_campaign: utm('campaign')
  };
}

// Identificador anônimo sem cookie: hash do sal diário, projeto, IP e agente.
// O sal muda a cada dia UTC e é descartado, portanto o mesmo visitante não pode
// ser relacionado entre dias sem uma identificação explícita.
export function deviceId(salt: string, project: string, ip: string, agent: string) {
  return createHash('sha256').update(salt + '\n' + project + '\n' + ip + '\n' + agent).digest('hex').slice(0, 32);
}
