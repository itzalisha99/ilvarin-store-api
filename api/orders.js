import { Redis } from '@upstash/redis';

// Order inbox for the Ilvarin shop.
// - POST (public, no password — the shop page cannot hold the admin
//   password): saves one COD order. The shop fires this and never waits
//   on it, so a failure here can never block an order or WhatsApp.
// - GET ?password=... (admin only): lists orders, newest first.
// - POST { action: 'delete', id, password } (admin only): removes one order.
const KEY = 'ilvarin:orders';
const MAX_ORDERS = 500;
const MAX_ITEMS = 50;

function cleanStr(v, max) {
  if (typeof v !== 'string') return '';
  const s = v.trim();
  return s.length > max ? s.slice(0, max) : s;
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.status(200).end();

  let body = req.body;
  if (typeof body === 'string') {
    try {
      body = JSON.parse(body);
    } catch {
      return res.status(400).json({ error: 'bad json' });
    }
  }
  body = body || {};

  const adminPassword = process.env.ADMIN_PASSWORD;

  // Admin: list orders, newest first.
  if (req.method === 'GET') {
    if (!adminPassword) return res.status(500).json({ error: 'admin password not set' });
    if (req.query.password !== adminPassword) return res.status(401).json({ error: 'wrong password' });
    try {
      const redis = Redis.fromEnv();
      const orders = (await redis.lrange(KEY, 0, MAX_ORDERS - 1)) || [];
      return res.status(200).json({ orders });
    } catch (e) {
      return res.status(500).json({ error: 'could not load' });
    }
  }

  if (req.method !== 'POST') return res.status(405).json({ error: 'method not allowed' });

  // Admin: delete one order by its id.
  if (body.action === 'delete') {
    if (!adminPassword) return res.status(500).json({ error: 'admin password not set' });
    if (body.password !== adminPassword) return res.status(401).json({ error: 'wrong password' });
    const id = cleanStr(body.id, 64);
    if (!id) return res.status(400).json({ error: 'missing id' });
    try {
      const redis = Redis.fromEnv();
      const orders = (await redis.lrange(KEY, 0, -1)) || [];
      const kept = orders.filter((o) => o && o.id !== id);
      await redis.del(KEY);
      if (kept.length) await redis.rpush(KEY, ...kept);
      return res.status(200).json({ ok: true, removed: orders.length - kept.length });
    } catch (e) {
      return res.status(500).json({ error: 'could not delete' });
    }
  }

  // Shop: save a new COD order.
  const items = (Array.isArray(body.items) ? body.items : [])
    .slice(0, MAX_ITEMS)
    .map((it) => ({
      name: cleanStr(it && it.name, 120),
      price: Number(it && it.price) || 0,
      qty: Math.max(1, Math.min(99, Number(it && it.qty) || 1)),
    }))
    .filter((it) => it.name);
  const order = {
    id: 'ord-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8),
    orderNo: cleanStr(body.orderNo, 20),
    items,
    total: Number(body.total) || 0,
    name: cleanStr(body.name, 80),
    phone: cleanStr(body.phone, 30),
    address: cleanStr(body.address, 200),
    zone: cleanStr(body.zone, 30),
    time: cleanStr(body.time, 40) || new Date().toISOString(),
  };
  if (!order.orderNo || !items.length || !order.name || !order.phone) {
    return res.status(400).json({ error: 'missing order fields' });
  }
  try {
    const redis = Redis.fromEnv();
    await redis.lpush(KEY, order);
    await redis.ltrim(KEY, 0, MAX_ORDERS - 1);
    return res.status(200).json({ ok: true, id: order.id });
  } catch (e) {
    return res.status(500).json({ error: 'could not save' });
  }
}
