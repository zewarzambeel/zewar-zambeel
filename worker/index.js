// Cloudflare Worker entry: builds real pages for products/categories and serves everything else from /public.
import { handle, sitemap } from '../lib/ssr.js';
import { handleFeed } from '../lib/feed.js';
import { handlePostex, scheduledSync } from '../lib/postex.js';

const STORE = 'https://ceoscxhxwanjaaaabhrc.supabase.co/storage/v1/object/public/';
const IMMUTABLE = 'public, max-age=31536000, immutable';

// Safety net for resized images. Normally Cloudflare answers /cdn-cgi/image/... before this Worker runs.
// If a request does reach the Worker, resize it here (only our own storage files are allowed).
async function resized(request, url) {
  const m = url.pathname.match(/^\/cdn-cgi\/image\/([^/]+)\/(https?:\/\/.+)$/);
  if (!m || !m[2].startsWith(STORE) || m[2].includes('..')) return new Response('Bad image request', { status: 400 });
  const opt = Object.fromEntries(m[1].split(',').map((kv) => kv.split('=')));
  const width = Math.min(Math.max(parseInt(opt.width, 10) || 800, 40), 2000);
  const quality = Math.min(Math.max(parseInt(opt.quality, 10) || 85, 50), 95);
  const format = /image\/webp/.test(request.headers.get('accept') || '') ? 'webp' : 'jpeg';
  const common = { cacheTtl: 31536000, cacheEverything: true };
  let r;
  try { r = await fetch(m[2], { cf: { ...common, image: { width, quality, format, fit: 'scale-down' } } }); } catch (e) { r = null; }
  if (!r || !r.ok || !(r.headers.get('content-type') || '').startsWith('image/')) r = await fetch(m[2], { cf: common }); // resizing unavailable: serve the original
  if (!r.ok) return new Response('Image not found', { status: 404 });
  const h = new Headers({ 'content-type': r.headers.get('content-type') || 'image/jpeg', 'cache-control': IMMUTABLE, vary: 'Accept' });
  return new Response(r.body, { status: 200, headers: h });
}

const SB = 'https://ceoscxhxwanjaaaabhrc.supabase.co';
const SB_OK = /^(rest\/v1\/|auth\/v1\/(token|user|logout)|storage\/v1\/object\/(product-images|review-images|banners)\/)/;
// Same-origin pass-through to Supabase (storefront and admin), so networks that block *.supabase.co still work. RLS still decides what each caller may do.
async function sb(request, url) {
  const path = url.pathname.slice(4);
  const m = request.method;
  if (!['GET', 'POST', 'PATCH', 'PUT', 'DELETE'].includes(m) || !SB_OK.test(path) || path.includes('..')) return new Response('Not allowed', { status: 405 });
  const h = new Headers();
  for (const k of ['apikey', 'authorization', 'content-type', 'prefer', 'x-upsert', 'cache-control']) { const v = request.headers.get(k); if (v) h.set(k, v); }
  const get = m === 'GET' && path.startsWith('rest/v1/') && !h.get('authorization');
  try {
    const r = await fetch(SB + '/' + path + url.search, { method: m, headers: h, body: m === 'GET' ? undefined : await request.arrayBuffer(), cf: get ? { cacheTtl: 30, cacheEverything: true } : undefined });
    const o = new Headers({ 'content-type': r.headers.get('content-type') || 'application/json', 'cache-control': 'no-store' });
    const cr = r.headers.get('content-range'); if (cr) o.set('content-range', cr);
    return new Response(r.body, { status: r.status, headers: o });
  } catch (e) { return new Response('Upstream error', { status: 502 }); }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/cdn-cgi/image/') && (request.method === 'GET' || request.method === 'HEAD')) return resized(request, url);
    if (url.pathname.startsWith('/sb/')) return sb(request, url);
    if (url.pathname === '/api/postex') return handlePostex(request, env);
    if (url.pathname === '/feed.tsv' || url.pathname === '/feed.csv') return handleFeed(request);
    if (url.pathname === '/sitemap.xml') return sitemap();
    return handle({ request, env, next: () => env.ASSETS.fetch(request) });
  },
  async scheduled(event, env, ctx) {
    ctx.waitUntil(scheduledSync(env).catch(() => {}));
  },
};
