'use strict';
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const { Pool } = require('pg');

const required = ['DATABASE_URL','ADMIN_USERNAME','ADMIN_PASSWORD','JWT_SECRET','CORS_ORIGIN'];
const missing = required.filter(k => !process.env[k]);
if (missing.length) {
  console.error('Faltan variables de entorno obligatorias:', missing.join(', '));
  process.exit(1);
}
const app = express();
const pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: process.env.DATABASE_SSL === 'false' ? false : { rejectUnauthorized: false } });
const PORT = process.env.PORT || 10000;
const ORIGINS = process.env.CORS_ORIGIN.split(',').map(x => x.trim()).filter(Boolean);
const WHATSAPP_NUMBER = '59178068625';
const CATALOG = {
  'java-500': { productId: 'java', name: 'Java', presentation: '½ kilo', price: 120 },
  'java-1000': { productId: 'java', name: 'Java', presentation: '1 kilo', price: 210 },
  'geisha-500': { productId: 'geisha', name: 'Geisha', presentation: '½ kilo', price: 110 },
  'geisha-1000': { productId: 'geisha', name: 'Geisha', presentation: '1 kilo', price: 200 },
  'blend-1000': { productId: 'blend', name: 'Blend', presentation: '1 kilo', price: 160 }
};
app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));
app.use(cors({ origin(origin, cb) { if (!origin || ORIGINS.includes('*') || ORIGINS.includes(origin)) return cb(null, true); return cb(new Error('Origen no autorizado por CORS')); } }));
app.use(express.json({ limit: '40kb' }));
app.use('/api/auth/login', rateLimit({ windowMs: 15 * 60 * 1000, limit: 10, standardHeaders: true, legacyHeaders: false }));

function auth(req,res,next) {
  const h = req.headers.authorization || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : '';
  if (!token) return res.status(401).json({ error: 'Inicia sesión para continuar.' });
  try { req.admin = jwt.verify(token, process.env.JWT_SECRET); next(); }
  catch { return res.status(401).json({ error: 'Sesión vencida. Vuelve a iniciar sesión.' }); }
}
function phoneClean(v) { return String(v || '').replace(/[\s()+.-]/g,''); }
function validPhone(v) { const p=phoneClean(v); return /^\d{7,15}$/.test(p); }
function money(v) { return Number(Number(v).toFixed(2)); }

app.get('/api/health', async (_req,res) => {
  try { await pool.query('SELECT 1'); res.json({ ok:true, service:'Moon Coffee API', database:'connected' }); }
  catch(e) { res.status(503).json({ ok:false, error:'No se pudo conectar con la base de datos.' }); }
});

app.post('/api/orders', async (req,res) => {
  const name = String(req.body?.name || '').trim();
  const phone = String(req.body?.phone || '').trim();
  const items = req.body?.items;
  if (name.length < 2 || name.length > 120) return res.status(400).json({ error:'Escribe un nombre válido.' });
  if (!validPhone(phone)) return res.status(400).json({ error:'Escribe un número de celular válido.' });
  if (!Array.isArray(items) || items.length < 1 || items.length > 20) return res.status(400).json({ error:'El carrito no es válido.' });
  const normalized=[];
  for (const item of items) {
    const code = `${String(item.productId || '')}-${String(item.size || '')}`;
    const product=CATALOG[code]; const qty=Number(item.qty);
    if (!product || !Number.isInteger(qty) || qty < 1 || qty > 50) return res.status(400).json({ error:'Uno de los productos o cantidades no es válido.' });
    normalized.push({ code, ...product, qty, subtotal: money(product.price*qty) });
  }
  const total=money(normalized.reduce((s,x)=>s+x.subtotal,0));
  const client=await pool.connect();
  try {
    await client.query('BEGIN');
    const normalizedPhone=phoneClean(phone);
    const customer=await client.query(`INSERT INTO clientes(nombre,celular) VALUES($1,$2) ON CONFLICT(celular) DO UPDATE SET nombre=EXCLUDED.nombre RETURNING id`,[name,normalizedPhone]);
    const orderCode='MC-'+Date.now().toString(36).toUpperCase()+'-'+Math.random().toString(36).slice(2,5).toUpperCase();
    const order=await client.query(`INSERT INTO pedidos(codigo,cliente_id,total) VALUES($1,$2,$3) RETURNING id,codigo,total,estado,fecha`,[orderCode,customer.rows[0].id,total]);
    for (const item of normalized) {
      const product=await client.query('SELECT id FROM productos WHERE codigo=$1',[item.code]);
      await client.query(`INSERT INTO detalle_pedidos(pedido_id,producto_id,cantidad,precio_unitario,subtotal) VALUES($1,$2,$3,$4,$5)`,[order.rows[0].id,product.rows[0].id,item.qty,item.price,item.subtotal]);
    }
    await client.query('COMMIT');
    const lines=normalized.map(x=>`• ${x.name} — ${x.presentation} × ${x.qty} = Bs ${x.subtotal.toFixed(2)} (unitario: Bs ${x.price.toFixed(2)})`);
    const message=['Hola, Moon Coffee. Quisiera realizar el siguiente pedido.','',`Nombre: ${name}`,`Mi WhatsApp: ${phone}`,`Pedido: ${order.rows[0].codigo}`,'',...lines,'',`TOTAL: Bs ${total.toFixed(2)}`,'','Quedo atento/a para coordinar el pedido. ¡Gracias!'].join('\n');
    res.status(201).json({ ok:true, orderId:order.rows[0].id, orderCode:order.rows[0].codigo, total, whatsappUrl:`https://wa.me/${WHATSAPP_NUMBER}?text=${encodeURIComponent(message)}` });
  } catch(e) {
    await client.query('ROLLBACK'); console.error('Error creando pedido:',e);
    res.status(500).json({ error:'No se pudo guardar el pedido. Intenta nuevamente o contacta a Moon Coffee.' });
  } finally { client.release(); }
});

app.post('/api/auth/login', async (req,res) => {
  const username=String(req.body?.username||''); const password=String(req.body?.password||'');
  const userOk = username === process.env.ADMIN_USERNAME;
  const passOk = password === process.env.ADMIN_PASSWORD;
  if (!userOk || !passOk) return res.status(401).json({ error:'Usuario o contraseña incorrectos.' });
  const token=jwt.sign({ sub:username, role:'admin' },process.env.JWT_SECRET,{ expiresIn:'8h' });
  res.json({ token, username });
});

app.get('/api/admin/summary',auth,async(_req,res)=>{
  try {
    const [orders,clients,products,pending]=await Promise.all([
      pool.query('SELECT COUNT(*)::int AS count, COALESCE(SUM(total),0)::numeric(12,2) AS total FROM pedidos WHERE estado <> $1',['Cancelado']),
      pool.query('SELECT COUNT(*)::int AS count FROM clientes'),
      pool.query('SELECT COUNT(*)::int AS count FROM productos WHERE activo=true'),
      pool.query("SELECT COUNT(*)::int AS count FROM pedidos WHERE estado='Pendiente de confirmación'")
    ]);
    res.json({ orders:orders.rows[0], clients:clients.rows[0], products:products.rows[0], pending:pending.rows[0] });
  } catch(e) { console.error(e); res.status(500).json({error:'No se pudo cargar el resumen.'}); }
});
app.get('/api/admin/orders',auth,async(_req,res)=>{
  try {
    const q=await pool.query(`SELECT p.id,p.codigo,p.fecha,p.estado,p.total,c.nombre,c.celular,
      COALESCE((SELECT SUM(pg.monto) FROM pagos pg WHERE pg.pedido_id=p.id),0)::numeric(12,2) AS pagado,
      COALESCE((SELECT json_agg(json_build_object('producto',pr.nombre,'presentacion',pr.presentacion,'cantidad',d.cantidad,'precio',d.precio_unitario,'subtotal',d.subtotal) ORDER BY d.id) FROM detalle_pedidos d JOIN productos pr ON pr.id=d.producto_id WHERE d.pedido_id=p.id),'[]'::json) AS items
      FROM pedidos p JOIN clientes c ON c.id=p.cliente_id ORDER BY p.fecha DESC LIMIT 250`);
    res.json(q.rows);
  } catch(e) { console.error(e); res.status(500).json({error:'No se pudieron cargar los pedidos.'}); }
});
app.patch('/api/admin/orders/:id/status',auth,async(req,res)=>{
  const allowed=['Pendiente de confirmación','Confirmado','En preparación','Entregado','Cancelado'];
  if (!allowed.includes(req.body?.status)) return res.status(400).json({error:'Estado no válido.'});
  try { const q=await pool.query('UPDATE pedidos SET estado=$1 WHERE id=$2 RETURNING id,estado',[req.body.status,req.params.id]); if(!q.rowCount)return res.status(404).json({error:'Pedido no encontrado.'}); res.json(q.rows[0]); }
  catch(e){console.error(e);res.status(500).json({error:'No se pudo actualizar el estado.'});}
});
app.get('/api/admin/clients',auth,async(_req,res)=>{
  try { const q=await pool.query(`SELECT c.id,c.nombre,c.celular,c.creado_en,COUNT(p.id)::int AS pedidos,COALESCE(SUM(p.total) FILTER (WHERE p.estado <> 'Cancelado'),0)::numeric(12,2) AS total_comprado FROM clientes c LEFT JOIN pedidos p ON p.cliente_id=c.id GROUP BY c.id ORDER BY c.creado_en DESC LIMIT 500`);res.json(q.rows); }
  catch(e){console.error(e);res.status(500).json({error:'No se pudieron cargar los clientes.'});}
});
app.get('/api/admin/products',auth,async(_req,res)=>{
  try { const q=await pool.query(`SELECT p.id,p.codigo,p.nombre,p.presentacion,p.precio,p.activo,COALESCE(i.cantidad_disponible,0)::int AS stock FROM productos p LEFT JOIN inventario i ON i.producto_id=p.id ORDER BY p.nombre,p.id`);res.json(q.rows); }
  catch(e){console.error(e);res.status(500).json({error:'No se pudieron cargar los productos.'});}
});
app.patch('/api/admin/products/:id',auth,async(req,res)=>{
  const stock=Number(req.body?.stock);
  if(!Number.isInteger(stock)||stock<0||stock>100000)return res.status(400).json({error:'Cantidad de inventario no válida.'});
  try { const p=await pool.query(`INSERT INTO inventario(producto_id,cantidad_disponible,actualizado_en) VALUES($1,$2,NOW()) ON CONFLICT(producto_id) DO UPDATE SET cantidad_disponible=EXCLUDED.cantidad_disponible,actualizado_en=NOW() RETURNING producto_id`,[req.params.id,stock]);res.json({ok:true}); }
  catch(e){console.error(e);res.status(500).json({error:'No se pudo actualizar el inventario.'});}
});
app.post('/api/admin/orders/:id/payments',auth,async(req,res)=>{
  const amount=Number(req.body?.amount);const method=String(req.body?.method||'QR');const type=String(req.body?.type||'Anticipo');
  if(!Number.isFinite(amount)||amount<=0||amount>100000||!['QR','Efectivo','Transferencia','Otro'].includes(method)||!['Anticipo','Saldo','Pago total'].includes(type))return res.status(400).json({error:'Datos de pago no válidos.'});
  try { const order=await pool.query('SELECT id,total FROM pedidos WHERE id=$1',[req.params.id]);if(!order.rowCount)return res.status(404).json({error:'Pedido no encontrado.'});const paid=await pool.query('SELECT COALESCE(SUM(monto),0) AS total FROM pagos WHERE pedido_id=$1',[req.params.id]);if(Number(paid.rows[0].total)+amount>Number(order.rows[0].total)+0.001)return res.status(400).json({error:'El pago supera el saldo pendiente.'});const p=await pool.query('INSERT INTO pagos(pedido_id,monto,metodo,tipo) VALUES($1,$2,$3,$4) RETURNING *',[req.params.id,amount,method,type]);res.status(201).json(p.rows[0]); }
  catch(e){console.error(e);res.status(500).json({error:'No se pudo registrar el pago.'});}
});
app.get('/api/admin/payments',auth,async(_req,res)=>{
  try { const q=await pool.query(`SELECT pg.id,pg.fecha,pg.monto,pg.metodo,pg.tipo,p.codigo,c.nombre FROM pagos pg JOIN pedidos p ON p.id=pg.pedido_id JOIN clientes c ON c.id=p.cliente_id ORDER BY pg.fecha DESC LIMIT 300`);res.json(q.rows); }
  catch(e){console.error(e);res.status(500).json({error:'No se pudieron cargar los pagos.'});}
});

app.use((err,_req,res,_next)=>{console.error(err.message);res.status(403).json({error:'Solicitud no autorizada.'});});
app.listen(PORT,()=>console.log(`Moon Coffee API escuchando en ${PORT}`));
