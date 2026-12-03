// ALI STORE - WhatsApp Bot Server (Cloud API, QR ki zaroorat nahi)
// Commands: .menu .price .stock .badge .orders .deliver .help
// NOTE: Firebase Admin credential (FIREBASE_CONFIG) is optional now.
// Agar credential nahi hai to bot Realtime Database ko public REST API
// se padhta hai (allakka RTDB test-mode rules) — .menu is ke baghair
// bhi kaam karta hai.
require("dotenv").config();
const express = require("express");
let admin = null;
try { admin = require("firebase-admin"); } catch (e) { console.log("firebase-admin not installed, REST mode"); }

const app = express();
app.use(express.json());

// ---------- Firebase ----------
const DB_URL = (process.env.FIREBASE_DATABASE_URL || "https://allakka-default-rtdb.firebaseio.com").replace(/\/$/, "");
let db = null;
try {
  if (admin && process.env.FIREBASE_CONFIG) {
    admin.initializeApp({
      credential: admin.credential.cert(JSON.parse(process.env.FIREBASE_CONFIG)),
      databaseURL: DB_URL,
    });
    db = admin.database();
    console.log("Firebase connected (Admin SDK): allakka");
  } else {
    console.log("Firebase Admin credential not set — using RTDB REST mode:", DB_URL);
  }
} catch (e) { console.error("Firebase init error:", e.message); }

// ---------- Data helpers (RTDB via Admin SDK, ya REST fallback) ----------
async function restGet(path) {
  try {
    const r = await fetch(`${DB_URL}/${path}.json`);
    if (!r.ok) { console.error("RTDB REST read failed:", path, r.status); return {}; }
    return (await r.json()) || {};
  } catch (e) { console.error("RTDB REST read error:", e.message); return {}; }
}
async function restPatch(path, data) {
  try {
    const r = await fetch(`${DB_URL}/${path}.json`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) });
    if (!r.ok) console.error("RTDB REST write failed:", path, r.status);
    return r.ok;
  } catch (e) { console.error("RTDB REST write error:", e.message); return false; }
}
async function getAll(path) {
  if (db) { const s = await db.ref(path).once("value"); return s.val() || {}; }
  return restGet(path);
}
async function dbUpdate(path, data) {
  if (db) { await db.ref(path).update(data); return; }
  await restPatch(path, data);
}
async function dbPush(path, data) {
  if (db) { await db.ref(path).push(data); return; }
  await restPatch(path, { [Date.now()]: data });
}

const TOKEN = process.env.WHATSAPP_TOKEN;
const PHONE_ID = process.env.PHONE_NUMBER_ID;
const VERIFY = process.env.VERIFY_TOKEN || "ali-store-verify-2026";
const ADMIN_WA = process.env.ADMIN_WHATSAPP || "";
const API = `https://graph.facebook.com/v21.0/${PHONE_ID}/messages`;

async function sendWA(to, text) {
  const r = await fetch(API, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify({ messaging_product: "whatsapp", to, type: "text", text: { body: text } }),
  });
  const j = await r.json();
  if (!r.ok) console.error("WhatsApp send error:", JSON.stringify(j));
  else console.log("WhatsApp send OK to", to);
  return j;
}

async function handleCommand(from, text) {
  // ". menu" (dot-space) ko bhi ".menu" samjho
  text = text.trim().replace(/^\.\s+/, ".");
  const parts = text.split(/\s+/);
  const cmd = (parts[0] || "").toLowerCase();

  if (cmd === ".menu" || cmd === ".help") {
    const products = await getAll("ali_store_products");
    // RTDB returns products as a 1-based array with index 0 = null — skip nulls
    const list = Object.entries(products).filter(([, p]) => p && p.name);
    if (!list.length) return sendWA(from, "ALI STORE\nAbhi koi product list nahi hai. Admin panel se product add karein.");
    // WhatsApp text limit is 4096 chars — send 15 products per message
    const page = Math.max(1, parseInt(parts[1] || "1", 10) || 1);
    const perPage = 15;
    const totalPages = Math.ceil(list.length / perPage);
    const slice = list.slice((page - 1) * perPage, page * perPage);
    if (!slice.length) return sendWA(from, `Page ${page} nahi hai. Total ${totalPages} pages hain.`);
    let msg = `*ALI STORE - Product Menu (Page ${page}/${totalPages})*\n\n`;
    slice.forEach(([id, p], i) => { msg += `${(page - 1) * perPage + i + 1}. *${p.name}* - Rs ${p.price || "-"} ${p.badge ? `[${p.badge}]` : ""} (Stock: ${p.stock ?? "-"})\n`; });
    if (page < totalPages) msg += `\nAgle page ke liye: .menu ${page + 1}`;
    msg += "\n\nCommands:\n.price <id> <newPrice>\n.stock <id> <qty>\n.badge <id> <text>\n.orders\n.deliver <orderId>\n.approve <orderId>\n.reject <orderId>\n.reply <phone> <message>";
    return sendWA(from, msg);
  }
  const isAdmin = ADMIN_WA && from === ADMIN_WA;
  if (!isAdmin && [".price",".stock",".badge",".orders",".deliver",".approve",".reject",".reply"].includes(cmd)) {
    return sendWA(from, "Ye command sirf admin ke liye hai.");
  }
  if (cmd === ".price" && parts[2]) {
    await dbUpdate(`ali_store_products/${parts[1]}`, { price: Number(parts[2]) });
    return sendWA(from, `Price update ho gaya: ${parts[1]} = Rs ${parts[2]}`);
  }
  if (cmd === ".stock" && parts[2]) {
    await dbUpdate(`ali_store_products/${parts[1]}`, { stock: Number(parts[2]) });
    return sendWA(from, `Stock update ho gaya: ${parts[1]} = ${parts[2]}`);
  }
  if (cmd === ".badge" && parts[2]) {
    await dbUpdate(`ali_store_products/${parts[1]}`, { badge: parts.slice(2).join(" ") });
    return sendWA(from, `Badge update ho gaya: ${parts[1]}`);
  }
  if (cmd === ".orders") {
    const orders = await getAll("ali_store_orders");
    const list = Object.entries(orders).filter(([, o]) => o).slice(-10);
    if (!list.length) return sendWA(from, "Koi order nahi mila.");
    let msg = "*Latest Orders*\n\n";
    list.forEach(([id,o])=>{ msg+=`${id}: ${o.product||""} - ${o.status||"Pending"} - Rs ${o.total||""}\n`; });
    return sendWA(from, msg);
  }
  if (cmd === ".deliver" && parts[1]) {
    await dbUpdate(`ali_store_orders/${parts[1]}`, { status: "Delivered", deliveredAt: Date.now() });
    return sendWA(from, `Order ${parts[1]} Delivered mark ho gaya.`);
  }
  // Admin approve / reject: .approve <orderId> / .reject <orderId>
  if ((cmd === ".approve" || cmd === ".reject") && parts[1]) {
    const status = cmd === ".approve" ? "Approved" : "Rejected";
    await dbUpdate(`ali_store_orders/${parts[1]}`, { status, updatedAt: Date.now() });
    return sendWA(from, `Order ${parts[1]} ${status} ho gaya.`);
  }
  // Admin reply to a customer: .reply <phone> <message>
  if (cmd === ".reply" && parts[2]) {
    const to = parts[1];
    const msg = parts.slice(2).join(" ");
    await sendWA(to, msg);
    await dbPush(`ali_store_chats/${to}/messages`, { from: "admin", text: msg, ts: Date.now(), via: "whatsapp" });
    return sendWA(from, `Reply bhej diya: ${to}`);
  }
  await dbUpdate(`ali_store_convs/${from}`, { phone: from, lastMessage: text, updatedAt: Date.now(), unread: true, status: "Open" });
  await dbPush(`ali_store_chats/${from}/messages`, { from: "customer", text, ts: Date.now(), via: "whatsapp" });
  // Customer ki har request admin ko WhatsApp par forward karo
  if (ADMIN_WA && from !== ADMIN_WA) {
    await sendWA(ADMIN_WA, `*New Request - ALI STORE*\nFrom: ${from}\nMessage: ${text}\n\nReply ke liye: .reply ${from} <apna message>\nApprove: .approve <orderId> | Reject: .reject <orderId>`);
  }
  return sendWA(from, "Shukriya! Aapka message ALI STORE inbox mein mil gaya hai. Team jald reply karegi.\nProduct list ke liye .menu likhein.");
}

async function notifyAdminNewOrder(orderId, order) {
  if (!ADMIN_WA) return;
  const items = Array.isArray(order.items) ? order.items.map(i => i?.name).filter(Boolean).join(", ") : (order.product || "");
  await sendWA(ADMIN_WA, `*New Order - ALI STORE*\nID: ${orderId}\nProduct: ${items}\nTotal: Rs ${order.total || ""}\nCustomer: ${order.name || order.customer || ""} ${order.phone || ""}\nStatus: ${order.status || order.flow || "Pending"}`);
}

// ---------- Order watcher ----------
// Storefront /notify-order call nahi karta, is liye bot khud har 30s
// ali_store_orders check karta hai aur naye order par admin ko WhatsApp
// par inform karta hai. Boot par maujooda orders ko "seen" mark karta
// hai taaki purane orders ki dobara notification na aaye.
const seenOrders = new Set();
let watcherStarted = false;
async function pollOrdersOnce() {
  try {
    const orders = await getAll("ali_store_orders");
    const list = Object.entries(orders || {}).filter(([, o]) => o);
    for (const [id, o] of list) {
      if (seenOrders.has(id)) continue;
      seenOrders.add(id);
      if (!watcherStarted) continue; // boot-time backlog ko notify mat karo
      console.log("ORDER WATCHER: new order", id);
      await notifyAdminNewOrder(id, o);
    }
    watcherStarted = true;
  } catch (e) { console.error("Order watcher error:", e.message); }
}
setInterval(pollOrdersOnce, 30000);
pollOrdersOnce();

// ---------- Routes ----------
app.get("/", (req,res)=>res.send("ALI STORE WhatsApp Bot Server is running"));
app.get("/webhook", (req,res)=>{
  const mode=req.query["hub.mode"], tok=req.query["hub.verify_token"], chal=req.query["hub.challenge"];
  if (mode==="subscribe" && tok===VERIFY) return res.status(200).send(chal);
  return res.sendStatus(403);
});
app.post("/webhook", async (req,res)=>{
  res.sendStatus(200);
  try {
    const value = req.body?.entry?.[0]?.changes?.[0]?.value;
    const msg = value?.messages?.[0];
    console.log("WEBHOOK HIT:", JSON.stringify({ from: msg?.from, type: msg?.type, text: msg?.type==="text" ? msg.text.body : "", ts: new Date().toISOString() }));
    if (!msg) { console.log("WEBHOOK: no message in payload"); return; }
    const from = msg.from;
    const text = msg.type==="text" ? msg.text.body : "";
    if (text) await handleCommand(from, text);
  } catch(e){ console.error("Webhook error:", e.message); try { const f = req.body?.entry?.[0]?.changes?.[0]?.value?.messages?.[0]?.from; if (f) await sendWA(f, "ALI STORE bot ko ek error aaya — admin ko inform kar diya gaya hai. Dobara .menu likhein."); } catch(_){} }
});
app.post("/notify-order", async (req,res)=>{
  await notifyAdminNewOrder(req.body.id||"manual", req.body||{});
  res.json({ok:true});
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, ()=>console.log(`ALI STORE Bot listening on ${PORT}`));
module.exports = app;
