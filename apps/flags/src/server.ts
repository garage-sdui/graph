import express, { type Request, type Response } from 'express';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const port = Number(process.env.PORT ?? 5420);
const screensUrl = process.env.SCREENS_URL ?? 'http://screens:5410';
const identityUrl = process.env.IDENTITY_URL ?? 'http://identity:5430';
const file = process.env.FLAGS_FILE ?? '.data/flags.json';
const jwks = createRemoteJWKSet(new URL(`${identityUrl}/jwks.json`), { cooldownDuration: 2000 });

interface Entry { at: string; by: string; key: string; value: 'on' | 'off' | 'default' }
interface Store { values: Record<string, boolean>; log: Entry[] }
const store: Store = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as Store) : { values: {}, log: [] };
const save = () => {
  mkdirSync(dirname(file), { recursive: true });
  // Write beside it and rename, so a crash never leaves half a file that stops the service starting.
  writeFileSync(`${file}.tmp`, JSON.stringify(store));
  renameSync(`${file}.tmp`, file);
};

const esc = (s: unknown) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const COOKIE = 'garage_flags_session';

interface Who { name: string; ns: string; token: string }
async function whoIs(req: Request): Promise<Who | undefined> {
  const token = /garage_flags_session=([^;]+)/.exec(req.header('cookie') ?? '')?.[1];
  if (!token) return undefined;
  try {
    const { payload } = await jwtVerify(token, jwks, { issuer: 'garage-identity', audience: 'garage' });
    return { name: String(payload.name), ns: String(payload.ns ?? ''), token };
  } catch {
    return undefined;
  }
}

const app = express();
app.disable('x-powered-by');
app.use(express.urlencoded({ extended: false, limit: '10kb' }));
app.use(express.json({ limit: '10kb' }));
app.get('/health', (_req, res) => void res.json({ ok: true, service: 'flags' }));

// ---- OFREP: what the screen service asks through OpenFeature. A flag nobody has set is not found, and the caller uses off. ----
const one = (key: string) => (Object.hasOwn(store.values, key) ? { key, value: store.values[key], reason: 'STATIC', variant: store.values[key] ? 'on' : 'off' } : undefined);
app.post('/ofrep/v1/evaluate/flags/:key', (req, res) => {
  const found = one(String(req.params.key));
  if (!found) return void res.status(404).json({ key: req.params.key, errorCode: 'FLAG_NOT_FOUND', errorDetails: 'Nobody has turned this flag on or off.' });
  res.json(found);
});
app.post('/ofrep/v1/evaluate/flags', (_req, res) => void res.json({ flags: Object.keys(store.values).map(one) }));

// ---- the page: plain forms, no JavaScript ----
const css = `
:root{--ink:#351c24;--muted:#695b60;--accent:#af2038;--accent-strong:#77192e;--paper:#fffbfa;--line:#e3cfd2;--blush:#fbe9eb;--ok:#166534;--okbg:#e6f4ea;--no:#b91c1c;--nobg:#fde8e8}
*{box-sizing:border-box}body{margin:0;background:var(--paper);color:var(--ink);font:16px/1.5 "Segoe UI",system-ui,sans-serif}
header{background:var(--accent-strong);color:#fff;padding:1rem 1.5rem;display:flex;justify-content:space-between;align-items:center;gap:1rem;flex-wrap:wrap}
header h1{margin:0;font:400 1.5rem Georgia,serif}main{max-width:56rem;margin:0 auto;padding:1.5rem}
h2{font:400 1.4rem Georgia,serif;margin:2rem 0 .5rem}.card{background:#fff;border:1px solid var(--line);border-radius:12px;padding:1rem 1.25rem;margin:.75rem 0;display:flex;gap:1rem;justify-content:space-between;align-items:center;flex-wrap:wrap}
.card code{font-size:.9rem;color:var(--muted)}.badge{display:inline-block;border-radius:999px;padding:.1rem .7rem;font-size:.85rem;font-weight:600}
.on{background:var(--okbg);color:var(--ok)}.off{background:var(--nobg);color:var(--no)}.def{background:var(--blush);color:var(--muted)}
.switch{display:inline-flex;border:1px solid var(--line);border-radius:999px;overflow:hidden}.switch button{border:0;background:#fff;padding:.5rem 1rem;font:inherit;cursor:pointer;min-height:2.75rem}
.switch button[aria-pressed=true]{background:var(--accent);color:#fff;font-weight:600}.switch button:disabled{opacity:.45;cursor:not-allowed}
button:focus-visible,select:focus-visible{outline:3px solid #1d4e89;outline-offset:2px}
table{width:100%;border-collapse:collapse}td,th{text-align:left;padding:.4rem .6rem;border-bottom:1px solid var(--line)}
.primary{background:var(--accent);color:#fff;border:0;border-radius:999px;padding:.6rem 1.4rem;font:inherit;min-height:2.75rem;cursor:pointer}
select{font:inherit;padding:.6rem;border:1px solid var(--muted);border-radius:12px;min-height:2.75rem}.muted{color:var(--muted)}
.note{background:var(--blush);border-radius:12px;padding:.75rem 1rem}`;
const page = (title: string, who: Who | undefined, body: string) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)} · Garage flags</title><style>${css}</style></head><body><header><h1>Garage flags</h1>${who ? `<form method="post" action="/sign-out" style="display:flex;gap:.75rem;align-items:center"><span>${esc(who.name)}</span><button class="primary" style="background:#fff;color:var(--accent-strong)">Sign out</button></form>` : ''}</header><main>${body}</main></body></html>`;

async function listFlags(token: string): Promise<{ key: string; module: string }[]> {
  const r = await fetch(`${screensUrl}/registry/flags`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(4000) }).catch(() => undefined);
  return r?.ok ? ((await r.json()) as { key: string; module: string }[]) : [];
}

app.get('/', async (req: Request, res: Response) => {
  const who = await whoIs(req);
  if (!who) {
    const people = (await fetch(`${identityUrl}/people`).then((r) => r.json()).catch(() => [])) as { id: string; name: string; business: string; ns: string; description: string }[];
    const staff = people.filter((p) => p.ns);
    return void res.send(page('Sign in', undefined, `<h2>Sign in</h2><p class="muted">A team switches only its own flags. The platform team switches all of them.</p><form method="post" action="/sign-in"><p><label for="p">Who are you?</label><br><select id="p" name="person">${staff.map((p) => `<option value="${esc(p.id)}">${esc(p.name)}: ${esc(p.business)}</option>`).join('')}</select></p><p><button class="primary">Sign in</button></p></form>`));
  }
  const flags = await listFlags(who.token);
  const modules = [...new Set(flags.map((f) => f.module))].sort();
  const sections = modules.map((m) => {
    const mine = who.ns === '*' || who.ns.split(',').includes(m);
    const cards = flags.filter((f) => f.module === m).map((f) => {
      const v = store.values[f.key];
      const state = v === undefined ? 'default' : v ? 'on' : 'off';
      const btn = (value: string, label: string) => `<button name="value" value="${value}" aria-pressed="${state === value}"${mine ? '' : ' disabled'}>${label}</button>`;
      return `<div class="card" id="${esc(f.key)}"><div><strong>${esc(f.key)}</strong> <span class="badge ${state === 'on' ? 'on' : state === 'off' ? 'off' : 'def'}">${state === 'default' ? 'Off (never set)' : state === 'on' ? 'On' : 'Off'}</span><br><code>${esc(m)}</code></div><form method="post" action="/set"><input type="hidden" name="key" value="${esc(f.key)}"><span class="switch" role="group" aria-label="Switch ${esc(f.key)}">${btn('on', 'On')}${btn('default', 'Never set')}${btn('off', 'Off')}</span></form></div>`;
    }).join('');
    return `<h2>${esc(m)}</h2>${mine ? '' : '<p class="note">You can look at these, but they belong to another team.</p>'}${cards}`;
  }).join('');
  const log = store.log.slice(-15).reverse();
  res.send(page('Flags', who, `${sections || '<p class="note">No module has published a flag yet.</p>'}<h2>Recent changes</h2><table><thead><tr><th>When</th><th>Who</th><th>Flag</th><th>Now</th></tr></thead><tbody>${log.map((e) => `<tr><td>${esc(e.at.slice(0, 19).replace('T', ' '))} UTC</td><td>${esc(e.by)}</td><td>${esc(e.key)}</td><td>${esc(e.value)}</td></tr>`).join('') || '<tr><td colspan="4" class="muted">Nothing yet.</td></tr>'}</tbody></table><p class="muted">A flag nobody has set is off. Changes reach the apps on their next request.</p>`));
});

/**
 * Whether a page-changing request comes from this page. Every port on 127.0.0.1 is the same site, so SameSite does not help:
 * the Origin header must name this service, or this computer's own names with this service's own Host.
 */
function ownOrigin(req: express.Request): boolean {
  const origin = req.headers.origin;
  if (typeof origin !== 'string' || !URL.canParse(origin)) return false;
  const { hostname, host } = new URL(origin);
  return ['localhost', '127.0.0.1', '[::1]'].includes(hostname) && host === req.headers.host;
}
app.use((req, res, next) => (req.method === 'POST' && !req.path.startsWith('/ofrep/') && !ownOrigin(req) ? void res.status(403).send('Wrong origin') : next()));

app.post('/sign-in', async (req, res) => {
  const response = await fetch(`${identityUrl}/token`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ person: req.body?.person }) });
  if (!response.ok) return void res.redirect('/');
  const { token } = (await response.json()) as { token: string };
  res.setHeader('set-cookie', `${COOKIE}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=3600`);
  res.redirect('/');
});
app.post('/sign-out', (_req, res) => {
  res.setHeader('set-cookie', `${COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`);
  res.redirect('/');
});
app.post('/set', async (req, res) => {
  const who = await whoIs(req);
  if (!who) return void res.redirect('/');
  const key = String(req.body?.key ?? '');
  const value = String(req.body?.value ?? '');
  const flag = (await listFlags(who.token)).find((f) => f.key === key);
  if (!flag || !['on', 'off', 'default'].includes(value)) return void res.status(400).send(page('Not allowed', who, '<p class="note">That is not a flag.</p>'));
  if (who.ns !== '*' && !who.ns.split(',').includes(flag.module)) return void res.status(403).send(page('Not allowed', who, `<p class="note">${esc(key)} belongs to the ${esc(flag.module)} team.</p>`));
  if (value === 'default') delete store.values[key];
  else store.values[key] = value === 'on';
  store.log.push({ at: new Date().toISOString(), by: who.name, key, value: value as Entry['value'] });
  store.log = store.log.slice(-200);
  save();
  res.redirect(`/#${encodeURIComponent(key)}`);
});

app.listen(port, '0.0.0.0', () => console.log(JSON.stringify({ level: 'info', service: 'flags', message: 'listening', port })));
