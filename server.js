// ALI STORE - WhatsApp Bot Server (Cloud API, QR ki zaroorat nahi)
// Commands: .menu .price .stock .badge .orders .deliver .help
require("dotenv").config();
const express = require("express");
const admin = require("firebase-admin");

const app = express();
app.use(express.json());

// ---------- Firebase Admin ----------
let db = null;
try {
  let cred;
  if (process.env.FIREBASE_CONFIG) {
    cred = admin.credential.cert(JSON.parse(process.env.FIREBASE_CONFIG));
  }
  admin.initializeApp({
    credential: cred,
    databaseURL: process.env.FIREBASE_DATABASE_URL || "https://add-36b46-default-rtdb.firebaseio.com",
  });
  db = admin.database();
  console.log("Firebase connected: add-36b46");
} catch (e) { console.error("Firebase init error:", e.message); }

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
  if (!r.ok) console.error("WhatsApp send error:", j);
  return j;
}

// ---------- Data helpers (RTDB) ----------
// Products: ali_store_products/{id} = {name, price, stock, badge}
// Orders:   ali_store_orders/{id} = {customer, phone, product, status, total}
// Chats:    ali_store_chats/{uid}/messages , ali_store_convs/{uid}
async function getAll(path) {
  if (!db) return {};
  const s = await db.ref(path).once("value");
  return s.val() || {};
}
async function handleCommand(from, text) {
  const parts = text.trim().split(/\s+/);
  const cmd = (parts[0] || "").toLowerCase();

  if (cmd === ".menu" || cmd === ".help") {
    const products = await getAll("ali_store_products");
    const list = Object.entries(products);
    if (!list.length) return sendWA(from, "ALI STORE\nAbhi koi product list nahi hai. Admin panel se product add karein.");
    let msg = "*ALI STORE - Product Menu*\n\n";
    list.forEach(([id, p], i) => { msg += `${i+1}. *${p.name||id}* - Rs ${p.price||"-"} ${p.badge?`[${p.badge}]`:""} (Stock: ${p.stock??"-"})\n`; });
    msg += "\nCommands:\n.price <id> <newPrice>\n.stock <id> <qty>\n.badge <id> <text>\n.orders\n.deliver <orderId>";
    return sendWA(from, msg);
  }
  // Admin-only commands
  const isAdmin = ADMIN_WA && from === ADMIN_WA;
  if (!isAdmin && [".price",".stock",".badge",".orders",".deliver"].includes(cmd)) {
    return sendWA(from, "Ye command sirf admin ke liye hai.");
  }
  if (cmd === ".price" && parts[2]) {
    await db.ref(`ali_store_products/${parts[1]}`).update({ price: Number(parts[2]) });
    return sendWA(from, `Price update ho gaya: ${parts[1]} = Rs ${parts[2]}`);
  }
  if (cmd === ".stock" && parts[2]) {
    await db.ref(`ali_store_products/${parts[1]}`).update({ stock: Number(parts[2]) });
    return sendWA(from, `Stock update ho gaya: ${parts[1]} = ${parts[2]}`);
  }
  if (cmd === ".badge" && parts[2]) {
    await db.ref(`ali_store_products/${parts[1]}`).update({ badge: parts.slice(2).join(" ") });
    return sendWA(from, `Badge update ho gaya: ${parts[1]}`);
  }
  if (cmd === ".orders") {
    const orders = await getAll("ali_store_orders");
    const list = Object.entries(orders).slice(-10);
    if (!list.length) return sendWA(from, "Koi order nahi mila.");
    let msg = "*Latest Orders*\n\n";
    list.forEach(([id,o])=>{ msg+=`${id}: ${o.product||""} - ${o.status||"Pending"} - Rs ${o.total||""}\n`; });
    return sendWA(from, msg);
  }
  if (cmd === ".deliver" && parts[1]) {
    await db.ref(`ali_store_orders/${parts[1]}`).update({ status: "Delivered", deliveredAt: Date.now() });
    return sendWA(from, `Order ${parts[1]} Delivered mark ho gaya.`);
  }
  // Normal customer message -> inbox sync
  if (db) {
    const convRef = db.ref(`ali_store_convs/${from}`);
    await convRef.update({ phone: from, lastMessage: text, updatedAt: Date.now(), unread: true, status: "Open" });
    await db.ref(`ali_store_chats/${from}/messages`).push({ from: "customer", text, ts: Date.now(), via: "whatsapp" });
  }
  return sendWA(from, "Shukriya! Aapka message ALI STORE inbox mein mil gaya hai. Team jald reply karegi.\nProduct list ke liye .menu likhein.");
}

// New order notification (store is endpoint ko call kare / RTDB listener)
async function notifyAdminNewOrder(orderId, order) {
  if (!ADMIN_WA) return;
  await sendWA(ADMIN_WA, `*New Order - ALI STORE*\nID: ${orderId}\nProduct: ${order.product||""}\nTotal: Rs ${order.total||""}\nCustomer: ${order.customer||""} ${order.phone||""}`);
}
if (db) {
  db.ref("ali_store_orders").on("child_added", async (snap) => {
    const o = snap.val(); if (o && o._notified) return;
    // Sirf naye orders (pichle 2 min) notify karo, purane skip
    if (o && o.createdAt && Date.now() - o.createdAt < 120000) {
      await notifyAdminNewOrder(snap.key, o);
      await snap.ref.update({ _notified: true });
    }
  });
}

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
    const msg = req.body?.entry?.[0]?.changes?.[0]?.value?.messages?.[0];
    if (!msg) return;
    const from = msg.from;
    const text = msg.type==="text" ? msg.text.body : "";
    if (text) await handleCommand(from, text);
  } catch(e){ console.error("Webhook error:", e.message); }
});
// Manual notify endpoint (optional)
app.post("/notify-order", async (req,res)=>{
  await notifyAdminNewOrder(req.body.id||"manual", req.body||{});
  res.json({ok:true});
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, ()=>console.log(`ALI STORE Bot listening on ${PORT}`));
module.exports = app;
