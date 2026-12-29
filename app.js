/* ที่จอดรถ — ระบบลงข้อมูลที่จอดรถของแผนก ITC2
   - ล็อกอินด้วย Google และใช้ได้เฉพาะอีเมลที่ผู้ดูแลเพิ่มไว้ (ตรวจซ้ำที่ Firestore Rules)
   - ข้อมูลอยู่ใน Firestore คอลเลกชัน "parkings" (รูปแบบเดิม ใช้ข้อมูลเก่าต่อได้) 1 เอกสาร = 1 รายการ, docKind = zone/perm/temp/trash
   - กันจองชนกันระหว่างเครื่องด้วยเอกสารดัชนีในคอลเลกชัน "locks" + transaction
   - เปิดด้วย ?demo=1 เพื่อทดลองโดยไม่เชื่อม Firebase (ข้อมูลอยู่ในเบราว์เซอร์นี้เท่านั้น) */
(() => {
'use strict';

/* ================= ค่าตั้งต้น ================= */
const firebaseConfig = {
  apiKey: 'AIzaSyBSvbyVhHqv9JWMO36W6L6LW90rYD6dS-I',
  authDomain: 'itc2-parking-system-95410.firebaseapp.com',
  projectId: 'itc2-parking-system-95410',
  storageBucket: 'itc2-parking-system-95410.firebasestorage.app',
  messagingSenderId: '474830614487',
  appId: '1:474830614487:web:7bf95e21dacc958a15a592'
};
const TZ = 'Asia/Bangkok', COLL = 'parkings', LOCKS = 'locks', TRASH_MS = 30 * 864e5, DEMO_KEY = new URLSearchParams(location.search).has('demo') ? 'parking_demo_v4' : 'parking_local_v1';
const FREE_ZONES = ['หน้าตึก 2.2', 'โรงไฟฟ้า'];
const PERM_ZONES = ['pilot plant', 'บ่อบำบัดน้ำเสีย'];
const EXEC_KIND = 'ผู้บริหาร';   // ประเภทผู้จอดเพิ่มเติม (เปลี่ยนชื่อได้ที่นี่ที่เดียว)
const STAFF_KIND = 'พนักงานบริษัท';
const KINDS = ['Supplier', 'ผู้ติดต่อภายนอก', 'ผู้สมัครงาน', 'ลูกค้า', STAFF_KIND, EXEC_KIND];
const VIP_KIND = 'ลูกค้า VIP';
const VIP_OK = [VIP_KIND, EXEC_KIND];   // ช่อง VIP รับ ลูกค้า VIP และผู้บริหาร
const PLATE_WAIT = 'รอระบุทะเบียน';
const TAG_TXT = { vip: 'ลูกค้า VIP', exec: 'ผู้บริหาร' };
const COMPANY_MAP = 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent('บริษัท ไอ-เทล คอร์ปอเรชั่น จำกัด (มหาชน) สมุทรสาคร');
const ST_TXT = { now: 'กำลังจอด', today: 'จะเข้าวันนี้', upcoming: 'จองล่วงหน้า', expired: 'สิ้นสุดแล้ว', cancelled: 'ยกเลิก' };
const DEMO = new URLSearchParams(location.search).has('demo');
/* ผู้ดูแลหลัก: เป็นผู้ดูแลระบบเสมอ (แม้ config/access ว่างหรือถูกลบ) และนำออกจากระบบไม่ได้
   ต้องตรงกับค่าในไฟล์ firestore.rules */
const OWNER = 'paphatsara.srirawan@thaiunion.com';
/* โหมดฉุกเฉินไม่ต้องล็อกอิน: ใช้เฉพาะเมื่อเปิดลิงก์ต่อท้าย ?open=1 (ปกติปิด ต้องล็อกอินทุกครั้ง) */
const OPEN = new URLSearchParams(location.search).has('open');

/* ================= ตัวช่วย ================= */
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date());
const nowHM = () => new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date());
const toD = s => new Date(s + 'T12:00:00+07:00');
const addDays = (s, n) => { const d = toD(s); d.setUTCDate(d.getUTCDate() + n); return new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(d); };
const fD = new Intl.DateTimeFormat('th-TH', { timeZone: TZ, day: 'numeric', month: 'short', year: 'numeric' });
const fDS = new Intl.DateTimeFormat('th-TH', { timeZone: TZ, day: 'numeric', month: 'short' });
const fDL = new Intl.DateTimeFormat('th-TH', { timeZone: TZ, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
const fTs = new Intl.DateTimeFormat('th-TH', { timeZone: TZ, day: 'numeric', month: 'short', year: '2-digit', hour: '2-digit', minute: '2-digit' });
const fmtDate = s => s ? fD.format(toD(s)) : '';
const fmtTs = ms => ms ? fTs.format(new Date(ms)) : '—';
const hm2m = s => { const [h, m] = String(s || '0:0').split(':').map(Number); return h * 60 + m; };
const m2hm = m => { m = Math.max(0, Math.min(1439, Math.round(m))); return String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0'); };
const normSlot = s => String(s ?? '').trim().toLowerCase();
const normPlate = p => String(p || '').replace(/[\s\-.]/g, '').toUpperCase();
/* ทะเบียนหลายคัน: คั่นด้วย , หรือเว้นวรรค เช่น "ฎณ9050 2ขก5950 8ขง92" → "ฎณ9050, 2ขก5950, 8ขง92" */
function fmtPlates(v) {
  const t = String(v || '').trim().replace(/\s+/g, ' '); if (!t) return '';
  let parts = /[,;\/\n]/.test(t) ? t.split(/[,;\/\n]+/) : (t.match(/\d?\s?[ก-ฮ]{1,3}\s?-?\s?\d{1,4}/g) || []);
  parts = parts.map(x => x.trim()).filter(Boolean);
  if (parts.length < 2 || normPlate(parts.join('')) !== normPlate(t.replace(/[,;\/\n]/g, ''))) return t;   // แยกไม่ครบ ใช้ตามที่พิมพ์
  return parts.join(', ');
}
const overlap = (a1, a2, b1, b2) => a1 < b2 && b1 < a2;
const safeUrl = u => /^https:\/\/(www\.)?(google\.[a-z.]+\/maps|maps\.google\.[a-z.]+|maps\.app\.goo\.gl|goo\.gl\/maps)/i.test(String(u || '')) ? String(u) : '';
const short = (s, n = 10) => { s = String(s || ''); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
/* ชื่อพนักงานช่องประจำ: ขึ้นต้นด้วย คุณ ให้สุภาพ (ถ้ามีคำนำหน้าอย่าง ดร. อยู่แล้วใช้ตามเดิม) */
const khun = n => !n || /^(คุณ|ดร\.|ผศ\.|รศ\.|ศ\.|Dr\.?|Mr\.?|Ms\.?|Mrs\.?)/i.test(n) ? n : (/^[A-Za-z]/.test(n) ? 'K.' + n : 'คุณ' + n);
const firstName = s => String(s || '').replace(/^(นาย|นางสาว|นาง|น\.ส\.|คุณ|mr\.?|mrs\.?|ms\.?|บจ\.|บมจ\.|หจก\.|บริษัท|ห้างหุ้นส่วนจำกัด)\s*/i, '').split(/\s+/)[0];
class UserErr extends Error {}

function parseSlots(text) {
  const out = [], seen = new Set();
  const add = l => { const k = normSlot(l); if (k && !seen.has(k)) { seen.add(k); out.push(String(l).trim()); } };
  String(text || '').split(/[,;\n]+/).map(x => x.trim()).filter(Boolean).forEach(tok => {
    const m = tok.match(/^([A-Za-z]*)(\d+)\s*[-–~]\s*\1?(\d+)$/);
    if (m) { let a = +m[2], b = +m[3]; if (a > b) [a, b] = [b, a]; if (b - a > 999) b = a + 999; for (let i = a; i <= b; i++) add(m[1] + i); } else add(tok);
  });
  return out.slice(0, 1000);
}
function slotsText(slots) {
  const out = []; let i = 0; const sp = v => { const m = String(v).match(/^([A-Za-z]*)(\d+)$/); return m ? [m[1], +m[2]] : null; };
  while (i < slots.length) {
    const a = sp(slots[i]);
    if (a) { let j = i; while (j + 1 < slots.length) { const b = sp(slots[j + 1]); if (b && b[0] === a[0] && b[1] === sp(slots[j])[1] + 1) j++; else break; }
      out.push(j > i + 1 ? `${slots[i]}-${slots[j]}` : j > i ? `${slots[i]}, ${slots[j]}` : slots[i]); i = j + 1; }
    else { out.push(slots[i]); i++; }
  }
  return out.join(', ');
}

/* ================= สถานะ ================= */
let docs = new Map();                 // id -> เอกสารดิบ (แหล่งข้อมูลจริง)
let db = { zones: [], permanent: [], temp: [], trash: [], checks: [], reg: [], queue: [], counts: [] };
let user = null, isAdmin = false, isGuard = false, access = { members: [], admins: [OWNER], guards: [], disabled: [], names: {} };
let perms = { member: {}, guard: {} };   // ตารางสิทธิ์ตามบทบาท (config/perms) ค่าที่ไม่ได้ตั้ง ใช้ค่าเริ่มต้นใน FEATURES
/* บัญชีผู้ใช้: ล็อกอินด้วยชื่อผู้ใช้ + รหัสผ่าน (Firebase Email/Password) ผู้ดูแลสร้างบัญชีให้ใน Firebase Console
   ชื่อผู้ใช้ที่ไม่มี @ จะถูกแปลงเป็น <ชื่อ>@parking.local ภายในระบบ (ไม่มีการส่งอีเมลจริง) */
const USER_DOMAIN = 'parking.local';
const toLogin = u => { u = String(u || '').trim().toLowerCase(); return u.includes('@') ? u : `${u}@${USER_DOMAIN}`; };
const shortId = em => { em = String(em || ''); return em.endsWith('@' + USER_DOMAIN) ? em.slice(0, -(USER_DOMAIN.length + 1)) : em; };
const ROLE_TXT = { admin: 'ผู้ดูแลระบบ', member: 'สมาชิก', guard: 'ผู้ตรวจ (รปภ.)' };
function readAccess(d) {
  d = d || {}; const admins = [...(d.admins || [])]; if (!admins.includes(OWNER)) admins.unshift(OWNER);
  const names = { ...(d.names || {}) }; if (!names[OWNER]) names[OWNER] = 'ภาพัชสรา ศรีระวัน (ผู้ดูแลหลัก)';
  return { members: (d.members || []).filter(e => e !== OWNER), admins, guards: (d.guards || []).filter(e => e !== OWNER), disabled: (d.disabled || []).filter(e => e !== OWNER), names };
}
const rawRole = em => { em = String(em || '').toLowerCase(); return access.admins.includes(em) ? 'admins' : access.members.includes(em) ? 'members' : access.guards.includes(em) ? 'guards' : ''; };
const niceName = em => { const l = String(em || '').split('@')[0], f = l.split(/[._+\-]/)[0] || l; return f ? f.charAt(0).toUpperCase() + f.slice(1).toLowerCase() : ''; };   // ชื่อหน้าสุดของอีเมล เช่น paphatsara.srirawan@… → Paphatsara
const isOwner = () => !!user && (user.email === OWNER || !fs);   // ผู้ดูแลหลักเท่านั้นที่จัดการผู้ใช้และสิทธิ์ได้ (โหมดสาธิต/ในเครื่องทำได้เอง)
/* ตารางสิทธิ์: m = ค่าเริ่มต้นของสมาชิก  gd = ค่าเริ่มต้นของ รปภ.  gOK = ให้ รปภ. มีสิทธิ์นี้ได้ (ถ้า 0 = ปิดตายสำหรับ รปภ.) ผู้ดูแลระบบมีทุกสิทธิ์เสมอ */
const FEATURES = [
  { g: 'การจองและตรวจเช็ค', k: 'temp.add', t: 'เพิ่มรถชั่วคราว / จองที่จอด', m: 1, gd: 1, gOK: 1 },
  { g: 'การจองและตรวจเช็ค', k: 'temp.editAny', t: 'แก้ไข/ยกเลิก/ลบรถชั่วคราวของคนอื่น', m: 1, gd: 0, gOK: 0 },
  { g: 'การจองและตรวจเช็ค', k: 'check.do', t: 'บันทึกผลตรวจเช็คช่องจอด', m: 1, gd: 1, gOK: 1 },
  { g: 'การจองและตรวจเช็ค', k: 'count.do', t: 'บันทึกจำนวนรถลาน Loft (เช้า/บ่าย)', m: 1, gd: 1, gOK: 1 },
  { g: 'ที่จอดระยะยาว', k: 'perm.manage', t: 'เพิ่ม/แก้ไข/คืนช่อง/กำหนดย้ายช่อง', m: 1, gd: 0, gOK: 0 },
  { g: 'ที่จอดระยะยาว', k: 'perm.moves', t: 'ดูสรุปการย้ายช่อง', m: 1, gd: 0, gOK: 0 },
  { g: 'ข้อมูล', k: 'reg.manage', t: 'แก้ไข/ลบทะเบียนรถ', m: 1, gd: 0, gOK: 0 },
  { g: 'ข้อมูล', k: 'data.import', t: 'นำเข้าข้อมูลจาก Excel / CSV', m: 1, gd: 0, gOK: 0 },
  { g: 'ข้อมูล', k: 'data.export', t: 'ส่งออกข้อมูลและรายงาน (CSV / Excel)', m: 1, gd: 0, gOK: 0 },
  { g: 'ข้อมูล', k: 'backup.download', t: 'ดาวน์โหลดไฟล์สำรอง', m: 1, gd: 0, gOK: 0 },
  { g: 'ข้อมูล', k: 'trash.restore', t: 'กู้คืนจากถังขยะ', m: 1, gd: 0, gOK: 0 }
];
function can(k) {
  if (isAdmin) return true;
  const f = FEATURES.find(x => x.k === k); if (!f) return false;
  if (isGuard) { if (!f.gOK) return false; const v = (perms.guard || {})[k]; return v === undefined ? !!f.gd : !!v; }
  const v = (perms.member || {})[k]; return v === undefined ? !!f.m : !!v;
}
/* การกระทำ (data-act) ที่ต้องมีสิทธิ์ตามตาราง */
const ACT_NEED = { 'edit-perm': 'perm.manage', 'del-perm': 'perm.manage', 'toggle-perm': 'perm.manage', 'perm-here': 'perm.manage', 'reg-edit': 'reg.manage', 'reg-del': 'reg.manage',
  'import': 'data.import', 'export-data': 'data.export', 'export-sum': 'data.export', 'rate-xlsx': 'data.export', 'per-xlsx': 'data.export', 'backup': 'backup.download', 'restore-trash': 'trash.restore',
  'export-moves': 'data.export', 'new-temp': 'temp.add', 'book-here': 'temp.add', 'ck-set': 'check.do', 'ck-clear': 'check.do', 'ct-save': 'count.do', 'ct-edit': 'count.do', 'ct-csv': 'data.export', 'ct-xlsx': 'data.export' };
function roleOf(em) { em = String(em || '').toLowerCase(); if (em !== OWNER && access.disabled.includes(em)) return ''; return access.admins.includes(em) ? 'admin' : access.members.includes(em) ? 'member' : access.guards.includes(em) ? 'guard' : ''; }
function applyRole() { const r = roleOf(user && user.email); isAdmin = r === 'admin'; isGuard = r === 'guard'; document.body.classList.toggle('as-guard', isGuard); return r; }
const GUARD_TABS = ['map', 'today', 'chk', 'set'];
/* รปภ. เพิ่มรถชั่วคราวได้ แก้/ยกเลิกได้เฉพาะรายการที่ตัวเองเพิ่ม (กฎ Firestore ตรวจซ้ำ) */
const ownTemp = t => !!t && !!t.createdAcct && t.createdAcct === myAcct();
const canEditTemp = t => isAdmin || ownTemp(t) || (!isGuard && can('temp.editAny'));
function guardTrim(root) {   // ซ่อนปุ่มที่บทบาทนี้ใช้ไม่ได้ (รปภ. และสมาชิกตามตารางสิทธิ์)
  if (isAdmin || !root) return;
  root.querySelectorAll('[data-act]').forEach(b => {
    const a = b.dataset.act;
    if (a === 'edit-temp' || a === 'cancel-temp') { if (!canEditTemp(db.temp.find(x => x.id === b.dataset.id))) b.remove(); }
    else if (isGuard && GUARD_DENY.has(a) && !ACT_NEED[a]) b.remove();
    else if (ACT_NEED[a] && !can(ACT_NEED[a])) b.remove();
    else if (a === 'del-temp' && !canEditTemp(db.temp.find(x => x.id === b.dataset.id))) b.remove();
  });
  root.querySelectorAll('.p-actions').forEach(e => { if (!e.children.length) e.remove(); });
}
let fs = null, col = null, locks = null, auth = null, unsub = [];
let netState = 'wait';
const S = {                           // สถานะหน้าจอ
  tab: 'map', zone: null, cZone: null, cDate: today(), cSlot: null, vDate: today(), vFrom: '08:00', vTo: '17:00', follow: true, view3d: true, zoom: 1,
  sel: null, hl: null, pop: null, dtab: 'perm', tDate: today(), tZone: ''
};
try { const s = JSON.parse(sessionStorage.getItem('parking_ui') || '{}'); ['tab', 'zone', 'view3d', 'dtab', 'cZone', 'tZone'].forEach(k => { if (s[k] !== undefined) S[k] = s[k]; }); } catch (e) {}
const saveUi = () => { try { sessionStorage.setItem('parking_ui', JSON.stringify({ tab: S.tab, zone: S.zone, view3d: S.view3d, dtab: S.dtab, cZone: S.cZone, tZone: S.tZone })); } catch (e) {} };

const isPermZone = z => !!z && !z.free && (z.allowPerm !== undefined ? !!z.allowPerm : PERM_ZONES.includes(String(z.name).trim().toLowerCase()));
const tagOf = (z, s) => (z && z.tags && z.tags[normSlot(s)]) || '';
const isVip = (z, s) => tagOf(z, s) === 'vip';
const isExecSlot = (z, s) => tagOf(z, s) === 'exec';
const isTmpSlot = (z, s) => isVip(z, s) || isExecSlot(z, s);   // ช่องที่ติดป้าย VIP / ผบ. ใช้จองชั่วคราวเท่านั้น (ไม่มีช่องประจำ)
/* ป้ายช่องเฉพาะแผนก (ตั้งในหน้าตั้งค่า) เช่น บ่อบำบัด 14-15 Serway ปลา, 16-17 PD */
const DEFAULT_LABELS = { waste: { 14: 'Survey ปลา', 15: 'Survey ปลา', 16: 'PD', 17: 'PD' } };
const labelsOf = z => !z || z.free ? {} : z.labels && typeof z.labels === 'object' ? z.labels : (DEFAULT_LABELS[presetKey(z)] || {});
const labelOf = (z, s) => String((s && labelsOf(z)[normSlot(s)]) || '').replace(/serway/i, 'Survey');
const lblHtml = (z, s, cls = 'slbl') => { const l = labelOf(z, s); return l ? `<span class="${cls}">${esc(l)}</span>` : ''; };
const labelsText = z => { const g = new Map(); Object.entries(labelsOf(z)).forEach(([k, v]) => { if (!g.has(v)) g.set(v, []); g.get(v).push(k); }); return [...g].map(([v, ks]) => `${slotsText(ks)}=${v}`).join('; '); };
// ช่องที่รับรถชั่วคราว: สถานที่ช่องประจำ (PILOT PLANT, บ่อบำบัด) รับเฉพาะช่อง VIP / สถานที่อื่นที่มีเลขช่องรับทุกช่อง
const tempSlotsOf = z => !z || z.free ? [] : isPermZone(z) ? z.slots.filter(s => isTmpSlot(z, s)) : z.slots;
const acceptsTemp = z => !!z && (z.free || tempSlotsOf(z).length > 0);
const permSlotsOf = z => !z || z.free ? [] : z.slots.filter(s => !isTmpSlot(z, s));
const getZone = id => db.zones.find(z => z.id === id);
const zoneName = id => (getZone(id) || { name: '(ไม่พบสถานที่)' }).name;
const capOf = z => z ? (z.free ? (freePresetKey(z) ? Math.min(+z.capacity || 0, freePresetCount(z)) : (+z.capacity || 0)) : z.slots.length) : 0;   // ลานที่มีผังจริง (Loft) ไม่เกินจำนวนช่องในผัง
const hasSlot = (z, s) => !!z && z.slots.some(x => normSlot(x) === normSlot(s));
const by = () => user ? niceName(user.email) : '';   // ชื่อที่แสดงในระบบ = ชื่อหน้าสุดของอีเมล
const myAcct = () => user && user.email ? String(user.email).toLowerCase() : '';
const whoNow = () => { if (!isGuard) return by(); try { const c = curShift(), n = inspectorFor(c.date, c.sh); return n ? `${n} (${by()})` : by(); } catch (e) { return by(); } };
function stamp(r, a) { const n = Date.now(); r.createdAt = n; r.updatedAt = n; r.createdBy = whoNow(); r.createdAcct = myAcct(); r.log = [{ at: n, a, by: by() }]; return r; }
function touch(r, a, extra) { const n = Date.now(); r.updatedAt = n; r.updatedBy = whoNow(); r.log = (r.log || []).concat({ at: n, a, by: whoNow(), ...(extra || {}) }).slice(-40); return r; }

/* จองชั่วคราวได้หลายวันต่อเนื่อง: date = วันแรก, dateTo = วันสุดท้าย (ไม่มี = วันเดียว) ใช้ช่วงเวลา from–to เดียวกันทุกวัน */
const MAX_DAYS = 186;   // จองต่อเนื่องได้สูงสุดประมาณ 6 เดือน
/* จองซ้ำทุกสัปดาห์: wd = [เลขวัน 0=อา ... 6=ส] จองเฉพาะวันนั้นๆ ตั้งแต่ date ถึง dateTo (ไม่มี dateTo = ไม่มีกำหนดสิ้นสุด) */
const OPEN_END = '9999-12-31', WD_S = ['อา.', 'จ.', 'อ.', 'พ.', 'พฤ.', 'ศ.', 'ส.'], WD_L = ['อาทิตย์', 'จันทร์', 'อังคาร', 'พุธ', 'พฤหัสบดี', 'ศุกร์', 'เสาร์'];
const isPick = t => !!t && Array.isArray(t.dates) && t.dates.length > 1;   /* dates = เลือกวันเองจากปฏิทิน (date = วันแรก, dateTo = วันสุดท้าย) */
const isRep = t => isPick(t) || (!!t && Array.isArray(t.wd) && t.wd.length > 0 && t.wd.length < 7);
const dow = d => toD(d).getUTCDay();
/* nth = จองเฉพาะ "สัปดาห์ที่ N ของเดือน" (1-4) หรือ 5 = สัปดาห์สุดท้ายของเดือน ใช้ร่วมกับ wd เช่น wd=[4], nth=3 = ทุกวันพฤหัสบดีที่ 3 ของเดือน */
const NTH_T = { 1: 'ที่ 1', 2: 'ที่ 2', 3: 'ที่ 3', 4: 'ที่ 4', 5: 'สุดท้าย' };
const nthHit = (n, d) => !n || (n === 5 ? addDays(d, 7).slice(5, 7) !== d.slice(5, 7) : Math.ceil(+d.slice(8, 10) / 7) === n);
const wdTxt = t => { if (isPick(t)) return `เลือกวัน ${t.dates.length} วัน`;
  const w = [...t.wd].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7)); return 'ทุกวัน' + w.map(i => WD_L[i]).join(' ') + (t.nth ? (t.nth === 5 ? 'สุดท้ายของเดือน' : NTH_T[t.nth] + ' ของเดือน') : ''); };
const dEnd = t => t.dateTo && t.dateTo > t.date ? t.dateTo : isRep(t) ? OPEN_END : t.date;
const isOpen = t => dEnd(t) === OPEN_END;
const isMulti = t => dEnd(t) !== t.date;
const onDay = (t, d) => t.date <= d && d <= dEnd(t) && (!isRep(t) || (isPick(t) ? t.dates.includes(d) : t.wd.includes(dow(d)) && nthHit(t.nth, d)));
const nextDay = (t, from) => { if (isPick(t)) return t.dates.find(x => x >= (from && from > t.date ? from : t.date)) || ''; let d = from && from > t.date ? from : t.date; for (let i = 0; i < (t.nth ? 40 : 8); i++, d = addDays(d, 1)) { if (d > dEnd(t)) break; if (onDay(t, d)) return d; } return ''; };
/* ช่องประจำตั้งล่วงหน้า: endDate = วันสุดท้ายที่ใช้ช่อง (เลยวันนั้นคืนช่องเอง), move = { slot, date } ย้ายไปช่องใหม่ตั้งแต่ date */
const permEnd = p => p.endDate || OPEN_END;
const permOn = (p, d) => !!p.active && d <= permEnd(p);
const hasMove = p => !!(p && p.move && p.move.slot && p.move.date);
const slotOn = (p, d) => hasMove(p) && d >= p.move.date ? p.move.slot : p.slot;
const moveZone = p => (p.move && p.move.zone) || p.zone;
const zoneOn = (p, d) => hasMove(p) && d >= p.move.date ? moveZone(p) : p.zone;
const permSegs = p => { const e = permEnd(p); if (!hasMove(p)) return [{ z: p.zone, s: p.slot, a: '0000-01-01', b: e }]; const pre = addDays(p.move.date, -1); return [{ z: p.zone, s: p.slot, a: '0000-01-01', b: pre < e ? pre : e }, { z: moveZone(p), s: p.move.slot, a: p.move.date, b: e }].filter(x => x.a <= x.b); };
const segHit = (x, y, from) => { const a = [x.a, y.a, from].sort().pop(), b = x.b < y.b ? x.b : y.b; return a <= b; };
const dShort = d => { const [, m, dd] = d.split('-').map(Number); return `${dd} ${TH_MON[m - 1]}`; };
const lastDay = t => { if (!isRep(t) || isOpen(t)) return dEnd(t); let d = dEnd(t); for (let i = 0; i < (t.nth ? 40 : 7); i++, d = addDays(d, -1)) if (onDay(t, d)) return d; return t.date; };
const spanDays = (a, b) => a.date <= dEnd(b) && b.date <= dEnd(a);
const dayCount = t => Math.round((toD(dEnd(t)) - toD(t.date)) / 864e5) + 1;
const daysOf = (t, from) => { const out = []; let d = from && from > t.date ? from : t.date; const e = dEnd(t); for (let i = 0; d <= e && out.length < MAX_DAYS + 1 && i < 1500; i++) { if (onDay(t, d)) out.push(d); d = addDays(d, 1); } return out; };
const focusDate = t => isRep(t) ? (nextDay(t, today()) || nextDay(t) || t.date) : t.date < today() && dEnd(t) >= today() ? today() : t.date;   // วันที่ใช้แสดงในผัง
const fmtRange = t => isPick(t) ? `${t.dates.length} วัน: ${t.dates.map(dShort).join(', ')}` : isRep(t) ? `${wdTxt(t)} ตั้งแต่ ${fmtDate(nextDay(t) || t.date)} ${isOpen(t) ? '(ไม่มีกำหนดสิ้นสุด)' : 'ถึง ' + fmtDate(dEnd(t))}` : isMulti(t) ? `${fmtDate(t.date)} – ${fmtDate(dEnd(t))} (${dayCount(t)} วัน)` : fmtDate(t.date);
const repBadge = t => isPick(t) ? `เลือก ${t.dates.length} วัน ถึง ${fmtDate(dEnd(t))}` : `ประจำ${wdTxt(t)}${isOpen(t) ? '' : ' ถึง ' + fmtDate(dEnd(t))}`;
function tStatus(t) {
  if (t.cancelled) return 'cancelled';
  const d = today(), n = nowHM(), e = lastDay(t);
  if (e < d || (e === d && t.to <= n)) return 'expired';
  if (onDay(t, d)) return t.from <= n && n < t.to ? 'now' : n < t.from ? 'today' : 'upcoming';
  return 'upcoming';
}
const isLive = t => ['now', 'today', 'upcoming'].includes(tStatus(t));
// สถานะของรายการในวันใดวันหนึ่ง (ใช้ในหน้า วันนี้)
function dayStatus(t, d) {
  if (t.cancelled) return 'cancelled';
  const td = today(), n = nowHM();
  if (d < td || (d === td && t.to <= n)) return 'expired';
  if (d === td) return t.from <= n ? 'now' : 'today';
  return 'upcoming';
}

/* ================= สร้าง db จากเอกสาร ================= */
function rebuild() {
  const d = { zones: [], permanent: [], temp: [], trash: [], checks: [], reg: [], queue: [], counts: [] };
  docs.forEach((o, id) => {
    const { docKind, ...rec } = JSON.parse(JSON.stringify(o)); if (!rec.id) rec.id = id;
    if (docKind === 'zone') d.zones.push(rec); else if (docKind === 'perm') d.permanent.push(rec);
    else if (docKind === 'temp') d.temp.push(rec); else if (docKind === 'trash') d.trash.push(rec);
    else if (docKind === 'check') d.checks.push(rec);
    else if (docKind === 'reg') d.reg.push(rec);
    else if (docKind === 'queue') d.queue.push(rec);
    else if (docKind === 'count') d.counts.push(rec);
  });
  d.zones.sort((a, b) => (a.ord ?? 1e9) - (b.ord ?? 1e9) || String(a.name).localeCompare(b.name));
  d.zones.forEach(z => {
    if (z.free === undefined) z.free = !isPermZone(z) && FREE_ZONES.includes(String(z.name).trim());
    if (z.free) { const c = Math.floor(+z.capacity); z.capacity = c > 0 ? c : ((Array.isArray(z.slots) && z.slots.length) || 10); z.slots = []; }
    else {
      if (!Array.isArray(z.slots) || !z.slots.length) { z.slots = []; for (let i = 1; i <= (z.capacity || 0); i++) z.slots.push(String(i)); }
      d.permanent.forEach(p => { if (p.zone === z.id && p.slot && !z.slots.some(x => normSlot(x) === normSlot(p.slot))) z.slots.push(String(p.slot).trim()); });
      z.capacity = z.slots.length;
    }
    z.perRow = Math.max(2, Math.min(40, +z.perRow || (z.free ? 10 : z.slots.length > 30 ? 12 : 10)));
    z.tags = z.tags && typeof z.tags === 'object' ? z.tags : {};
  });
  d.temp.forEach(t => { if (t.slot == null) t.slot = ''; const z = d.zones.find(x => x.id === t.zone); if (z && z.free) t.slot = ''; t.from = t.from || '00:00'; t.to = t.to || '23:59'; });
  db = d;
  if (!db.zones.some(z => z.id === S.zone)) S.zone = db.zones[0] ? db.zones[0].id : null;
  if (S.cZone !== LOFT_OPT && !db.zones.some(z => z.id === S.cZone && !z.free)) { const c = db.zones.find(z => !z.free); S.cZone = c ? c.id : null; }
  purgeOldTrash(); autoPlan(); queuePlan();
  scheduleRender();
}
let planned = new Set();
function autoPlan() {   // ถึงวันตามกำหนดการ: คืนช่อง / ย้ายช่อง ให้เอง (เครื่องผู้ดูแลหรือสมาชิกที่เปิดแอปเป็นคนบันทึก ระหว่างนั้นหน้าจอคิดตามวันที่อยู่แล้ว)
  if (isGuard || !user) return;
  const td = today(), ops = [];
  db.permanent.forEach(p => {
    if (!p.active || planned.has(p.id + td)) return;
    if (p.endDate && p.endDate < td) { const r = { ...p, active: false }; delete r.move; touch(r, `คืนช่องอัตโนมัติ (ครบกำหนด ${fmtDate(p.endDate)})`); ops.push(r); }
    else if (hasMove(p) && p.move.date <= td) { const r = { ...p, zone: moveZone(p), slot: p.move.slot }; r._from = p.zone; delete r.move; touch(r, `ย้ายช่องอัตโนมัติ ${p.zone !== r.zone ? zoneName(p.zone) + ' ' : ''}${p.slot} → ${p.zone !== r.zone ? zoneName(r.zone) + ' ' : ''}${r.slot}`, { mv: { fz: zoneName(p.zone), fs: p.slot, tz: zoneName(r.zone), ts: r.slot, auto: 1 } }); ops.push(r); }
    else return;
    planned.add(p.id + td);
  });
  if (!ops.length) return;
  setTimeout(() => {
    const from = new Map(ops.map(r => [r.id, r._from])); ops.forEach(r => delete r._from);
    writeOps(ops.map(rec => ({ kind: 'perm', rec })));
    if (fs) ops.forEach(r => { if (from.get(r.id) && from.get(r.id) !== r.zone) dropLock(lockP(from.get(r.id)), r.id); if (r.active) locks.doc(lockP(r.zone)).set({ e: { [r.id]: { s: r.slot, at: Date.now(), g: permSegs(r) } } }, { merge: true }).catch(() => {}); else dropLock(lockP(r.zone), r.id); });
  }, 0);
}
let purged = new Set();
function purgeOldTrash() {
  if (isGuard) return;   // ผู้ตรวจไม่มีสิทธิ์ลบ
  const old = db.trash.filter(x => x.deletedAt + TRASH_MS <= Date.now() && !purged.has(x.id));
  if (!old.length) return;
  old.forEach(x => purged.add(x.id));
  writeOps(old.map(x => ({ del: x.id })), true);
}

/* ================= ชั้นบันทึกข้อมูล (Firestore หรือโหมดสาธิต) ================= */
const toDoc = (kind, rec) => JSON.parse(JSON.stringify({ ...rec, docKind: kind }));   // ตัดค่า undefined (Firestore ไม่รับ)
function demoSave() { try { localStorage.setItem(DEMO_KEY, JSON.stringify([...docs.entries()])); } catch (e) { toast('บันทึกลงเบราว์เซอร์ไม่ได้'); } }
function writeErr(e) { console.error(e); toast(e && e.code === 'permission-denied' ? 'ไม่มีสิทธิ์บันทึกรายการนี้' : 'บันทึกขึ้นระบบกลางไม่สำเร็จ ระบบจะแสดงข้อมูลล่าสุดจากระบบกลาง'); }
/* ops: [{kind, rec}] หรือ [{del:id}] — อัปเดตหน้าจอทันที แล้วส่งขึ้นระบบกลาง (เขียนเฉพาะรายการที่เปลี่ยน) */
function writeOps(ops, quiet) {
  ops.forEach(o => o.del ? docs.delete(o.del) : docs.set(o.rec.id, toDoc(o.kind, o.rec)));
  if (!fs) { demoSave(); if (!quiet) rebuild(); return Promise.resolve(); }
  if (!quiet) rebuild();
  const jobs = [];
  for (let i = 0; i < ops.length; i += 400) {
    const b = fs.batch();
    ops.slice(i, i + 400).forEach(o => o.del ? b.delete(col.doc(o.del)) : b.set(col.doc(o.rec.id), toDoc(o.kind, o.rec)));
    jobs.push(b.commit());
  }
  return Promise.all(jobs).catch(e => { writeErr(e); throw e; });
}
const put = (kind, rec) => writeOps([{ kind, rec }]);

/* --- ดัชนีกันจองชน (locks) ---
   t_<zone>_<date> : { e: { <bookingId>: {s:slot, f:from, t:to, at} } }   จองชั่วคราวที่ยังใช้งาน
   p_<zone>        : { e: { <permId>: {s:slot, at} } }                     ช่องประจำของพนักงาน
   ทุกการจองอ่านดัชนีใน transaction เดียวกับการบันทึก จึงไม่มีสองเครื่องได้ช่องเดียวกัน */
const lockT = (z, d) => `t_${z}_${d}`, lockP = z => `p_${z}`, lockR = z => `r_${z}`;   // r_<zone> = จองหลายวัน { e: { id: {s,f,t,d1,d2,at} } }
const lockOf = t => isMulti(t) ? lockR(t.zone) : lockT(t.zone, t.date);
function lockEntries(snap) { return snap && snap.exists ? (snap.data().e || {}) : {}; }
function validEntry(id, v, kind) {   // ข้ามรายการในดัชนีที่ค้าง (ถูกลบ/ยกเลิกไปแล้ว) แต่เชื่อรายการใหม่ที่เครื่องนี้ยังไม่เห็น
  const r = kind === 'perm' ? db.permanent.find(p => p.id === id) : db.temp.find(t => t.id === id);
  if (r) return kind === 'perm' ? !!r.active : isLive(r);
  return Date.now() - (v.at || 0) < 10 * 60e3;
}
function dropLock(lid, id) {
  if (!fs) return;
  locks.doc(lid).update(new firebase.firestore.FieldPath('e', id), firebase.firestore.FieldValue.delete()).catch(() => {});
}

/* ================= กฎการจอง ================= */
function competitorsTemp(rec, day, lockE, rangeE) {   // รายการชั่วคราวอื่นในสถานที่เดียวกันที่ยังใช้งานในวันนั้น
  const list = db.temp.filter(t => t.id !== rec.id && t.zone === rec.zone && onDay(t, day) && isLiveOn(t, day)).map(t => ({ id: t.id, s: t.slot || '', f: t.from, t: t.to, name: t.name }));
  const add = (id, v) => { if (id !== rec.id && !list.some(x => x.id === id) && validEntry(id, v, 'temp')) list.push({ id, s: v.s || '', f: v.f, t: v.t, name: 'ผู้ใช้อื่น (เพิ่งบันทึก)' }); };
  if (lockE) Object.entries(lockE).forEach(([id, v]) => add(id, v));
  if (rangeE) Object.entries(rangeE).forEach(([id, v]) => { if (v.d1 <= day && day <= v.d2 && (Array.isArray(v.ds) ? v.ds.includes(day) : (!Array.isArray(v.w) || (v.w.includes(dow(day)) && nthHit(v.n, day))))) add(id, v); });
  return list;
}
function permHolders(zid, lockE, exceptId) {
  const list = [];   // แต่ละช่วงที่ถือช่อง { id, name, s, a, b }
  db.permanent.filter(p => p.active && p.id !== exceptId).forEach(p => permSegs(p).forEach(g => { if (g.z === zid) list.push({ id: p.id, name: p.name, ...g }); }));
  if (lockE) Object.entries(lockE).forEach(([id, v]) => { if (id !== exceptId && !list.some(x => x.id === id) && validEntry(id, v, 'perm')) (Array.isArray(v.g) ? v.g : [{ s: v.s, a: '0000-01-01', b: OPEN_END }]).filter(g => (g.z || zid) === zid).forEach(g => list.push({ id, name: 'ผู้ใช้อื่น (เพิ่งบันทึก)', ...g })); });
  return list;
}
function checkTemp(rec, tEs, pE, rE) {   // tEs = { วันที่: รายการในดัชนีของวันนั้น }
  const z = getZone(rec.zone); if (!z) return 'ไม่พบสถานที่';
  if (!rec.name || !rec.plate || !rec.date || !rec.from || !rec.to) return 'กรอกชื่อ ทะเบียน วันที่ และเวลาให้ครบ';
  if (rec.dateTo && rec.dateTo < rec.date) return 'วันสุดท้ายต้องไม่ก่อนวันแรก';
  if (!isRep(rec) && dayCount(rec) > MAX_DAYS) return `จองต่อเนื่องได้สูงสุด ${MAX_DAYS} วัน (ประมาณ 6 เดือน)`;
  if (isRep(rec) && !nextDay(rec)) return 'ช่วงวันที่ที่เลือกไม่มีวันที่ตรงกับวันที่เลือกไว้';
  if (rec.to <= rec.from) return 'เวลาออกต้องหลังเวลาเข้า';
  if (rec.cancelled || !isLive(rec)) return '';
  const days = daysOf(rec, today()).filter(d => d > today() || rec.to > nowHM()), many = days.length > 1;
  for (const d of days) { const e = checkTempDay(rec, z, d, (tEs || {})[d], pE, rE); if (e) return many ? `${fmtDate(d)}: ${e}` : e; }
  return '';
}
function checkTempDay(rec, z, day, tE, pE, rE) {
  if (!acceptsTemp(z)) return `${z.name} ไม่รับรถชั่วคราว ให้จองที่ ${db.zones.filter(x => x.free).map(x => x.name).join(' หรือ ') || 'พื้นที่จอดอิสระ'}`;
  const pz = isPermZone(z);
  if (pz && !rec.slot) return `เลือกช่อง VIP ใน ${z.name}`;
  if (pz && !isTmpSlot(z, rec.slot)) return `ช่อง ${rec.slot} ไม่ใช่ช่องสำหรับรถชั่วคราว ใน ${z.name} รับรถชั่วคราวเฉพาะช่อง VIP / ผบ.`;
  if (pz && !VIP_OK.includes(rec.kind)) return `ช่อง VIP ใช้สำหรับ${VIP_OK.join(' และ ')} เท่านั้น`;
  const dup = rec.platePending ? null : db.temp.find(t => t.id !== rec.id && !t.platePending && onDay(t, day) && normPlate(t.plate) === normPlate(rec.plate) && isLiveOn(t, day) && overlap(t.from, t.to, rec.from, rec.to));
  if (dup) return `ทะเบียน ${rec.plate} มีจองช่วง ${dup.from}–${dup.to} วันนั้นแล้ว (${zoneName(dup.zone)})`;
  const others = competitorsTemp(rec, day, tE, rE).filter(o => overlap(o.f, o.t, rec.from, rec.to));
  const perms = z.free ? [] : permHolders(z.id, pE).filter(x => x.a <= day && day <= x.b);
  if (rec.slot) {
    if (!hasSlot(z, rec.slot)) return `ไม่มีช่อง ${rec.slot} ใน ${z.name}`;
    if (!tempSlotsOf(z).some(x => normSlot(x) === normSlot(rec.slot))) return `ช่อง ${rec.slot} ไม่รับรถชั่วคราว`;
    const p = perms.find(x => normSlot(x.s) === normSlot(rec.slot)); if (p) return `ช่อง ${rec.slot} เป็นช่องประจำของ ${p.name}`;
    const o = others.find(x => normSlot(x.s) === normSlot(rec.slot)); if (o) return `ช่อง ${rec.slot} มีจองช่วง ${o.f}–${o.t} แล้ว (${o.name}) เลือกช่องอื่นหรือเปลี่ยนเวลา`;
  }
  const used = pz ? others.filter(o => isTmpSlot(z, o.s)).length : perms.length + others.length, cap = pz ? tempSlotsOf(z).length : capOf(z);
  if (used >= cap) return `${z.name} เต็มช่วง ${rec.from}–${rec.to} (${used}/${cap}) เลือกสถานที่อื่นหรือเปลี่ยนเวลา`;
  return '';
}
function checkPerm(rec, pE, pE2) {   // pE2 = ดัชนีของสถานที่ปลายทาง (ย้ายข้ามสถานที่)
  const z = getZone(rec.zone);
  if (!rec.name || !rec.empId || !rec.plate || !rec.zone || !rec.slot) return 'กรอกชื่อ รหัสพนักงาน ทะเบียน และเลือกช่องให้ครบ';
  if (!isPermZone(z)) return `ช่องประจำใช้ได้เฉพาะ ${db.zones.filter(isPermZone).map(x => x.name).join(' และ ') || 'สถานที่ที่กำหนด'}`;
  if (!hasSlot(z, rec.slot)) return `ไม่มีช่อง ${rec.slot} ใน ${z.name}`;
  if (isTmpSlot(z, rec.slot)) return `ช่อง ${rec.slot} เป็นช่อง VIP / ผบ. ใช้เป็นช่องประจำไม่ได้ (จองชั่วคราวเท่านั้น)`;
  if (hasMove(rec)) {
    const mz = getZone(moveZone(rec));
    if (!mz || !isPermZone(mz)) return 'สถานที่ที่จะย้ายไปไม่รับช่องประจำ';
    if (!hasSlot(mz, rec.move.slot)) return `ไม่มีช่อง ${rec.move.slot} ใน ${mz.name}`;
    if (isTmpSlot(mz, rec.move.slot)) return `ช่อง ${rec.move.slot} เป็นช่อง VIP / ผบ. ใช้เป็นช่องประจำไม่ได้`;
    if (mz.id === rec.zone && normSlot(rec.move.slot) === normSlot(rec.slot)) return 'ช่องที่จะย้ายไปต้องไม่ใช่ช่องเดิม';
    if (rec.endDate && rec.move.date > rec.endDate) return 'วันที่ย้ายช่องต้องไม่เกินวันสุดท้ายที่ใช้ช่อง';
  }
  if (!rec.active) return '';
  const td = today();
  for (const g of permSegs(rec).filter(x => x.b >= td)) {
    const others = permHolders(g.z, g.z === rec.zone ? pE : pE2, rec.id), gzn = g.z === rec.zone ? '' : ` (${zoneName(g.z)})`;
    const c = others.find(x => normSlot(x.s) === normSlot(g.s) && segHit(g, x, td));
    if (c) return `ช่อง ${g.s}${gzn} เป็นช่องประจำของ ${c.name}${c.b < OPEN_END ? ' ถึง ' + fmtDate(c.b) : ''}${c.a > td ? ' ตั้งแต่ ' + fmtDate(c.a) : ''}${g.a > td ? ` (ช่วงที่ต้องการตั้งแต่ ${fmtDate(g.a)})` : ''}`;
    const t = db.temp.find(x => x.zone === g.z && normSlot(x.slot) === normSlot(g.s) && isLive(x) && x.date <= g.b && dEnd(x) >= (g.a > td ? g.a : td));
    if (t) return `ช่อง ${g.s} มีจองชั่วคราวของ ${t.name} วันที่ ${fmtRange(t)} ยกเลิกหรือย้ายรายการนั้นก่อน`;
  }
  if (db.permanent.some(p => p.id !== rec.id && p.active && normSlot(p.empId) === normSlot(rec.empId))) return 'รหัสพนักงานนี้มีช่องประจำอยู่แล้ว';
  return '';
}
const offlineErr = e => e && ['unavailable', 'failed-precondition', 'deadline-exceeded'].includes(e.code);
async function saveTemp(rec, old) {
  if (!rec.dateTo || rec.dateTo <= rec.date) delete rec.dateTo;
  let err = checkTemp(rec); if (err) throw new UserErr(err);
  const live = !rec.cancelled && isLive(rec);
  if (!fs) { await put('temp', rec); return; }
  const days = daysOf(rec, today()), multi = isMulti(rec);
  const pRef = locks.doc(lockP(rec.zone)), rRef = locks.doc(lockR(rec.zone));
  const dRefs = (multi ? days : [rec.date]).map(d => [d, locks.doc(lockT(rec.zone, d))]);
  try {
    await fs.runTransaction(async tx => {
      const [pS, rS, ...dS] = await Promise.all([tx.get(pRef), tx.get(rRef), ...dRefs.map(([, r]) => tx.get(r))]);
      const tEs = {}; dRefs.forEach(([d], i) => { tEs[d] = lockEntries(dS[i]); });
      const e2 = checkTemp(rec, tEs, lockEntries(pS), lockEntries(rS)); if (e2) throw new UserErr(e2);
      if (live) {
        const v = { s: rec.slot || '', f: rec.from, t: rec.to, at: Date.now() };
        if (multi) tx.set(rRef, { e: { [rec.id]: { ...v, d1: rec.date, d2: dEnd(rec), ...(isPick(rec) ? { ds: rec.dates } : isRep(rec) ? { w: rec.wd, ...(rec.nth ? { n: rec.nth } : {}) } : {}) } } }, { merge: true });
        else tx.set(dRefs[0][1], { e: { [rec.id]: v } }, { merge: true });
      }
      tx.set(col.doc(rec.id), toDoc('temp', rec));
    });
    docs.set(rec.id, toDoc('temp', rec)); rebuild();
  } catch (e) {
    if (e instanceof UserErr) throw e;
    if (offlineErr(e)) { await put('temp', rec).catch(() => {}); toast('บันทึกแบบออฟไลน์ จะซิงก์เมื่อกลับมาออนไลน์ (ยังตรวจการจองชนกับเครื่องอื่นไม่ได้)'); }
    else { writeErr(e); throw new UserErr('บันทึกไม่สำเร็จ ลองอีกครั้ง'); }
  }
  if (old && lockOf(old) !== lockOf(rec)) dropLock(lockOf(old), rec.id);
  if (!live) dropLock(lockOf(rec), rec.id);
}
async function savePerm(rec, old) {
  let err = checkPerm(rec); if (err) throw new UserErr(err);
  if (!fs) { await put('perm', rec); return; }
  const pRef = locks.doc(lockP(rec.zone)), mz = moveZone(rec), mRef = mz !== rec.zone ? locks.doc(lockP(mz)) : null;
  try {
    await fs.runTransaction(async tx => {
      const pS = await tx.get(pRef), mS = mRef ? await tx.get(mRef) : null;
      const e2 = checkPerm(rec, lockEntries(pS), mS ? lockEntries(mS) : null); if (e2) throw new UserErr(e2);
      const ent = { s: rec.slot, at: Date.now(), g: permSegs(rec) };
      if (rec.active) { tx.set(pRef, { e: { [rec.id]: ent } }, { merge: true }); if (mRef) tx.set(mRef, { e: { [rec.id]: ent } }, { merge: true }); }
      tx.set(col.doc(rec.id), toDoc('perm', rec));
    });
    docs.set(rec.id, toDoc('perm', rec)); rebuild();
  } catch (e) {
    if (e instanceof UserErr) throw e;
    if (offlineErr(e)) { await put('perm', rec).catch(() => {}); toast('บันทึกแบบออฟไลน์ จะซิงก์เมื่อกลับมาออนไลน์'); }
    else { writeErr(e); throw new UserErr('บันทึกไม่สำเร็จ ลองอีกครั้ง'); }
  }
  if (old && old.zone !== rec.zone) dropLock(lockP(old.zone), rec.id);
  if (old && moveZone(old) !== old.zone && moveZone(old) !== rec.zone && moveZone(old) !== moveZone(rec)) dropLock(lockP(moveZone(old)), rec.id);
  if (!rec.active && mz !== rec.zone) dropLock(lockP(mz), rec.id);
  if (!rec.active) dropLock(lockP(rec.zone), rec.id);
}
async function rebuildLocks() {   // สร้างดัชนีใหม่ทั้งหมดจากข้อมูลจริง (หลังนำเข้า/กู้คืน)
  if (!fs) return;
  const want = new Map();
  db.temp.filter(isLive).forEach(t => { const k = lockOf(t); if (!want.has(k)) want.set(k, { e: {} }); want.get(k).e[t.id] = { s: t.slot || '', f: t.from, t: t.to, at: t.updatedAt || Date.now(), ...(isMulti(t) ? { d1: t.date, d2: dEnd(t), ...(isPick(t) ? { ds: t.dates } : isRep(t) ? { w: t.wd, ...(t.nth ? { n: t.nth } : {}) } : {}) } : {}) }; });
  db.permanent.filter(p => p.active).forEach(p => new Set([p.zone, moveZone(p)]).forEach(zz => { const k = lockP(zz); if (!want.has(k)) want.set(k, { e: {} }); want.get(k).e[p.id] = { s: p.slot, at: p.updatedAt || Date.now(), g: permSegs(p) }; }));
  const cur = await locks.get(); const ops = [];
  cur.forEach(d => { if (!want.has(d.id)) ops.push(b => b.delete(d.ref)); });
  want.forEach((v, k) => ops.push(b => b.set(locks.doc(k), v)));
  for (let i = 0; i < ops.length; i += 400) { const b = fs.batch(); ops.slice(i, i + 400).forEach(f => f(b)); await b.commit(); }
}

/* ================= ผังช่องจอด ณ ช่วงเวลา ================= */
/* ช่องประจำ ณ วันที่ดู: รวมคิวรอที่จองช่องไว้และถึงวันเริ่มใช้แล้ว (ระบบจะลงทะเบียนจริงเมื่อถึงวันนั้น แต่ผังต้องแสดงล่วงหน้า) */
const permAt = d => db.permanent.concat(db.queue.filter(e => e.assign && e.assign.date <= d && !db.permanent.some(p => p.id === 'pq' + e.id)).map(e => ({ id: 'pq' + e.id, qid: e.id, fromQueue: true, name: e.name, empId: e.empId || '', plate: e.plate || '', dept: e.dept || '', division: e.division || '', zone: e.assign.zone, slot: e.assign.slot, active: true })));
function occupancy(z, date, from, to) {
  const temps = db.temp.filter(t => t.zone === z.id && onDay(t, date) && isLiveOn(t, date));
  const inWin = temps.filter(t => overlap(t.from, t.to, from, to));
  if (z.free) return { free: true, cap: capOf(z), items: inWin, used: inWin.length, perm: 0, tmp: inWin.length, loose: [], temps };
  const perm = permAt(date).filter(p => zoneOn(p, date) === z.id && permOn(p, date));
  const permBy = new Map(perm.map(p => [normSlot(slotOn(p, date)), p]));
  const tempBy = new Map(), laterBy = new Map(), loose = [];
  inWin.slice().sort((a, b) => a.from.localeCompare(b.from)).forEach(t => {
    const k = normSlot(t.slot);
    if (t.slot && hasSlot(z, t.slot) && !permBy.has(k) && !tempBy.has(k)) tempBy.set(k, t); else loose.push(t);
  });
  temps.filter(t => !inWin.includes(t) && t.slot).forEach(t => { const k = normSlot(t.slot); if (!laterBy.has(k)) laterBy.set(k, []); laterBy.get(k).push(t); });
  const items = z.slots.map(s => { const k = normSlot(s); return { slot: s, perm: permBy.get(k), temp: tempBy.get(k), later: laterBy.get(k) || [] }; });
  const used = perm.length + inWin.length;
  return { free: false, cap: z.slots.length, items, used, perm: perm.length, tmp: inWin.length, loose, temps };
}
// สถานะ "ยังใช้งาน" ของรายการในวันที่ดู (วันในอนาคตนับทุกรายการที่ไม่ยกเลิก)
function isLiveOn(t, date) { if (t.cancelled || !onDay(t, date)) return false; const td = today(); return date > td || (date === td && t.to > nowHM()); }
function freeSlotsFor(z, date, from, to, exceptId) {
  if (!z || z.free) return [];
  const occ = new Set(permAt(date).filter(p => zoneOn(p, date) === z.id && permOn(p, date)).map(p => normSlot(slotOn(p, date))));
  db.temp.forEach(t => { if (t.id !== exceptId && t.zone === z.id && onDay(t, date) && t.slot && isLiveOn(t, date) && overlap(t.from, t.to, from, to)) occ.add(normSlot(t.slot)); });
  return tempSlotsOf(z).filter(s => !occ.has(normSlot(s)));
}
function permFreeSlots(z, exceptId, from) {   // ช่องที่ว่างตั้งแต่วัน from (ไม่ใส่ = วันนี้) ไปตลอด
  if (!z || z.free) return [];
  const d0 = from && from > today() ? from : today(), occ = new Set();
  permHolders(z.id, null, exceptId).forEach(g => { if (g.b >= d0) occ.add(normSlot(g.s)); });
  db.temp.forEach(t => { if (t.zone === z.id && t.slot && isLive(t) && dEnd(t) >= d0) occ.add(normSlot(t.slot)); });
  return permSlotsOf(z).filter(s => !occ.has(normSlot(s)));
}

/* ================= เรนเดอร์ ================= */
let rq = 0;
function scheduleRender() { if (rq) return; rq = requestAnimationFrame(() => { rq = 0; renderAll(); }); }
function renderAll() {
  if (!user) return;
  renderNav(); renderQBanner(); renderNotifs();
  if (S.tab === 'map') renderMap();
  if (S.tab === 'today') renderToday();
  if (S.tab === 'chk') renderCheck();
  if (S.tab === 'sum') renderSum();
  if (S.tab === 'data') renderData();
  if (S.tab === 'set') renderSet();
  if (!$('sheet').hidden) refreshSheetSlots();
}
function renderNav() {
  if (isGuard && !GUARD_TABS.includes(S.tab)) S.tab = 'chk';
  document.querySelectorAll('[data-tab]').forEach(b => { b.hidden = isGuard && !GUARD_TABS.includes(b.dataset.tab); if (b.dataset.tab === S.tab) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); });
  ['map', 'today', 'chk', 'sum', 'data', 'set'].forEach(t => { $('tab-' + t).hidden = t !== S.tab; });
}
function showTab(t) { S.tab = t; saveUi(); renderAll(); window.scrollTo({ top: 0 }); }

/* ---------- แผนผัง ---------- */
function setWindowNow() {
  const n = hm2m(nowHM()), from = Math.floor(n / 15) * 15;
  S.vDate = today(); S.vFrom = m2hm(from); S.vTo = from < 16 * 60 ? '17:00' : m2hm(Math.min(1439, from + 60)); S.follow = true;
}
function renderMap() {
  const z = getZone(S.zone);
  renderSite();
  $('vDate').value = S.vDate; $('vDate').min = today(); $('vFrom').value = S.vFrom; $('vTo').value = S.vTo;
  $('whenNote').textContent = S.vTo <= S.vFrom ? 'เวลาออกต้องหลังเวลาเข้า' : `แสดงสถานะ ${fmtDate(S.vDate)} เวลา ${S.vFrom}–${S.vTo} น.`;
  $('zoneChips').innerHTML = db.zones.map(x => {
    const o = occupancy(x, S.vDate, S.vFrom, S.vTo), f = o.cap - o.used;
    return `<button class="zchip" role="tab" data-zone="${esc(x.id)}" aria-selected="${x.id === S.zone}">${esc(x.name)}<small>ว่าง ${Math.max(0, f)}/${o.cap}</small></button>`;
  }).join('');
  if (!z) {
    $('stage').innerHTML = `<div class="empty" style="margin:20px">ยังไม่มีสถานที่จอดรถ${isAdmin ? `<br><button class="btn pri" data-act="seed-zones">สร้างสถานที่เริ่มต้น 4 แห่ง</button>` : '<br>ติดต่อผู้ดูแลระบบเพื่อเพิ่มสถานที่'}</div>`;
    $('zoneStat').innerHTML = ''; $('panel').innerHTML = ''; $('loose').hidden = true; return;
  }
  const o = occupancy(z, S.vDate, S.vFrom, S.vTo), free = o.cap - o.used;
  $('zoneStat').innerHTML = `<span><b>${o.cap}</b>${z.free ? 'คัน' : 'ช่อง'}</span>${z.free ? '' : `<span><b style="color:var(--sign)">${o.perm}</b>ระยะยาว</span>`}<span><b style="color:var(--mark-ink)">${o.tmp}</b>ชั่วคราว</span><span><b style="color:${free < 0 ? 'var(--stop)' : 'var(--go)'}">${free < 0 ? 'เกิน ' + -free : free}</b>ว่าง</span>${z.free ? '<span class="muted">จอดอิสระ ไม่มีเลขช่อง</span>' : ''}${z.note ? `<span class="muted">${esc(z.note)}</span>` : ''}`;
  $('viewToggle').textContent = S.view3d ? 'มุมมอง 3 มิติ' : 'มุมมองแผนผัง'; $('viewToggle').setAttribute('aria-pressed', S.view3d);
  { const mw = document.querySelector('#tab-map .map-wrap'); if (mw) mw.classList.toggle('has-panel', !!S.sel); }
  const sx = $('stage').scrollLeft;
  $('stage').className = 'stage ' + (S.view3d ? 'v3d' : 'v2d');
  const lh = lotHtml(z, o);
  $('stage').innerHTML = `<div class="sizer" id="sizer"><div class="lot${lh.w ? ' custom' : ''}" id="lot" ${lh.w ? `style="width:${lh.w}px;height:${lh.h}px"` : ''}>${lh.html}</div></div>`;
  layoutStage();
  const st = $('stage'), selEl = st.querySelector('.slot.sel, .slot.hl');
  if (selEl && st.scrollWidth > st.clientWidth) { const r = selEl.getBoundingClientRect(), sr = st.getBoundingClientRect(); if (r.left < sr.left + 20 || r.right > sr.right - 20) st.scrollLeft = sx + (r.left - sr.left) - sr.width / 2; else st.scrollLeft = sx; }
  else st.scrollLeft = sx || (validLayout(z) ? 0 : (st.scrollWidth - st.clientWidth) / 2);
  // รถที่ยังไม่ได้ระบุช่อง
  if (!z.free && o.loose.length) {
    $('loose').hidden = false;
    $('loose').innerHTML = `<h4>รอจัดช่อง ${o.loose.length} คัน (นับในความจุแล้ว)</h4><div class="chips">${o.loose.map(t => `<button data-act="sel-temp" data-id="${esc(t.id)}">${esc(t.plate)} ${esc(short(t.name, 16))} ${esc(t.from)}–${esc(t.to)}</button>`).join('')}</div>`;
  } else $('loose').hidden = true;
  renderPanel(z, o);
  S.pop = null;
}
/* ---------- ผังจริงตามแบบฟอร์ม (หน่วย 1 = ความกว้างช่องจอด) ---------- */
const UNIT = 56, SW = 1, SL = 1.72;   // ช่องแนวตั้ง กว้าง 1 ยาว 1.72 / ช่องแนวนอนสลับกัน
const rng = (a, b) => { const o = []; if (a <= b) for (let i = a; i <= b; i++) o.push(String(i)); else for (let i = a; i >= b; i--) o.push(String(i)); return o; };
const roofOf = (b, n) => b.o === 'v' ? { t: 'roof', x: b.x - .12, y: b.y - .12, w: n * SW + .24, h: SL + .24 } : { t: 'roof', x: b.x - .12, y: b.y - .12, w: SL + .24, h: n * SW + .24 };
const PRESETS = {
  pilot: () => { const r = (() => {   // ผังกระชับ: คงตำแหน่งแถวตามแบบฟอร์ม แต่ลดพื้นที่ว่าง
    const blocks = [
      { x: 1.0, y: 4.2, o: 'h', f: 'r', slots: rng(1, 11) }, { x: 6.4, y: 4.2, o: 'h', f: 'l', slots: rng(12, 20) }, { x: 9.0, y: 5.2, o: 'h', f: 'r', slots: rng(21, 26) },
      { x: 4.9, y: 1.8, o: 'v', f: 'd', slots: rng(43, 45) }, { x: 11.2, y: 1.8, o: 'v', f: 'd', slots: rng(35, 39) },
      { x: 16.3, y: 5.6, o: 'h', f: 'l', slots: rng(40, 42) }, { x: 10.0, y: 12.8, o: 'v', f: 'u', slots: rng(27, 34) }];
    return { name: 'PILOT PLANT', slots: rng(1, 45), tags: { 1: 'vip', 2: 'vip', 3: 'vip', 4: 'vip', 5: 'exec', 6: 'exec' }, note: 'ลานจอดหลังอาคาร Pilot Plant',
      layout: { w: 18.4, h: 16.4, blocks, deco: [{ t: 'bldg', x: 3.8, y: 0, w: 12.8, h: 1.3, label: 'อาคาร PILOT PLANT' }, { t: 'gate', x: 0, y: 0.4, w: .6, h: 3.4, label: 'ทางเข้า-ออก' },
        ...blocks.map(b => roofOf(b, b.slots.length))] } };
    })();
    return r;
  },
  waste: () => {
    const blocks = [{ x: .5, y: 2.3, o: 'v', f: 'd', slots: rng(17, 1) }];
    return { name: 'บ่อบำบัดน้ำเสีย', slots: rng(1, 17), tags: {}, note: 'ข้างอาคารบำบัดน้ำเสีย TUM3',
      layout: { w: 18, h: 8.6, blocks, deco: [{ t: 'fx', cls: 'pond', x: 0, y: 0, w: 18, h: 1.7, label: 'บ่อบำบัดน้ำเสีย' }, { t: 'fx', cls: 'wallh', x: 0, y: 1.7, w: 18, h: .18 },
        { t: 'fx', cls: 'road', x: 0, y: 5.0, w: 18, h: 1.3 }, { t: 'bldg', x: 0, y: 6.6, w: 18, h: 2.0, label: 'อาคาร FISH OIL' }, ...blocks.map(b => roofOf(b, b.slots.length))] } };
  }
};
const presetKey = z => z.id === 'z-pilot-plant' || /pilot/i.test(z.name) ? 'pilot' : z.id === 'z-wastewater' || /บ่อบำบัด/.test(z.name) ? 'waste' : '';
const validLayout = z => !z.free && z.layout && Array.isArray(z.layout.blocks) && z.layout.blocks.length ? z.layout : null;
function customLot(z, cellOf) {   // คืน {html, w, h} หน่วยพิกเซล
  const L = z.layout, placed = new Set(), px = v => (v * UNIT).toFixed(1) + 'px';
  const box = (x, y, w, h) => `left:${px(x)};top:${px(y)};width:${px(w)};height:${px(h)}`;
  let H = L.h, slotsH = '', deco = '', roofs = '';
  const put = (sl, x, y, o, f) => { if (!hasSlot(z, sl)) return; placed.add(normSlot(sl)); slotsH += cellOf(sl, { style: box(x, y, o === 'v' ? SW : SL, o === 'v' ? SL : SW), cls: `lay o-${o} f-${f}` }); };
  const pil = presetKey(z) === 'pilot' && !(L.blocks || []).some(b => String(b.slots[0]) === '12' && b.f === 'l'), shiftX = 1.5;   // ผังที่บันทึกไว้เดิม: แถว 12-20 เส้นจอดอยู่ฝั่งขวา
  if (pil && L.h < 16) H += .8;
  L.blocks.forEach(b => b.slots.forEach((sl, i) => put(sl, b.o === 'v' ? b.x + i * SW : b.x + (pil && b.o === 'h' && b.f === 'r' && (String(b.slots[0]) === '12' ? shiftX : String(b.slots[0]) === '21' ? .2 : 0)), (b.o === 'h' ? b.y + i * SW : b.y) + (pil && b.o === 'h' && String(b.slots[0]) === '21' && b.y < 5 ? 1 : 0) + (pil && b.o === 'v' && String(b.slots[0]) === '27' && b.y < 12.5 ? .8 : 0), b.o, (pil && b.o === 'h' && b.f === 'r' && String(b.slots[0]) === '12' ? 'l' : b.f) || (b.o === 'v' ? 'd' : 'r'))));
  const extra = z.slots.filter(sl => !placed.has(normSlot(sl)));
  if (extra.length) { const per = Math.max(4, Math.floor((L.w - 1) / SW)); extra.forEach((sl, i) => put(sl, .5 + (i % per) * SW, L.h + .6 + Math.floor(i / per) * (SL + .3), 'v', 'u')); H = L.h + .9 + Math.ceil(extra.length / per) * (SL + .3); deco += `<div class="deco label" style="left:${px(.5)};top:${px(L.h + .05)}">ช่องที่ยังไม่อยู่ในผัง</div>`; }
  (L.deco || []).forEach(d => {
    if (d.t === 'roof') roofs += `<div class="deco roof" style="${box(d.x + (pil && Math.abs(d.y - 4.08) < .02 && Math.abs(d.x - 4.78) < .02 ? shiftX : pil && Math.abs(d.y - 4.08) < .02 && Math.abs(d.x - 8.68) < .02 ? .2 : 0), d.y + (pil && Math.abs(d.y - 4.08) < .02 && Math.abs(d.x - 8.68) < .02 ? 1 : 0) + (pil && Math.abs(d.y - 11.88) < .02 && Math.abs(d.x - 9.88) < .02 ? .8 : 0), d.w, d.h)}"></div>`;
    else if (d.t === 'label') deco += `<div class="deco label" style="left:${px(d.x)};top:${px(d.y)}">${esc(d.text)}</div>`;
    else if (d.t === 'fx') deco += `<div class="deco fx ${d.cls}" style="${box(d.x, d.y, d.w, d.h)}"><span>${esc(d.label || '')}</span></div>`;
    else deco += `<div class="deco ${d.t === 'gate' ? 'gate' : 'bldg'}" style="${box(d.x, d.y, d.w, d.h)}"><span>${esc(d.label || '')}</span></div>`;
  });
  return { html: deco + slotsH + roofs, w: L.w * UNIT, h: H * UNIT };
}
/* ---------- ผังโรงงานภาพรวม ----------
   แผนผังแบบสถาปัตย์ วาดตามแบบแปลนโรงงาน ภาพดาวเทียม และจุดที่แผนกระบุ (ตำแหน่งโดยประมาณ ไม่ตามมาตราส่วน) */
const SITE_LOTS = {   // pts = ขอบลานจอด, a = จุดกลางลาน, p = ตำแหน่งป้าย (มีเส้นชี้ถ้าไม่ตรงลาน)
  pilot: { pts: '14,300 146,300 146,492 104,492', a: [96, 380], p: [40, 252], side: 'r' },
  waste: { pts: '664,-138 688,-138 688,14 664,14', a: [676, -62], p: [560, -196], side: 'r' },
  front: { pts: '490,612 660,612 660,668 490,668', a: [575, 640], p: [764, 584], side: 'r' },
  power: { pts: '424,716 560,716 560,848 424,848', a: [492, 782], p: [612, 782], side: 'r' },
  loft: { pts: '996,-160 1078,-160 1078,-40 996,-40', a: [1037, -100], p: [1150, -196], side: 'l' }   // ลาน Loft เหนือประตูหลัง นอกกำแพง ซ้ายของถนนตัดใหม่
};
const siteKey = z => { const k = presetKey(z), n = String(z.name); return k === 'pilot' ? 'pilot' : k === 'waste' ? 'waste' : /2\.2/.test(n) ? 'front' : /ไฟฟ้า/.test(n) ? 'power' : /loft/i.test(n) ? 'loft' : ''; };
function renderSite() {
  const det = $('site'); if (!det) return;
  if (det.dataset.init !== '1') { det.dataset.init = '1'; if (window.innerWidth > 760) det.open = true; }
  // อาคารแบบมองจากด้านบน: หลังคาเมทัลชีทมีลอน + สันหลังคา + เงา
  const B = (x, y, w, h, cls = '', o = {}) => {
    const v = o.v != null ? o.v : h > w, rid = v ? `<line class="ridge" x1="${x + w / 2}" y1="${y + 3}" x2="${x + w / 2}" y2="${y + h - 3}"/>` : `<line class="ridge" x1="${x + 3}" y1="${y + h / 2}" x2="${x + w - 3}" y2="${y + h / 2}"/>`;
    const units = (o.units || []).map(([ux, uy, uw, uh]) => `<rect class="hvac" x="${x + ux}" y="${y + uy}" width="${uw}" height="${uh}" rx="1.5"/>`).join('');
    return `<g class="bd ${cls}"><rect class="bd-r ${v ? 'rv' : 'rh'}" x="${x}" y="${y}" width="${w}" height="${h}" rx="1.5"/>${o.flat ? '' : rid}${units}<rect class="bd-e" x="${x + 2.5}" y="${y + 2.5}" width="${w - 5}" height="${h - 5}" rx="1"/></g>`;
  };
  const L = (x, y, t, cls = '', extra = '') => `<text class="lb ${cls}" x="${x}" y="${y}"${extra}>${t}</text>`;
  const RD = (x, y, w, h) => `<rect class="rd" x="${x}" y="${y}" width="${w}" height="${h}"/>`;
  const CL = (x1, y1, x2, y2) => `<line class="cl" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"/>`;
  const WALL = d => `<path class="w-out" d="${d}"/><path class="w-in" d="${d}"/><path class="w-ht" d="${d}"/>`;
  const GATE = (x1, y1, x2, y2) => `<line class="g-ln" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"/><rect class="g-post" x="${x1 - 5}" y="${y1 - 5}" width="10" height="10"/><rect class="g-post" x="${x2 - 5}" y="${y2 - 5}" width="10" height="10"/>`;
  const PILL = (x, y, t, w) => `<g class="sp-pill"><rect x="${x - w / 2}" y="${y - 13}" width="${w}" height="26" rx="13"/><text x="${x}" y="${y + 1}">${t}</text></g>`;
  const T = (x, y, r = 11) => `<g class="tree"><circle class="t-sh" cx="${x + 3}" cy="${y + 4}" r="${r}"/><circle class="t-c" cx="${x}" cy="${y}" r="${r}"/><circle class="t-h" cx="${x - r * .3}" cy="${y - r * .3}" r="${r * .45}"/></g>`;
  const TROW = (x1, y1, x2, y2, n, r) => Array.from({ length: n }, (_, k) => T(x1 + (x2 - x1) * k / Math.max(1, n - 1), y1 + (y2 - y1) * k / Math.max(1, n - 1), r)).join('');
  const cur = getZone(S.zone), curKey = cur ? siteKey(cur) : '';
  const lots = Object.entries(SITE_LOTS).map(([k, Lt]) => `<polygon class="pk${Lt.soil ? ' soil' : ''} ${k === curKey ? 'on' : ''}" points="${Lt.pts}"/>`).join('');
  const world = `
    <defs>
      <pattern id="spHatch" width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="7" stroke="#B4532F" stroke-width="2.2"/></pattern>
      <pattern id="spGrass" width="22" height="22" patternUnits="userSpaceOnUse"><rect width="22" height="22" fill="#D7E4CC"/><circle cx="5" cy="6" r="1.4" fill="#C6D8B8"/><circle cx="15" cy="15" r="1.2" fill="#C9DABB"/><circle cx="17" cy="4" r=".9" fill="#E3ECDA"/><circle cx="7" cy="17" r="1" fill="#E3ECDA"/></pattern>
      <pattern id="spRoofV" width="7" height="7" patternUnits="userSpaceOnUse"><rect width="7" height="7" fill="#DCE1E6"/><rect width="7" height="2.4" fill="#C9D0D7"/></pattern>
      <pattern id="spRoofH" width="7" height="7" patternUnits="userSpaceOnUse"><rect width="7" height="7" fill="#DCE1E6"/><rect width="2.4" height="7" fill="#C9D0D7"/></pattern>
      <pattern id="spRoofWV" width="7" height="7" patternUnits="userSpaceOnUse"><rect width="7" height="7" fill="#F1DFCF"/><rect width="7" height="2.4" fill="#E3C6AC"/></pattern>
      <pattern id="spRoofCH" width="7" height="7" patternUnits="userSpaceOnUse"><rect width="7" height="7" fill="#E6EFF6"/><rect width="2.4" height="7" fill="#CFDDEA"/></pattern>
      <pattern id="spRoofCV" width="7" height="7" patternUnits="userSpaceOnUse"><rect width="7" height="7" fill="#E6EFF6"/><rect width="7" height="2.4" fill="#CFDDEA"/></pattern>
      <pattern id="spStall" width="11" height="22" patternUnits="userSpaceOnUse"><rect width="11" height="22" fill="#7C848B"/><line x1="0" y1="0" x2="0" y2="22" stroke="#F4F6F7" stroke-width="1.1"/></pattern>
      <pattern id="spStallOn" width="11" height="22" patternUnits="userSpaceOnUse"><rect width="11" height="22" fill="#B0703A"/><line x1="0" y1="0" x2="0" y2="22" stroke="#FFF4E8" stroke-width="1.2"/></pattern>
      <pattern id="spSoil" width="16" height="16" patternUnits="userSpaceOnUse"><rect width="16" height="16" fill="#E8DCC4"/><circle cx="4" cy="5" r="1.3" fill="#B9A27C"/><circle cx="12" cy="11" r="1.1" fill="#B9A27C"/></pattern>
      <pattern id="spOut" width="12" height="12" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="12" stroke="#000" stroke-opacity=".035" stroke-width="5"/></pattern>
      <linearGradient id="spWater" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#8FCFDD"/><stop offset="1" stop-color="#5DA8BE"/></linearGradient>
      <radialGradient id="spClar" cx=".4" cy=".35" r=".7"><stop offset="0" stop-color="#A9DCE6"/><stop offset="1" stop-color="#5E9FB3"/></radialGradient>
      <linearGradient id="spBadge" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#34BDB1"/><stop offset="1" stop-color="#2B7BC4"/></linearGradient>
      <linearGradient id="spBadgeOn" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#FBB040"/><stop offset="1" stop-color="#EF5B24"/></linearGradient>
      <filter id="spSh" x="-10%" y="-10%" width="130%" height="140%"><feDropShadow dx="5" dy="7" stdDeviation="2.6" flood-color="#1B2A36" flood-opacity=".28"/></filter>
      <filter id="spSh2" x="-20%" y="-30%" width="150%" height="180%"><feDropShadow dx="0" dy="4" stdDeviation="5" flood-color="#1B2A36" flood-opacity=".22"/></filter>
    </defs>
    <rect class="land" x="-40" y="-230" width="1340" height="1110"/>
    <path class="yard" d="M-6 60 H124 V290 H-6 Z"/><path class="yard" d="M-6 290 L8 298 L100 500 L232 504 V593 H288 V674 H1082 V58 H-6 Z"/><rect class="yard" x="-40" y="-170" width="1024" height="194"/>
    <rect class="outside" x="-40" y="702" width="1340" height="178"/>
    <path class="water-bk" d="M-70 290 L-10 400 C 30 500, 75 600, 122 710 S 150 820, 162 900"/><path class="water-b" d="M-70 290 L-10 400 C 30 500, 75 600, 122 710 S 150 820, 162 900"/><path class="water" d="M-70 290 L-10 400 C 30 500, 75 600, 122 710 S 150 820, 162 900"/>
    ${RD(62, 22, 1044, 26)}${RD(-40, 678, 1340, 24)}${RD(1086, -230, 20, 252)}${RD(126, 48, 20, 244)}${RD(450, 48, 36, 544)}${RD(664, 48, 28, 626)}${RD(1086, 48, 20, 630)}${RD(146, 262, 144, 22)}${RD(246, 284, 42, 394)}
    ${CL(66, 35, 1104, 35)}${CL(-40, 690, 1300, 690)}${CL(1096, -228, 1096, 676)}${CL(468, 52, 468, 588)}${CL(678, 52, 678, 670)}${CL(267, 290, 267, 672)}${CL(136, 52, 136, 262)}${CL(150, 273, 286, 273)}
    ${TROW(-2, 520, 60, 640, 4, 10)}${TROW(1120, -200, 1120, 640, 13, 11)}${TROW(-20, -205, 960, -205, 23, 9)}${TROW(440, 740, 580, 740, 4, 11)}${TROW(440, 800, 580, 800, 4, 11)}${TROW(190, 870, 400, 870, 6, 8)}
    <g filter="url(#spSh)">
      ${B(-4, -48, 64, 98, '', { flat: 1 })}${B(68, -150, 84, 96)}${B(68, -44, 84, 54, '', { units: [[8, 10, 14, 10], [30, 10, 14, 10]] })}${B(160, -150, 262, 160, '', { units: [[20, 18, 24, 16], [60, 18, 24, 16], [200, 110, 34, 26]] })}${B(500, -150, 158, 162, '', { v: 1, units: [[16, 120, 26, 18]] })}${B(696, -160, 184, 36)}
      <rect class="pond-r" x="696" y="-118" width="184" height="130" rx="3"/>
      ${B(888, -160, 86, 150, 'bins', { flat: 1 })}${B(-4, 60, 124, 230, '', { units: [[14, 20, 20, 14], [14, 190, 20, 14]] })}
      <path class="bd-r rv" d="M150 60 H445 V588 H292 V255 H150 Z"/><path class="bd-e" d="M153 63 H442 V585 H295 V252 H153 Z"/><line class="ridge" x1="368" y1="64" x2="368" y2="584"/><line class="ridge" x1="152" y1="158" x2="292" y2="158"/>
      ${[[180, 80], [330, 90], [400, 220], [330, 380], [400, 500]].map(([x, y]) => `<rect class="hvac" x="${x}" y="${y}" width="26" height="18" rx="1.5"/>`).join('')}
      ${B(148, 300, 94, 172, 'pp', { units: [[20, 20, 18, 14], [56, 130, 18, 14]] })}
      ${B(490, 60, 170, 548, '', { v: 1, units: [[20, 40, 28, 18], [120, 40, 28, 18], [20, 300, 28, 18], [120, 460, 28, 18]] })}
      <path class="bd-r cold rh" d="M708 70 H1076 V612 H966 V205 H708 Z"/><path class="bd-e" d="M711 73 H1073 V609 H969 V202 H711 Z"/><line class="ridge" x1="712" y1="137" x2="1020" y2="137"/><line class="ridge" x1="1021" y1="138" x2="1021" y2="608"/>
      ${B(708, 214, 248, 398, '', { v: 1, units: [[24, 30, 30, 20], [190, 340, 30, 20]] })}
      ${B(381, 601, 62, 59, '', { flat: 1 })}${B(294, 630, 38, 38, 'post', { flat: 1 })}${B(448, 594, 38, 74, '', { flat: 1 })}${B(706, 654, 207, 18, '', { flat: 1 })}
      ${B(181, 712, 237, 142, '', { units: [[20, 20, 26, 18], [180, 100, 26, 18]] })}
    </g>
    <rect class="pond-w" x="702" y="-112" width="172" height="118" rx="2"/>
    ${[[734, -78], [786, -78], [838, -78], [734, -26], [786, -26], [838, -26]].map(([x, y]) => `<circle class="clar" cx="${x}" cy="${y}" r="20"/><circle class="clar-i" cx="${x}" cy="${y}" r="5"/><line class="clar-a" x1="${x - 18}" y1="${y}" x2="${x + 18}" y2="${y}"/>`).join('')}
    ${[[903, -146], [933, -146], [903, -116], [933, -116], [903, -86], [933, -86], [903, -56], [933, -56]].map(([x, y]) => `<circle class="drum" cx="${x + 8}" cy="${y + 8}" r="10"/>`).join('')}
    <rect class="plot" x="160" y="708" width="420" height="150" rx="3"/>
    ${lots}
    ${WALL('M-35 -180 H984 V -3 H1082')}${WALL('M1082 58 V674 H288 V593')}${WALL('M1000 58 H1082')}${WALL('M-6 60 H124 V290 H-6 Z')}${WALL('M-6 290 L8 298 L100 500 L232 504 V593')}${WALL('M232 593 V676')}
    ${GATE(232, 593, 288, 593)}${GATE(1000, -3, 1000, 58)}<rect class="bd-r post" x="988" y="18" width="24" height="34" rx="3"/>
    ${L(291, -66, 'บอยเลอร์', 'lg')}${L(579, -66, 'อาคาร FISH OIL', 'sm')}${L(579, -48, '(ฟิชออย)', 'xs')}${L(788, -142, 'รถยก', 'sm')}${L(788, 22, 'สิ่งแวดล้อม (บ่อบำบัด TUM3)', 'xs')}${L(931, 6, 'ถังปลา', 'xs')}
    ${L(110, -112, 'โกดังเก็บ', 'xs')}${L(110, -96, 'เครื่องจักร', 'xs')}${L(110, -17, 'อาคารสโมค', 'xs')}
    ${L(58, 180, 'หอพัก', 'lg')}${L(296, 120, 'อาคารผลิต 2.1', 'xl')}${L(575, 330, 'อาคารผลิต 2.2', 'xl')}
    ${L(195, 378, 'อาคาร', 'sm')}${L(195, 396, 'PILOT PLANT', 'sm')}${L(860, 104, 'ห้องเย็น', 'xl')}${L(832, 413, 'WH', 'xl')}
    ${L(412, 630, 'ห้องธุรการ', 'xs')}${L(467, 631, 'ห้องช่าง', 'xs', ' transform="rotate(-90 467 631)"')}${L(810, 664, 'สโตร์', 'xs')}${L(28, 1, 'ห้องขยะ', 'sm')}
    ${L(299, 785, 'โกดัง', 'lg')}${L(590, 730, 'นอกรั้วโรงงาน', 'sm out-t', ' style="text-anchor:start"')}
    ${L(40, 560, 'คลอง', 'sm water-t', ' transform="rotate(62 40 560)"')}
    ${PILL(267, 568, 'ประตู', 58)}${PILL(1041, -24, 'ประตูหลัง', 86)}${L(313, 643, 'ป้อม', 'xs')}${L(313, 656, 'รปภ.', 'xs')}${L(1048, 35, 'ป้อม รปภ.', 'xs')}
    
    <g class="north" transform="translate(1256,-188)"><circle r="20"/><path d="M0 -13 L7 7 L0 3 L-7 7 Z"/><text y="-26">N</text></g>
    <g class="sp-legend" transform="translate(1136,96)">
      <rect class="lg-bg" x="0" y="0" width="150" height="196" rx="10"/>
      <g transform="translate(14,28)"><path class="w-out" d="M0 0 H30"/><path class="w-in" d="M0 0 H30"/><path class="w-ht" d="M0 0 H30"/><text x="42" y="5">กำแพง</text></g>
      <g transform="translate(14,64)"><line class="g-ln" x1="0" y1="0" x2="30" y2="0"/><rect class="g-post" x="-5" y="-5" width="10" height="10"/><rect class="g-post" x="25" y="-5" width="10" height="10"/><text x="42" y="5">ประตูรถ</text></g>
      <g transform="translate(14,100)"><rect class="pk" x="0" y="-11" width="30" height="22"/><text x="42" y="5">ลานจอดรถ</text></g>
      <g transform="translate(14,136)"><rect class="bd-r rv" x="0" y="-11" width="30" height="22" rx="2"/><text x="42" y="5">อาคาร</text></g>
      <g transform="translate(14,172)"><rect class="rd" x="0" y="-11" width="30" height="22"/><line class="cl" x1="2" y1="0" x2="28" y2="0"/><text x="42" y="5">ถนน</text></g>
    </g>`;
  const marks = db.zones.map((z, i) => {
    const Lt = SITE_LOTS[siteKey(z)] || { p: [1100, -120 + i * 60], side: 'l' }, [x, y] = Lt.p, o = occupancy(z, S.vDate, S.vFrom, S.vTo), f = Math.max(0, o.cap - o.used), on = z.id === S.zone;
    const w = Math.max(138, z.name.length * 15 + 34), lx = Lt.side === 'l' ? -26 - w : 26;
    const lead = Lt.a && (Lt.a[0] !== x || Lt.a[1] !== y) ? `<line class="mk-lead" x1="${Lt.a[0]}" y1="${Lt.a[1]}" x2="${x}" y2="${y}"/><circle class="mk-dot" cx="${Lt.a[0]}" cy="${Lt.a[1]}" r="5"/>` : '';
    return `${lead}<g class="mk ${on ? 'on' : ''}" data-zone="${esc(z.id)}" role="button" tabindex="0" aria-label="${esc(z.name)} ว่าง ${f} จาก ${o.cap}" transform="translate(${x},${y})">
      <g filter="url(#spSh2)"><rect class="mk-card" x="${lx - 30}" y="-23" width="${w + 30}" height="46" rx="10"/></g>
      <rect class="mk-badge" x="-19" y="-19" width="38" height="38" rx="9"/><text class="mk-p" y="1">P</text>
      <text class="mk-t" x="${lx + 4}" y="-3">${esc(z.name)}</text><text class="mk-s" x="${lx + 4}" y="15"><tspan class="${f ? 'ok' : 'full'}">ว่าง ${f}</tspan> / ${o.cap} ${z.free ? 'คัน' : 'ช่อง'}</text></g>`;
  }).join('');
  $('siteMap').innerHTML = `<svg class="sp" viewBox="-40 -230 1340 1110" role="img" aria-label="ผังโรงงานและตำแหน่งลานจอด"><clipPath id="spClip"><rect x="-40" y="-230" width="1340" height="1110"/></clipPath><g clip-path="url(#spClip)">${world}${marks}
    <text class="note" x="1211" y="316" text-anchor="middle">ตำแหน่งโดยประมาณ</text><text class="note" x="1211" y="332" text-anchor="middle">ไม่ตามมาตราส่วน</text></g></svg>`;
}
/* ลานจอดอิสระที่มีผังจริง (ไม่มีเลขช่อง) เช่น ลาน Loft: วางรถชั่วคราวลงช่องตามลำดับ */
const FREE_PRESETS = {
  loft: () => {   // ตามป้าย "แผนผังการใช้ลานจอดรถ Loft" จอดได้ 98 คัน
    const row = (x, y, n, f) => ({ x, y, n, o: 'v', f }), blocks = [
      row(1.0, .4, 24, 'd'),                                                     // แถวบนติดขอบลาน 24 ช่อง
      row(1.0, 3.9, 8, 'u'), row(3.0, 5.62, 6, 'd'), row(11.4, 3.9, 10, 'u'), row(11.4, 5.62, 10, 'd'),   // กลุ่มกลาง ซ้าย 8+6 ขวา 10+10
      row(3.0, 9.1, 6, 'u'), row(3.0, 10.82, 6, 'd'), row(11.4, 9.1, 10, 'u'), row(11.4, 10.82, 10, 'd'),  // กลุ่มล่าง ซ้าย 6+6 ขวา 10+10
      { x: 25.6, y: 4.3, n: 8, o: 'h', f: 'l' }];                            // แถวแนวตั้งด้านขวา ใต้ป้อม รปภ. ติดแนวต้นไม้ 8 ช่อง
    const deco = [{ t: 'fx', cls: 'dirt', x: -.3, y: -.3, w: 31.2, h: 15 }, { t: 'bldg', x: 25.4, y: .3, w: 2.6, h: 1.6, label: 'ป้อม รปภ.' },
      ...[4.4, 6.5, 8.6, 10.7, 12.8].map(y => ({ t: 'tree', x: 27.6, y, w: 1.2, h: 1.2 })),
      { t: 'lane', x: .45, y: 3.0, w: 22.95, h: 0 }, { t: 'lane', x: .45, y: 8.2, w: 22.95, h: 0 }, { t: 'lane', x: .45, y: 13.5, w: 22.95, h: 0 },
      { t: 'lane', x: .45, y: 3.0, w: 0, h: 10.5 }, { t: 'lane', x: 23.4, y: 3.0, w: 0, h: 10.5 },
      ...[[4.5, 3.0, 'r'], [9.5, 3.0, 'r'], [15, 3.0, 'r'], [20, 3.0, 'r'], [4.5, 8.2, 'l'], [9.5, 8.2, 'l'], [15, 8.2, 'l'], [20, 8.2, 'l'],
        [4.5, 13.5, 'l'], [9.5, 13.5, 'l'], [15, 13.5, 'l'], [20, 13.5, 'l'], [23.4, 5.6, 'd'], [23.4, 10.9, 'd'], [.45, 5.6, 'u'], [.45, 10.9, 'u'],
        [.45, 3.0, 'tl'], [23.4, 3.0, 'tr'], [23.4, 13.5, 'br'], [.45, 13.5, 'bl']].map(([x, y, d]) => ({ t: 'arrow', x, y, d })),
      ];
    return { w: 30.6, h: 14.4, blocks, deco };
  }
};
FREE_PRESETS.front = () => {   // หน้าตึก 2.2: แถบยาวเลียบผนังอาคาร
  const blocks = [{ x: .6, y: 1.8, n: 12, o: 'v', f: 'u' }];
  const deco = [{ t: 'fx', cls: 'bldg-roof', x: 0, y: 0, w: 13.2, h: 1.35, label: 'อาคารผลิต 2.2' },
    { t: 'fx', cls: 'walk', x: 0, y: 1.35, w: 13.2, h: .3 },
    { t: 'fx', cls: 'road', x: 0, y: 3.95, w: 13.2, h: 1.5, label: '' },
    { t: 'arrow', x: 4, y: 4.7, d: 'r' }, { t: 'arrow', x: 10, y: 4.7, d: 'r' }];
  return { w: 13.2, h: 5.45, blocks, deco };
};
FREE_PRESETS.power = () => {   // โรงไฟฟ้า: ลานเล็กหัวมุมถนน 2 แถวหันหน้าเข้าหากัน
  const blocks = [{ x: .5, y: .5, n: 5, o: 'v', f: 'd' }, { x: .5, y: 4.0, n: 5, o: 'v', f: 'u' }];
  const deco = [{ t: 'lane', x: .5, y: 3.11, w: 5, h: 0 },
    { t: 'fx', cls: 'road', x: 5.9, y: 0, w: 1.6, h: 7.9 }, { t: 'fx', cls: 'road', x: 0, y: 6.3, w: 7.5, h: 1.6 },
    { t: 'arrow', x: 6.7, y: 3, d: 'd' }, { t: 'arrow', x: 3, y: 7.1, d: 'l' }];
  return { w: 7.5, h: 7.9, blocks, deco };
};
const freePresetKey = z => z && z.free && /loft/i.test(z.name) ? 'loft' : z && z.free && /2\.2/.test(z.name) ? 'front' : z && z.free && /ไฟฟ้า/.test(z.name) ? 'power' : '';
const freePresetCount = z => FREE_PRESETS[freePresetKey(z)]().blocks.reduce((a, b) => a + b.n, 0);
function freeLot(z, o) {
  const L = FREE_PRESETS[freePresetKey(z)](), px = v => (v * UNIT).toFixed(1) + 'px', box = (x, y, w, h) => `left:${px(x)};top:${px(y)};width:${px(w)};height:${px(h)}`;
  const pos = []; L.blocks.forEach(b => { for (let i = 0; i < b.n; i++) pos.push({ x: b.o === 'v' ? b.x + i * (b.gap || SW) : b.x, y: b.o === 'h' ? b.y + i * SW : b.y, o: b.o, f: b.f, rot: b.rot || 0 }); });
  const n = Math.min(pos.length, Math.max(capOf(z), o.items.length));
  let h = '';
  (L.deco || []).forEach(d => {
    if (d.t === 'tree') h += `<div class="deco tree" style="${box(d.x, d.y, d.w, d.h)}"></div>`;
    else if (d.t === 'fx') h += `<div class="deco fx ${d.cls}" style="${box(d.x, d.y, d.w, d.h)}"><span>${esc(d.label || '')}</span></div>`;
    else if (d.t === 'lane') h += `<div class="deco lane-line ${d.w ? 'lh' : 'lv'}" style="left:${px(d.x)};top:${px(d.y)};${d.w ? 'width:' + px(d.w) : 'height:' + px(d.h)}"></div>`;
    else if (d.t === 'arrow') { const turn = /^(tl|tr|br|bl)$/.test(d.d), rot = { r: 0, d: 90, l: 180, u: 270, tl: 0, tr: 90, br: 180, bl: 270 }[d.d];
      h += `<svg class="deco lane-arrow${turn ? ' turn' : ''}${d.c ? ' ea ea-' + d.c : ''}" style="left:${px(d.x)};top:${px(d.y)};transform:translate(-50%,-50%) rotate(${rot}deg)" viewBox="${turn ? '0 0 32 32' : '0 0 40 20'}" aria-hidden="true">${turn
        ? '<path d="M9 30 V12 Q9 9 12 9 H22" fill="none" stroke="currentColor" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/><path d="M21 1 L31 9 L21 17 Z" fill="currentColor"/>'
        : '<path d="M2 7 H24 V1 L38 10 L24 19 V13 H2 Z" fill="currentColor" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/>'}</svg>`; }
    else if (d.t === 'gate') h += `<div class="deco lot-gate lot-gate-${d.d}" style="left:${px(d.x)};top:${px(d.y)}">${d.d === 'out' ? 'ทางออก' : 'ทางเข้า'}</div>`;
    else if (d.t === 'entry') h += `<div class="deco lot-entry" style="${box(d.x, d.y, d.w, d.h)}"></div>`;
    else h += `<div class="deco bldg booth" style="${box(d.x, d.y, d.w, d.h)}"><span>${esc(d.label || '')}</span></div>`;
  });
  for (let i = 0; i < n; i++) { const p = pos[i]; h += slotHtml(z, { slot: '', temp: o.items[i], idx: i, open: true, later: [] }, { style: box(p.x, p.y, p.o === 'v' ? SW : SL, p.o === 'v' ? SL : SW) + (p.rot ? `;transform:translateZ(1px) rotate(${p.rot}deg);--rot:${p.rot}deg` : ''), cls: `lay o-${p.o} f-${p.f}${p.rot ? ' rot' : ''}`, free: true }); }
  return { html: h, w: L.w * UNIT, h: L.h * UNIT };
}
function lotHtml(z, o) {
  if (freePresetKey(z)) return freeLot(z, o);
  if (validLayout(z)) {
    const by = new Map(o.items.map(i => [normSlot(i.slot), i]));
    const r = customLot(z, (sl, pos) => slotHtml(z, by.get(normSlot(sl)) || { slot: sl, later: [] }, pos));
    return { html: r.html, w: r.w, h: r.h };
  }
  const per = z.perRow;
  let cells;
  if (z.free) {
    const n = Math.max(o.cap, o.items.length);
    cells = Array.from({ length: n }, (_, i) => ({ slot: '', temp: o.items[i], idx: i, open: true, later: [] }));
  } else cells = o.items;
  const rows = []; for (let i = 0; i < cells.length; i += per) rows.push(cells.slice(i, i + per));
  const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  let h = '';
  rows.forEach((r, ri) => {
    if (ri % 2 === 0) h += `<div class="lane"><span class="arrow" style="left:10px">›</span><span class="arrow" style="right:10px">›</span></div>`;
    h += `<div class="prow ${ri % 2 === 0 ? 'up' : 'down'}"><span class="rlabel">${letters[ri] || ri + 1}</span>${r.map(c => slotHtml(z, c)).join('')}</div>`;
  });
  if (rows.length % 2 === 0) h += `<div class="lane"></div>`;   // แถวสุดท้ายหันออกทางถนนด้านล่าง
  return { html: h };
}
const TITLE_RE = /^(คุณ|K\.|ดร\.|ผศ\.|รศ\.|ศ\.|Dr\.?|Mr\.?|Ms\.?|Mrs\.?)\s*(.+)$/;
function tagName(n) {   // แยกคำนำหน้ากับชื่อ: ป้ายแนวตั้งขึ้นคนละบรรทัด ไม่ให้ชื่อขาดกลางคำ
  const k = khun(firstName(n)), m = k.match(TITLE_RE);
  return m ? `<i class="tp">${esc(m[1])}</i><b class="tnn">${esc(short(m[2], 13))}</b>` : `<b class="tnn">${esc(short(k, 15))}</b>`;
}
function slotPlan(z, sl, d) {   // กำหนดการล่วงหน้าของช่อง นับจากวันที่ดู
  if (!z || z.free || !sl) return [];
  const k = normSlot(sl), out = [], P = db.permanent.filter(p => p.active);
  const zTxt = (zid, s) => zid === z.id ? `ช่อง ${esc(s)}` : `${esc(zoneName(zid))} ช่อง ${esc(s)}`;
  const h = P.find(p => permOn(p, d) && zoneOn(p, d) === z.id && normSlot(slotOn(p, d)) === k);
  if (h && hasMove(h) && d < h.move.date && h.zone === z.id && normSlot(h.slot) === k) out.push({ d: h.move.date, t: 'mv', p: h, html: `<b>ถึง ${fmtDate(addDays(h.move.date, -1))}</b> ${esc(khun(h.name))} แล้วย้ายไป${zTxt(moveZone(h), h.move.slot)}` });
  else if (h && h.endDate) out.push({ d: h.endDate, t: 'out', p: h, html: `<b>ถึง ${fmtDate(h.endDate)}</b> ${esc(khun(h.name))} (คืนช่องอัตโนมัติ)` });
  P.filter(q => q !== h && hasMove(q) && moveZone(q) === z.id && normSlot(q.move.slot) === k && d < q.move.date && permOn(q, q.move.date)).forEach(q => out.push({ d: q.move.date, t: 'in', p: q, html: `<b>ตั้งแต่ ${fmtDate(q.move.date)}</b> ${esc(khun(q.name))} ย้ายมาจาก${zTxt(q.zone, q.slot)}${q.endDate ? ' ถึง ' + fmtDate(q.endDate) : ''}` }));
  db.queue.filter(e => e.assign && e.assign.zone === z.id && normSlot(e.assign.slot) === k && d < e.assign.date).forEach(e => out.push({ d: e.assign.date, t: 'in', p: e, html: `<b>ตั้งแต่ ${fmtDate(e.assign.date)}</b> ${esc(khun(e.name))} จอดต่อ (จองจากคิวรอ)` }));
  return out.sort((a, b) => a.d.localeCompare(b.d));
}
const planBox = (z, sl, d) => { const l = slotPlan(z, sl, d); return l.length ? `<div class="plan-box"><h4>📅 กำหนดการช่องนี้</h4><ul>${l.map(x => `<li>${x.html}</li>`).join('')}</ul></div>` : ''; };
function slotBadge(z, c, d) {
  if (!c.slot || z.free) return '';
  const l = slotPlan(z, c.slot, d); if (!l.length) return '';
  const x = l.find(y => y.t !== 'in') || l[0];
  const txt = x.t === 'mv' ? `→ ${moveZone(x.p) === z.id ? '' : String(zoneName(moveZone(x.p))).split(/\s+/)[0].slice(0, 5) + ' '}${x.p.move.slot} · ${dShort(x.d)}` : x.t === 'out' ? `ออก ${dShort(x.d)}` : `${short(khun(firstName(x.p.name)), 12)} เข้า ${dShort(x.d)}`;
  const [t1, t2] = txt.split(' · '); return `<span class="pbadge ${x.t === 'out' ? 'out' : 'mv'}">${esc(t1)}${t2 ? `<br>${esc(t2)}` : ''}</span>`;
}
function slotHtml(z, c, pos) {
  const sel = S.sel && ((S.sel.slot != null && !z.free && normSlot(S.sel.slot) === normSlot(c.slot) && S.sel.zone === z.id) || (S.sel.idx != null && z.free && S.sel.idx === c.idx && S.sel.zone === z.id && !c.temp)
    || (S.sel.temp && c.temp && c.temp.id === S.sel.temp) || (S.sel.perm && c.perm && c.perm.id === S.sel.perm));
  const hl = S.hl && ((c.temp && c.temp.id === S.hl) || (c.perm && c.perm.id === S.hl));
  const tg = c.slot ? tagOf(z, c.slot) : '';
  const cls = ['slot', pos ? pos.cls : '', tg ? 't-' + tg : '', c.open ? 'open' : '', c.perm ? 'perm' : c.temp ? 'temp' : 'free', c.temp && !c.perm && c.temp.kind === EXEC_KIND ? 'k-exec' : c.temp && !c.perm && c.temp.kind === VIP_KIND ? 'k-vip' : '', c.later && c.later.length && !c.perm && !c.temp ? 'later' : '', sel ? 'sel' : '', hl ? 'hl' : ''].filter(Boolean).join(' ');
  const pop = (c.temp && c.temp.id === S.pop) || (c.perm && c.perm.id === S.pop) ? ' pop' : '';
  let inner = `<span class="num">${esc(c.slot || '')}</span>${tg ? `<span class="stag">${tg === 'vip' ? 'VIP' : 'ผบ.'}</span>` : ''}${c.slot ? lblHtml(z, c.slot) : ''}`, label;
  if (c.perm) { inner += `<svg class="car perm${pop}" viewBox="0 0 40 72" aria-hidden="true"><use href="#car"/></svg><span class="tag">${c.slot ? `<i class="tn">${esc(c.slot)}</i>` : ''}<span class="tnm">${tagName(c.perm.name)}</span><small>${esc(c.perm.plate)}</small></span>`; label = `ช่อง ${c.slot} ระยะยาว ${c.perm.name} ทะเบียน ${c.perm.plate}`; }
  else if (c.temp && pos && pos.free) { inner += `<svg class="car temp${pop}" viewBox="0 0 40 72" aria-hidden="true"><use href="#car"/></svg><span class="tag temp ftag"><span class="tnm"><b class="tnn">${esc(c.temp.plate || '')}</b><i class="tp">${esc(short(String(c.temp.name || '').replace(/^(บจ\.|บริษัท|หจก\.)\s*/, '').replace(/\s*จำกัด.*$/, ''), 9))}</i></span></span>`; label = `${c.temp.name} ${c.temp.plate}`; }
  else if (c.temp) { inner += `<svg class="car temp${pop}" viewBox="0 0 40 72" aria-hidden="true"><use href="#car"/></svg><span class="tag temp">${c.slot ? `<i class="tn">${esc(c.slot)}</i>` : ''}<span class="tnm">${esc(short(firstName(c.temp.name), 12))}</span><small>${esc(c.temp.from)}–${esc(c.temp.to)}</small></span>`; label = `${c.slot ? 'ช่อง ' + c.slot : 'จอดอิสระ'} ชั่วคราว ${c.temp.name} ${c.temp.from}-${c.temp.to}`; }
  else { if (sel) inner += '<i class="ghost"></i>'; label = `${c.slot ? 'ช่อง ' + c.slot : 'ที่ว่าง'} ว่าง${c.later && c.later.length ? ' มีจองช่วงเวลาอื่น' : ''}`; }
  const data = c.perm ? `data-act="sel-perm" data-id="${esc(c.perm.id)}"` : c.temp ? `data-act="sel-temp" data-id="${esc(c.temp.id)}"` : z.free ? `data-act="sel-open" data-idx="${c.idx}"` : `data-act="sel-slot" data-slot="${esc(c.slot)}"`;
  if (tg) label += ' ' + TAG_TXT[tg];
  inner += slotBadge(z, c, S.vDate);
  return `<button type="button" class="${cls}" ${data} ${pos ? `style="${pos.style}"` : ''} aria-label="${esc(label)}" aria-pressed="${!!sel}">${inner}</button>`;
}
function layoutStage() {
  const st = $('stage'), sz = $('sizer'), lot = $('lot'); if (!lot) return;
  const W = lot.offsetWidth, H = lot.offsetHeight, avail = Math.max(260, st.clientWidth - 16);
  const grow = S.view3d ? 1.22 : 1, minFit = window.innerWidth <= 760 ? 0.62 : 0.3, fit = Math.max(minFit, Math.min(1.15, avail / (W * grow)));   // มือถือไม่ย่อจนกดยาก ให้เลื่อนซ้ายขวาแทน
  const k = S.view3d ? Math.cos(52 * Math.PI / 180) * 1.08 : 1;
  const availH = window.innerWidth > 760 ? Math.max(320, window.innerHeight - 150) : 1e9, fitH = (availH - (S.view3d ? 80 : 30)) / (H * k);   // จอคอม: ผังลานพอดีความสูงจอ เห็นทั้งลานโดยไม่ต้องเลื่อน
  const s = Math.max(minFit, Math.min(fit, fitH)) * S.zoom;
  lot.style.setProperty('--s', s.toFixed(3));
  sz.style.width = Math.max(avail, W * s * grow + 24) + 'px';
  sz.style.height = Math.ceil(H * s * k + (S.view3d ? 80 : 30)) + 'px';
  st.classList.toggle('notags', s < 0.55);
  if (S.hl) { const el = lot.querySelector('.slot.hl'); if (el) setTimeout(() => el.scrollIntoView({ block: 'nearest', inline: 'center', behavior: 'smooth' }), 50); }
}

/* ---------- แผงรายละเอียด ---------- */
function renderPanel(z, o) {   // ผังเต็มจอ: แผงรายละเอียดลอยขึ้นเมื่อแตะช่อง/รถ ไม่ได้เลือกก็ซ่อน
  const p = $('panel'); p.classList.remove('off'); renderPanelInner(z, o);
  if (!p.classList.contains('off')) p.insertAdjacentHTML('afterbegin', '<button type="button" class="p-close" data-act="p-close" aria-label="ปิด">✕</button>');
  guardTrim(p);
  layoutStage();   // การ์ดเปิด/ปิดแล้วความกว้างผังเปลี่ยน: ย่อผังให้พอดีที่เหลือ
}
function renderPanelInner(z, o) {
  const p = $('panel'), sel = S.sel;
  const win = `${fmtDate(S.vDate)} ${S.vFrom}–${S.vTo} น.`;
  const histBtn = (kind, id) => `<button class="btn ghost sm" data-act="hist" data-kind="${kind}" data-id="${esc(id)}">ประวัติการแก้ไข</button>`;
  const otherList = (list, title) => list.length ? `<div class="p-list"><h4>${title}</h4><ul>${list.map(t => `<li><span>${esc(t.from)}–${esc(t.to)} ${esc(short(t.name, 22))}</span><button class="link" data-act="sel-temp" data-id="${esc(t.id)}">ดู</button></li>`).join('')}</ul></div>` : '';
  if (sel && sel.perm) {
    const r = permAt(S.vDate).find(x => x.id === sel.perm); if (!r) { S.sel = null; return renderPanelInner(z, o); }
    p.innerHTML = `<div class="p-slot">${esc(slotOn(r, S.vDate))}</div><div class="p-zone">${esc(zoneName(zoneOn(r, S.vDate)))}${lblHtml(getZone(zoneOn(r, S.vDate)), slotOn(r, S.vDate), 'plbl')}</div>
      <p class="p-st"><span class="status st-perm">ช่องประจำ ระยะยาว</span> ${tagOf(getZone(r.zone), r.slot) === 'exec' ? '<span class="status st-exec">ผู้บริหาร</span>' : ''}</p>
      <dl><dt>ชื่อ</dt><dd>${esc(r.name)}</dd><dt>ทะเบียน</dt><dd>${esc(r.plate)}</dd>${isGuard ? '' : `<dt>รหัส</dt><dd>${esc(r.empId)}</dd>`}
      ${isGuard ? '' : `<dt>ฝ่าย / แผนก</dt><dd>${esc([...new Set([r.division, r.dept].filter(Boolean))].join(' / ') || '—')}</dd>`}</dl>${planBox(getZone(zoneOn(r, S.vDate)), slotOn(r, S.vDate), S.vDate)}
      ${r.fromQueue ? `<div class="p-actions"><button class="btn pri" data-act="q-edit" data-id="${esc(r.qid)}">แก้ไข</button><button class="btn ghost" data-act="q-unreserve" data-id="${esc(r.qid)}">คืนช่อง</button>${isGuard ? '' : `<button class="btn ghost" data-act="notice" data-kind="queue" data-id="${esc(r.qid)}">แจ้งช่อง</button>`}</div><p class="p-upd">เริ่มใช้ช่อง ${fmtDate((db.queue.find(x => x.id === r.qid) || { assign: {} }).assign.date)}</p>` : `<div class="p-actions"><button class="btn pri" data-act="edit-perm" data-id="${esc(r.id)}">แก้ไข</button><button class="btn ghost" data-act="toggle-perm" data-id="${esc(r.id)}">คืนช่อง</button>${isGuard ? '' : `<button class="btn ghost" data-act="notice" data-kind="perm" data-id="${esc(r.id)}">แจ้งช่อง</button>`}${histBtn('perm', r.id)}</div>
      <p class="p-upd">แก้ไขล่าสุด ${fmtTs(r.updatedAt)}${r.updatedBy ? ' · ' + esc(r.updatedBy) : ''}</p>`}`;
    return;
  }
  if (sel && sel.temp) {
    const t = db.temp.find(x => x.id === sel.temp); if (!t) { S.sel = null; return renderPanelInner(z, o); }
    const st = tStatus(t), zz = getZone(t.zone);
    const others = db.temp.filter(x => x.id !== t.id && x.zone === t.zone && onDay(x, S.vDate) && t.slot && normSlot(x.slot) === normSlot(t.slot) && isLiveOn(x, S.vDate));
    p.innerHTML = `<div class="p-slot">${esc(t.slot || (zz && zz.free ? 'จอดอิสระ' : 'ยังไม่ระบุช่อง'))}</div><div class="p-zone">${esc(zoneName(t.zone))}</div>
      <p style="margin-top:10px"><span class="status st-${st}">${ST_TXT[st]}</span></p>
      <dl><dt>ชื่อ / บริษัท</dt><dd>${esc(t.name)}</dd><dt>ประเภท</dt><dd>${esc(t.kind || 'ชั่วคราว')}</dd><dt>ทะเบียน</dt><dd>${esc(t.plate)}</dd>
      <dt>เวลาที่ขอใช้</dt><dd>${fmtRange(t)}<br>${esc(t.from)}–${esc(t.to)} น.${isMulti(t) && !isRep(t) ? ' ทุกวัน' : ''}</dd>${t.note ? `<dt>หมายเหตุ</dt><dd>${esc(t.note)}</dd>` : ''}
      <dt>บันทึกโดย</dt><dd>${esc(t.createdBy || '—')}<br><span class="muted">${fmtTs(t.createdAt)}</span></dd></dl>
      <div class="p-actions"><button class="btn pri" data-act="edit-temp" data-id="${esc(t.id)}">แก้ไข / ย้ายช่อง</button>${isLive(t) ? `<button class="btn ghost" data-act="cancel-temp" data-id="${esc(t.id)}">ยกเลิกการจอง</button>` : ''}${histBtn('temp', t.id)}</div>
      ${otherList(others, 'จองช่องนี้ช่วงอื่นในวันเดียวกัน')}`;
    return;
  }
  if (sel && (sel.slot != null || sel.idx != null) && sel.zone === z.id) {
    const it = z.free ? null : o.items.find(i => normSlot(i.slot) === normSlot(sel.slot));
    const later = it ? it.later : [];
    const tg = z.free ? '' : tagOf(z, sel.slot), canTemp = z.free || tempSlotsOf(z).some(x => normSlot(x) === normSlot(sel.slot)), canPerm = isPermZone(z) && !tg && !later.length;
    p.innerHTML = `<div class="p-slot">${esc(z.free ? 'ที่ว่าง' : sel.slot)}</div><div class="p-zone">${esc(z.name)}${z.free ? '' : lblHtml(z, sel.slot, 'plbl')}</div>
      <p style="margin-top:10px"><span class="status st-free">ว่าง ${esc(win)}</span> ${tg ? `<span class="status st-${tg}">ช่อง${TAG_TXT[tg]}</span>` : ''}</p>${z.free ? '' : planBox(z, sel.slot, S.vDate)}
      <p class="muted" style="margin-top:10px;font-size:.92rem">${z.free ? 'พื้นที่นี้จอดอิสระ ไม่ระบุเลขช่อง' : tg ? `ช่องนี้สำหรับ${tg === 'vip' ? 'ลูกค้า VIP' : 'ผู้บริหาร'} (รับทั้งลูกค้า VIP และผู้บริหาร) จองตามช่วงเวลาที่เลือกไว้ด้านบน` : canTemp ? 'แตะ "จองช่องนี้" เพื่อกรอกข้อมูลผู้จอด ช่วงเวลาใช้ตามที่เลือกไว้ด้านบน' : tg === 'exec' ? 'ช่องประจำสำหรับผู้บริหารระดับสูง' : `ช่องนี้เป็นช่องประจำพนักงาน รถชั่วคราวให้จองที่ ${db.zones.filter(x => x.free).map(x => x.name).join(' หรือ ')}`}</p>
      <div class="p-actions">${canTemp ? `<button class="btn pri" data-act="book-here">${tg ? 'จองช่องนี้ (VIP / ผู้บริหาร)' : 'จอง' + (z.free ? 'พื้นที่นี้' : 'ช่องนี้')}</button>` : ''}${canPerm ? `<button class="btn ${canTemp ? 'ghost' : 'pri'}" data-act="perm-here">ลงทะเบียน${tg === 'exec' ? 'ผู้บริหาร' : 'พนักงาน'}ในช่องนี้</button>` : ''}</div>
      ${otherList(later, 'มีจองช่องนี้ช่วงเวลาอื่น')}`;
    return;
  }
  // ยังไม่เลือก: ซ่อนแผง (ผังเต็มจอ) ดูว่าเป็นของใครให้แตะรถ หรือค้นจากช่องหารถด้านบน
  p.innerHTML = ''; p.classList.add('off');
}

function keepScroll(fn) { const y = window.scrollY, st = $('stage'), h = st && st.offsetHeight; if (st && h) st.style.minHeight = h + 'px'; fn(); window.scrollTo(0, y); requestAnimationFrame(() => { window.scrollTo(0, y); if (st) st.style.minHeight = ''; }); }
const selKey = v => v ? JSON.stringify([v.perm || '', v.temp || '', v.zone || '', v.slot || '', v.idx == null ? '' : v.idx]) : '';
function selPick(v) {   // แตะรถ/ช่อง: แตะซ้ำคันเดิม = ปิดการ์ด, หน้าไม่กระโดด
  S.sel = selKey(S.sel) === selKey(v) ? null : v;
  keepScroll(renderMap);
}
function peekPanel() {   // จอเล็ก: เลื่อนให้เห็นรายละเอียดช่องที่เพิ่งแตะ
  return;   // แผงลอยอยู่บนผังแล้ว ไม่ต้องเลื่อนหน้า
  const p = $('panel'), r = p.getBoundingClientRect();
  if (r.top > window.innerHeight - 160) window.scrollBy({ top: r.top - window.innerHeight + Math.min(r.height, 300) + 90, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
}
/* ---------- หารถ ---------- */
function findMatches(q) {
  q = q.trim().toLowerCase(); if (q.length < 1) return [];
  const np = normPlate(q);
  const hit = (name, plate) => String(name).toLowerCase().includes(q) || (np && normPlate(plate).includes(np));
  const a = db.permanent.filter(p => p.active && hit(p.name, p.plate)).map(p => ({ k: 'perm', r: p }));
  const b = db.temp.filter(t => isLive(t) && hit(t.name, t.plate)).sort((x, y) => (x.date + x.from).localeCompare(y.date + y.from)).map(t => ({ k: 'temp', r: t }));
  return a.concat(b).slice(0, 12);
}
function renderFind() {
  const list = findMatches($('findQ').value), el = $('findList');
  if (!$('findQ').value.trim()) { el.hidden = true; return; }
  el.hidden = false;
  el.innerHTML = list.length ? list.map(({ k, r }) => `<button type="button" data-act="goto-${k}" data-id="${esc(r.id)}"><b>${esc(r.plate)}</b> ${esc(r.name)}<div class="fl-sub">${esc(zoneName(r.zone))} ${r.slot ? 'ช่อง ' + esc(r.slot) : ''} ${k === 'perm' ? '(ช่องประจำ)' : `${fmtRange(r)} ${esc(r.from)}–${esc(r.to)}`}</div></button>`).join('')
    : '<div class="fl-sub" style="padding:10px 12px">ไม่พบรถที่ตรงกับคำค้น</div>';
}
function gotoRec(k, id) {
  const r = k === 'perm' ? db.permanent.find(x => x.id === id) : db.temp.find(x => x.id === id); if (!r) return;
  S.zone = r.zone;
  if (k === 'temp') { S.vDate = focusDate(r); S.vFrom = r.from; S.vTo = r.to; S.follow = false; }
  S.sel = k === 'perm' ? { perm: id } : { temp: id }; S.hl = id;
  $('findList').hidden = true; S.tab = 'map'; saveUi(); renderAll();
  setTimeout(() => { if (S.hl === id) { S.hl = null; } }, 4000);
}

/* ---------- แผ่นฟอร์มจอง ---------- */
let sheetMode = 'one', sheetDates = [], calMonth = '';
let bType = 'temp', bEdit = null, sheetWd = [], sheetNth = 0, sheetMove = '', sheetMoveZone = '';
let execMode = 'type';
/* พิมพ์ชื่อ/ทะเบียน แล้วระบบแนะนำจากทะเบียนรถ PILOT (เฉพาะประเภท ผู้บริหาร / ลูกค้า VIP) กดเลือกเพื่อเติมชื่อ+ทะเบียน */
const sugRole = () => $('bKind').value === EXEC_KIND ? 'exec' : $('bKind').value === VIP_KIND ? 'vip' : '';
let sugIdx = -1, sugList = [];
function sugPool(role) {   // แหล่งข้อมูลแนะนำ: ผู้บริหาร/VIP = ทะเบียน PILOT ตามประเภท · ประเภทอื่น = ทะเบียน PILOT + ช่องประจำ + ประวัติจองเดิม
  const seen = new Set(), out = [], add = (name, plate, src) => { const k = normPlate(plate); if (!name || !plate || plate === PLATE_WAIT || String(plate).includes(',') || seen.has(k)) return; seen.add(k); out.push({ name, plate, src }); };
  db.reg.filter(r => regSt(r) !== 'exp' && (!role || r.role === role)).forEach(r => add(r.name, r.plate, role ? '' : 'ทะเบียน PILOT'));
  if (!role) { db.permanent.filter(p => p.active).forEach(p => add(p.name, p.plate, 'ช่องประจำ')); [...db.temp].sort((x, y) => String(y.date).localeCompare(String(x.date))).forEach(t => add(t.name, t.plate, 'เคยจอง')); }
  return out;
}
function syncExecPick() {
  const role = bType !== 'perm' ? sugRole() : '', n = role ? sugPool(role).length : 0, lbl = role === 'exec' ? 'ผู้บริหาร' : 'ลูกค้า VIP';
  $('bSugHint').hidden = bType === 'perm';
  $('bSugHint').textContent = role ? (n ? `พิมพ์ชื่อหรือทะเบียน ระบบจะแนะนำจากทะเบียนรถ PILOT (${lbl} ${n} รายการ) แล้วกดเลือกได้ หรือพิมพ์เองก็ได้` : `ยังไม่มี${lbl}ในทะเบียนรถ PILOT พิมพ์เองได้เลย`) : 'พิมพ์ชื่อหรือทะเบียน ระบบจะแนะนำจากข้อมูลเดิม (ทะเบียน PILOT / ช่องประจำ / เคยจอง) แล้วกดเลือกได้';
  hideSug();
}
function hideSug() { sugList = []; sugIdx = -1; ['bSugN', 'bSugP'].forEach(i => { const e = $(i); if (e) { e.hidden = true; e.innerHTML = ''; } }); }
function showSug(inputId) {
  if (bType === 'perm') return hideSug();
  const role = sugRole(), box = $(inputId === 'bName' ? 'bSugN' : 'bSugP'), other = $(inputId === 'bName' ? 'bSugP' : 'bSugN'); other.hidden = true;
  const val = $(inputId).value, tok = inputId === 'bPlate' ? val.split(',').pop().trim() : val.trim(), raw = tok.toLowerCase(), qp = normPlate(raw).toLowerCase();
  if (!role && !raw) { box.hidden = true; box.innerHTML = ''; sugList = []; return; }
  sugList = sugPool(role).filter(r => !raw || String(r.name).toLowerCase().includes(raw) || (qp && normPlate(r.plate).toLowerCase().includes(qp))).sort((x, y) => String(x.name).localeCompare(String(y.name), 'th')).slice(0, 8);
  sugIdx = -1; if (!sugList.length) { box.hidden = true; box.innerHTML = ''; return; }
  const mark = (t, q) => { t = String(t); const i = q ? t.toLowerCase().indexOf(q) : -1; return i < 0 ? esc(t) : esc(t.slice(0, i)) + '<mark>' + esc(t.slice(i, i + q.length)) + '</mark>' + esc(t.slice(i + q.length)); };
  box.innerHTML = `<div class="sug-h">${role ? 'เชื่อมกับทะเบียนรถ PILOT' : 'แนะนำจากข้อมูลเดิม'} · กดเลือกเพื่อเติมชื่อและทะเบียน</div>` + sugList.map((r, i) => `<button type="button" class="sug-i" data-i="${i}"><b>${mark(r.name, inputId === 'bName' ? raw : '')}</b><span>${inputId === 'bPlate' && raw ? mark(r.plate, raw) : esc(r.plate)}${r.src ? ` <em>${esc(r.src)}</em>` : ''}</span></button>`).join('');
  box.hidden = false;
}
function pickSug(i) {
  const r = sugList[i]; if (!r) return;
  const multi = $('bPlate').value.includes(',') && document.activeElement === $('bPlate');
  if (multi) { const parts = $('bPlate').value.split(','); parts[parts.length - 1] = ' ' + r.plate; $('bPlate').value = parts.join(',').replace(/^\s+/, ''); hideSug(); refreshSheetSlots(); return; }
  $('bName').value = r.name; $('bPlateW').checked = false; syncPlateW(); $('bPlate').value = r.plate; hideSug(); refreshSheetSlots();
}
function syncPlateW() { const w = $('bPlateW').checked && bType !== 'perm'; $('bPlate').disabled = w; $('bPlate').required = !w; if (w) $('bPlate').value = ''; $('bPlateW').parentElement.hidden = bType === 'perm'; }
function openSheet(o = {}) {
  bEdit = o.edit || null; bType = o.type || 'temp';
  const r = bEdit;
  $('bId').value = r ? r.id : '';
  $('bName').value = r ? r.name : ''; $('bPlate').value = r && !r.platePending ? r.plate : ''; $('bPlateW').checked = !!(r && r.platePending); syncPlateW();
  $('bKind').innerHTML = KINDS.concat(VIP_KIND).map(k => `<option>${esc(k)}</option>`).join('');
  $('bKind').value = r && r.kind ? r.kind : KINDS[0];
  $('bDate').value = r && r.date ? r.date : (o.date || S.vDate); $('bDate').min = r ? '' : today();
  sheetMode = !r ? 'one' : isPick(r) ? 'pick' : isRep(r) ? 'week' : isMulti(r) ? 'range' : 'one'; sheetDates = isPick(r) ? [...r.dates] : []; calMonth = ((sheetDates[0] || (r && r.date) || o.date || S.vDate || today())).slice(0, 7);
  sheetWd = r && isRep(r) && !isPick(r) ? [...r.wd] : []; sheetNth = r && isRep(r) && !isPick(r) && r.nth ? r.nth : 0; $('bDateTo').value = r && isMulti(r) && !isOpen(r) ? dEnd(r) : ''; $('bDateTo').min = $('bDate').value;
  $('bFrom').value = r && r.from ? r.from : (o.from || S.vFrom); $('bTo').value = r && r.to ? r.to : (o.to || S.vTo);
  $('bNote').value = r ? (r.note || '') : '';
  $('bEnd').value = r && r.endDate ? r.endDate : ''; $('bMoveDate').value = r && hasMove(r) ? r.move.date : ''; sheetMove = r && hasMove(r) ? r.move.slot : ''; sheetMoveZone = r && hasMove(r) ? moveZone(r) : ''; $('bEnd').min = $('bMoveDate').min = addDays(today(), 1);
  $('bSince').value = r && r.since ? r.since : ''; $('bPNote').value = r && r.pnote ? r.pnote : '';
  $('bEmp').value = r ? (r.empId || '') : ''; $('bDept').value = r ? (r.dept || '') : ''; $('bDiv').value = r ? (r.division || '') : '';
  sheetZone = r ? r.zone : (o.zone || (bType === 'temp' ? ((db.zones.find(z => z.free) || {}).id || S.zone) : S.zone)); sheetSlot = r ? (r.slot || '') : (o.slot != null ? o.slot : '');
  if (isGuard || !can('perm.manage')) bType = 'temp';
  $('bByWrap').hidden = !isGuard; $('bBy').required = isGuard;
  if (isGuard) { const c = curShift(), rec = recentInspectors(); $('bBy').value = inspectorFor(c.date, c.sh) || ''; $('bByList').innerHTML = rec.map(n => `<option value="${esc(n)}">`).join(''); }
  const pb = document.querySelector('#bType [data-type="perm"]'); if (pb) pb.hidden = isGuard || !can('perm.manage');
  setSheetType(bType, true);
  $('bErr').hidden = true; $('sheet').hidden = false; document.body.style.overflow = 'hidden';
  setTimeout(() => $('bName').focus(), 30);
}
let sheetZone = null, sheetSlot = '';
function setSheetType(t, keep) {
  bType = t; const perm = t === 'perm', editing = !!bEdit;
  document.querySelectorAll('#bType button').forEach(b => { b.setAttribute('aria-pressed', b.dataset.type === t); b.disabled = editing && b.dataset.type !== t; });
  document.querySelectorAll('.g-temp').forEach(g => { g.hidden = perm; }); syncPlateW();
  document.querySelectorAll('.g-perm').forEach(g => { g.hidden = !perm; });
  $('bNameLbl').textContent = perm ? 'ชื่อ-นามสกุล พนักงาน' : 'ชื่อ-นามสกุล / บริษัท';
  $('bTitle').textContent = editing ? (perm ? 'แก้ไขช่องประจำพนักงาน' : 'แก้ไขการจองชั่วคราว') : (perm ? 'ลงทะเบียนช่องประจำพนักงาน' : 'บันทึกการจองชั่วคราว');
  $('bSubmit').textContent = editing ? 'บันทึกการแก้ไข' : (perm ? 'ลงทะเบียน' : 'บันทึกการจอง');
  const list = perm ? db.zones.filter(isPermZone) : db.zones.filter(z => acceptsTemp(z) || (bEdit && z.id === bEdit.zone));
  if (!list.some(z => z.id === sheetZone)) sheetZone = list[0] ? list[0].id : null;
  $('bZone').innerHTML = list.map(z => `<option value="${esc(z.id)}">${esc(z.name)}${z.free ? ' (จอดอิสระ)' : !perm && isPermZone(z) ? ' (ช่อง VIP)' : ''}</option>`).join('');
  $('bZone').value = sheetZone || '';
  if (!keep) sheetSlot = '';
  refreshSheetSlots();
}
function dpickTo(b, d0) {   // วันสุดท้ายของปุ่มเลือกจำนวนวัน
  if (b.dataset.d) return addDays(d0, +b.dataset.d);
  const dt = toD(d0); dt.setUTCMonth(dt.getUTCMonth() + (+b.dataset.m)); return addDays(new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(dt), -1);
}
function sheetRange() {   // ช่วงวันที่ในฟอร์ม ตามรูปแบบการจองที่เลือก
  const m = sheetMode, to = $('bDateTo').value;
  if (m === 'pick') { const ds = [...new Set(sheetDates)].sort(); return ds.length > 1 ? { date: ds[0], dateTo: ds[ds.length - 1], dates: ds } : { date: ds[0] || $('bDate').value, dateTo: '' }; }
  const date = $('bDate').value;
  if (m === 'one') return { date, dateTo: '' };
  return { date, dateTo: to && to > date ? to : '', ...(m === 'week' && sheetWd.length && sheetWd.length < 7 ? { wd: [...sheetWd], ...(sheetNth ? { nth: sheetNth } : {}) } : {}) };
}
function syncMode() {
  const m = sheetMode, perm = bType === 'perm';
  const vis = (id, on) => { const e = $(id); if (e) e.hidden = !on; };
  vis('bModeRow', !perm); vis('bDateTo_w', m === 'range' || m === 'week'); vis('bDpickWrap', m === 'range'); vis('bWpickWrap', m === 'week'); vis('bNthWrap', m === 'week'); vis('bCalWrap', m === 'pick'); vis('bDate_w', m !== 'pick');
  document.querySelectorAll('#bMode [data-m]').forEach(x => x.setAttribute('aria-selected', x.dataset.m === m));
  $('bDateLbl').textContent = m === 'one' ? 'วันที่' : 'วันที่เริ่ม';
  $('bDateToLbl').innerHTML = m === 'week' ? 'ถึงวันที่ <small class="muted">(ไม่ใส่ = ไม่มีกำหนด)</small>' : 'ถึงวันที่';
  if (m === 'pick') { sheetDates = sheetDates.filter(d => d >= today() || (bEdit && bEdit.dates && bEdit.dates.includes(d))); if (sheetDates.length) $('bDate').value = [...sheetDates].sort()[0]; renderCal(); }
  if (m !== 'week') $('bNth').value = '0';
}
function renderCal() {
  const el = $('bCal'); if (!el) return;
  const [y, mo] = calMonth.split('-').map(Number), first = `${calMonth}-01`, pad = dow(first), set = new Set(sheetDates);
  let h = `<div class="cal-h"><button type="button" data-act="cal-nav" data-n="-1" aria-label="เดือนก่อน">‹</button><b>${TH_MON[mo - 1]} ${y + 543}</b><button type="button" data-act="cal-nav" data-n="1" aria-label="เดือนถัดไป">›</button></div><div class="cal-g">${['อา', 'จ', 'อ', 'พ', 'พฤ', 'ศ', 'ส'].map(x => `<i>${x}</i>`).join('')}${'<span></span>'.repeat(pad)}`;
  for (let d = first; d.slice(0, 7) === calMonth; d = addDays(d, 1)) h += `<button type="button" data-act="cal-day" data-d="${d}" class="${set.has(d) ? 'on' : ''}${d === today() ? ' td' : ''}"${d < today() && !set.has(d) ? ' disabled' : ''}>${+d.slice(8)}</button>`;
  el.innerHTML = h + '</div>';
}
// ช่องที่ว่างทุกวันในช่วงที่เลือก
function freeSlotsRange(z, rg, from, to, exceptId) {
  const days = daysOf(rg, today()); if (!days.length) days.push(nextDay(rg) || rg.date);
  return days.reduce((acc, d) => { const f = new Set(freeSlotsFor(z, d, from, to, exceptId).map(normSlot)); return acc.filter(s => f.has(normSlot(s))); }, tempSlotsOf(z));
}
function maxUsedRange(z, rg, from, to, exceptId) {   // จำนวนรถสูงสุดในวันใดวันหนึ่งของช่วง (พื้นที่จอดอิสระ)
  const days = daysOf(rg, today()); if (!days.length) days.push(nextDay(rg) || rg.date);
  let mx = 0, at = days[0]; days.forEach(d => { const n = occupancy(z, d, from, to).items.filter(t => t.id !== exceptId).length; if (n > mx) { mx = n; at = d; } }); return { mx, at, n: days.length };
}
function refreshSheetSlots() {
  document.querySelectorAll('.tpick:not(.dpick) button').forEach(x => x.classList.toggle('on', x.dataset.f === $('bFrom').value && x.dataset.t === $('bTo').value));
  const z = getZone($('bZone').value), perm = bType === 'perm', id = $('bId').value;
  const rg = sheetRange(), date = rg.date, from = $('bFrom').value, to = $('bTo').value;
  $('bDateTo').min = date || today();
  syncMode();
  const rep = isRep(rg), multi = !!rg.dateTo || rep, nd = rg.dateTo && !rep ? dayCount(rg) : 1;
  document.querySelectorAll('.wpick button').forEach(x => x.setAttribute('aria-pressed', sheetWd.includes(+x.dataset.w)));
  $('bNth').value = String(sheetNth);
  { const n = rep ? daysOf(rg).length : nd; $('bDays').textContent = sheetMode === 'pick' ? (sheetDates.length ? `เลือกแล้ว ${sheetDates.length} วัน` : 'แตะวันที่ในปฏิทินเพื่อเลือก (เลือกได้หลายวัน)') : sheetMode === 'week' ? (sheetWd.length ? `${wdTxt(rg)} · ${rg.dateTo ? 'รวม ' + n + ' ครั้ง' : 'ไม่มีกำหนดสิ้นสุด'}` : 'เลือกวันในสัปดาห์') : sheetMode === 'range' ? (rg.dateTo ? `รวม ${nd} วัน${nd > MAX_DAYS ? ` (เกิน ${MAX_DAYS} วัน)` : ''}` : 'ระบุวันสุดท้าย') : ''; }
  document.querySelectorAll('.dpick button').forEach(x => x.classList.toggle('on', x.dataset.d === '0' ? !multi : rg.dateTo && rg.dateTo === dpickTo(x, date)));
  const cur = sheetSlot;
  $('bSlotWrap').hidden = !!(z && z.free);
  let list = [];
  if (z && !z.free) list = perm ? permFreeSlots(z, id) : (multi ? freeSlotsRange(z, rg, from, to, id) : freeSlotsFor(z, date, from, to, id));
  if (cur && z && hasSlot(z, cur) && !list.some(s => normSlot(s) === normSlot(cur))) list = [cur, ...list];   // ช่องที่เลือกไว้ ให้ตรวจตอนบันทึก
  $('bSlot').innerHTML = (perm || (z && isPermZone(z)) ? '<option value="">เลือกหมายเลขช่อง</option>' : '<option value="">ยังไม่ระบุช่อง</option>') + list.map(s => `<option value="${esc(s)}">ช่อง ${esc(s)}${tagOf(z, s) ? ' (' + TAG_TXT[tagOf(z, s)] + ')' : ''}</option>`).join('');
  $('bSlot').value = list.find(s => normSlot(s) === normSlot(cur)) || '';
  const slot = $('bSlot').value;
  if (perm) refreshPlan(z, id, slot);
  const vipZone = !perm && z && isPermZone(z);   // PILOT PLANT: รถชั่วคราวได้เฉพาะลูกค้า VIP
  [...$('bKind').options].forEach(o => { o.hidden = vipZone ? !VIP_OK.includes(o.value) : o.value === VIP_KIND && !(bEdit && bEdit.kind === VIP_KIND); });
  if (vipZone) { if (!VIP_OK.includes($('bKind').value)) $('bKind').value = isExecSlot(z, slot) ? EXEC_KIND : VIP_KIND; } else if ($('bKind').value === VIP_KIND && !(bEdit && bEdit.kind === VIP_KIND)) $('bKind').value = KINDS[0];
  $('bKind').disabled = false; syncExecPick();
  if (z) {
    if (z.free) { if (multi) { const m = maxUsedRange(z, rg, from, to, id); $('bHint').textContent = `${z.name} จอดอิสระ ช่วงที่เลือก วันที่มีรถมากที่สุด ${m.mx}/${capOf(z)} คัน (${fmtDate(m.at)})`; } else { const o = occupancy(z, date, from, to); $('bHint').textContent = `${z.name} จอดอิสระ ช่วงเวลานี้มีรถ ${o.used}/${o.cap} คัน`; } }
    else $('bHint').textContent = perm ? `ช่องที่ให้เป็นช่องประจำได้ ${permFreeSlots(z, id).length} จาก ${permSlotsOf(z).length} ช่อง${tagOf(z, slot) === 'exec' ? ' (ช่องนี้สำหรับผู้บริหาร)' : ''}` : `ช่วง ${from || '--:--'}–${to || '--:--'} ${multi ? 'ว่างทุกวัน' : 'ว่าง'} ${list.filter(x => normSlot(x) !== normSlot(cur) || freeSlotsFor(z, date, from, to, id).some(y => normSlot(y) === normSlot(x))).length} จาก ${tempSlotsOf(z).length} ช่อง${vipZone ? ' VIP' : ''}`;
  } else $('bHint').textContent = '';
  $('bPicked').innerHTML = z ? `<b>${esc(z.free ? 'P' : (slot || '?'))}</b><span>${esc(z.name)}${z.free ? ' จอดอิสระ' : slot ? '' : ' (ยังไม่เลือกช่อง)'}<br>${perm ? 'ช่องประจำ ทุกวัน' : `${rep ? esc(fmtRange(rg)) : rg.dateTo ? `${fmtDate(date)} – ${fmtDate(rg.dateTo)} (${nd} วัน)` : fmtDate(date)} ${esc(from)}–${esc(to)} น.`}</span>` : '';
}
function bumpable(z, id, sl, md) {   // ช่องที่มีคนประจำอยู่ แต่ให้คนเดิมคืนช่องก่อนวันย้ายได้: คืนคนนั้น ไม่งั้น null
  const d0 = md || addDays(today(), 1), k = normSlot(sl);
  const segs = permHolders(z.id, null, id).filter(g => normSlot(g.s) === k && g.b >= d0);
  if (!segs.length || new Set(segs.map(g => g.id)).size !== 1 || segs.some(g => g.a >= d0)) return null;
  const h = db.permanent.find(p => p.id === segs[0].id);
  if (!h || hasMove(h) || db.temp.some(t => t.zone === z.id && normSlot(t.slot) === k && isLive(t) && dEnd(t) >= d0)) return null;
  return h;
}
function refreshPlan(z0, id, slot) {
  const md = $('bMoveDate').value, end = $('bEnd').value, nm = khun($('bName').value.trim() || 'พนักงาน');
  const pz = db.zones.filter(x => isPermZone(x));
  if (!sheetMoveZone || !pz.some(x => x.id === sheetMoveZone)) sheetMoveZone = z0 ? z0.id : '';
  $('bMoveZone').innerHTML = pz.map(x => `<option value="${esc(x.id)}">${esc(x.name)}${z0 && x.id === z0.id ? ' (ที่เดิม)' : ''}</option>`).join('');
  $('bMoveZone').value = sheetMoveZone;
  const z = getZone(sheetMoveZone) || z0, same = z && z0 && z.id === z0.id;
  let ml = z ? permFreeSlots(z, id, md || addDays(today(), 1)).filter(s => !same || normSlot(s) !== normSlot(slot)) : [];
  const busy = z ? permSlotsOf(z).filter(s => (!same || normSlot(s) !== normSlot(slot)) && !ml.some(x => normSlot(x) === normSlot(s))).map(s => ({ s, h: bumpable(z, id, s, md) })).filter(x => x.h) : [];
  if (sheetMove && z && hasSlot(z, sheetMove) && !ml.some(s => normSlot(s) === normSlot(sheetMove)) && !busy.some(x => normSlot(x.s) === normSlot(sheetMove))) ml = [sheetMove, ...ml];
  const outD = md ? fmtDate(addDays(md, -1)) : 'วันก่อนย้าย';
  $('bMoveSlot').innerHTML = '<option value="">ไม่ย้าย</option>'
    + (ml.length ? `<optgroup label="ช่องว่าง">${ml.map(s => `<option value="${esc(s)}">ช่อง ${esc(s)} (ว่าง)</option>`).join('')}</optgroup>` : '')
    + (busy.length ? `<optgroup label="ช่องที่มีคนจอด (คนเดิมจะคืนช่องให้อัตโนมัติ)">${busy.map(x => `<option value="${esc(x.s)}">ช่อง ${esc(x.s)} · ${esc(khun(x.h.name))} (ใช้ถึง ${outD})</option>`).join('')}</optgroup>` : '');
  const all = [...ml, ...busy.map(x => x.s)];
  $('bMoveSlot').value = all.find(s => normSlot(s) === normSlot(sheetMove)) || '';
  const mv = $('bMoveSlot').value, n = $('bPlanNote'), parts = [];
  if (mv && md) parts.push(`${esc(nm)} จอดช่อง ${esc(slot || '?')} ถึง ${fmtDate(addDays(md, -1))} → ย้ายไป${same ? '' : ' ' + esc(z.name) + ' '}ช่อง ${esc(mv)} ตั้งแต่ ${fmtDate(md)} · ช่อง ${esc(slot || '?')} ว่างให้คนอื่นตั้งแต่ ${fmtDate(md)}`);
  else if (mv) parts.push('เลือกวันที่ย้ายด้วย');
  else if (md) parts.push('เลือกช่องที่จะย้ายไปด้วย');
  const bh = mv && z ? bumpable(z, id, mv, md) : null;
  if (bh && md) parts.push(`${esc(khun(bh.name))} (ช่อง ${esc(mv)} ตอนนี้) จะใช้ช่องได้ถึง ${fmtDate(addDays(md, -1))} แล้วคืนช่องอัตโนมัติ`);
  if (end) parts.push(`ใช้ช่องได้ถึง ${fmtDate(end)} แล้วคืนช่องอัตโนมัติ`);
  const bad = (mv && !md) || (!mv && md) || (mv && md && end && md > end);
  if (mv && md && end && md > end) parts.push('วันที่ย้ายต้องไม่เกินวันสุดท้ายที่ใช้ช่อง');
  n.hidden = !parts.length; n.classList.toggle('err', !!bad); n.innerHTML = parts.join('<br>');
}
function closeSheet() { $('sheet').hidden = true; document.body.style.overflow = ''; bEdit = null; }
async function submitSheet(e) {
  e.preventDefault(); $('bErr').hidden = true;
  const id = $('bId').value, btn = $('bSubmit');
  const show = m => { $('bErr').textContent = m; $('bErr').hidden = false; };
  btn.disabled = true;
  try {
    if (bType === 'perm') {
      const old = id ? db.permanent.find(p => p.id === id) : null;
      const rec = { ...(old || {}), id: id || uid(), name: $('bName').value.trim(), empId: $('bEmp').value.trim(), plate: fmtPlates($('bPlate').value), dept: $('bDept').value.trim(), division: $('bDiv').value.trim(), zone: $('bZone').value, slot: $('bSlot').value, active: old ? old.active : true, since: $('bSince').value || '', pnote: $('bPNote').value.trim() };
      const end = $('bEnd').value, mv = $('bMoveSlot').value, md = $('bMoveDate').value, mzv = $('bMoveZone').value || rec.zone;
      if ((mv && !md) || (!mv && md)) throw new UserErr(mv ? 'เลือกวันที่ย้ายช่องด้วย' : 'เลือกช่องที่จะย้ายไปด้วย');
      if (end && end < today() && end !== (old && old.endDate)) throw new UserErr('วันสุดท้ายที่ใช้ช่องผ่านไปแล้ว ถ้าคืนช่องวันนี้ ใช้ปุ่ม "คืนช่อง"');
      if (end) rec.endDate = end; else delete rec.endDate;
      if (mv && md) { if (md <= today()) rec.zone = mzv, rec.slot = mv, delete rec.move; else rec.move = { ...(mzv !== rec.zone ? { zone: mzv } : {}), slot: mv, date: md }; } else delete rec.move;
      const plan = [end && `วันสุดท้าย ${fmtDate(end)}`, hasMove(rec) && `ย้ายไป${moveZone(rec) !== rec.zone ? zoneName(moveZone(rec)) + ' ' : ''}ช่อง ${rec.move.slot} ตั้งแต่ ${fmtDate(rec.move.date)}`].filter(Boolean).join(', ');
      if (old) touch(rec, 'แก้ไขข้อมูล' + (plan ? ` (${plan})` : '') + (old.zone !== rec.zone || old.slot !== rec.slot ? ` · ย้ายช่อง ${zoneName(old.zone)} ${old.slot} → ${zoneName(rec.zone)} ${rec.slot}` : ''), old.zone !== rec.zone || old.slot !== rec.slot ? { mv: { fz: zoneName(old.zone), fs: old.slot, tz: zoneName(rec.zone), ts: rec.slot } } : null); else stamp(rec, 'ลงทะเบียนช่องประจำ' + (plan ? ` (${plan})` : ''));
      const bz = getZone(moveZone(rec)), bh = hasMove(rec) && bz ? bumpable(bz, rec.id, rec.move.slot, rec.move.date) : null;
      if (bh) {   // ช่องปลายทางยังมีคนประจำ: ให้คนเดิมใช้ถึงวันก่อนย้ายแล้วคืนช่องเอง
        const he = addDays(rec.move.date, -1), hr = { ...bh, endDate: bh.endDate && bh.endDate < he ? bh.endDate : he };
        touch(hr, `กำหนดคืนช่อง ${fmtDate(hr.endDate)} เพราะ ${rec.name} ย้ายมาช่อง ${rec.move.slot}`);
        await savePerm(hr, bh);
      }
      await savePerm(rec, old);
      done(rec, 'perm', old ? 'บันทึกการแก้ไขแล้ว' : 'ลงทะเบียนช่องประจำแล้ว');
    } else {
      if (isGuard) { const c = curShift(), v = $('bBy').value.trim().replace(/\s+/g, ' '); if (!v) { show('กรุณาใส่ชื่อ รปภ. ผู้บันทึก'); $('bBy').focus(); return; } setInspector(v, c.date, c.sh); }
      const old = id ? db.temp.find(t => t.id === id) : null, z = getZone($('bZone').value);
      const pend = $('bPlateW').checked, rec = { ...(old || {}), id: id || uid(), name: $('bName').value.trim(), plate: pend ? PLATE_WAIT : fmtPlates($('bPlate').value), zone: $('bZone').value, slot: z && z.free ? '' : $('bSlot').value,
        date: $('bDate').value, from: $('bFrom').value, to: $('bTo').value, kind: $('bKind').value, note: $('bNote').value.trim(), cancelled: old ? !!old.cancelled : false };
      if (pend) rec.platePending = true; else delete rec.platePending;
      if (sheetMode === 'week' && !sheetWd.length) { show('เลือกวันในสัปดาห์อย่างน้อย 1 วัน'); return; }
      if (sheetMode === 'pick' && !sheetDates.length) { show('แตะเลือกวันที่ในปฏิทินอย่างน้อย 1 วัน'); return; }
      if (sheetMode === 'pick' && sheetDates.length > 60) { show('เลือกวันเองได้สูงสุด 60 วัน'); return; }
      if (sheetMode === 'range' && !sheetRange().dateTo) { show('ระบุวันสุดท้าย (ถึงวันที่)'); return; }
      const srg = sheetRange(); if (srg.dates) rec.dates = srg.dates; else delete rec.dates; if (srg.dateTo) rec.dateTo = srg.dateTo; else delete rec.dateTo; if (srg.wd) rec.wd = srg.wd; else delete rec.wd; if (srg.nth) rec.nth = srg.nth; else delete rec.nth; if (isRep(rec)) rec.date = nextDay(rec) || rec.date;
      if (z && isPermZone(z) && !VIP_OK.includes(rec.kind)) rec.kind = VIP_KIND;
      if (!old && rec.date < today()) throw new UserErr('เลือกวันที่ย้อนหลังไม่ได้');
      if ((sheetMode === 'range' || sheetMode === 'week') && $('bDateTo').value && $('bDateTo').value < rec.date) throw new UserErr('วันสุดท้ายต้องไม่ก่อนวันเริ่ม');
      if (!isRep(rec) && dayCount(rec) > MAX_DAYS) throw new UserErr(`จองต่อเนื่องได้สูงสุด ${MAX_DAYS} วัน (ประมาณ 6 เดือน)`);
      const e = lastDay(rec);
      if ((!old || old.date !== rec.date || lastDay(old) !== e || old.to !== rec.to) && (e < today() || (e === today() && rec.to && rec.to <= nowHM()))) throw new UserErr('เวลาออกผ่านไปแล้ว เลือกเวลาออกที่ยังไม่ถึง หรือเลือกวันอื่น');
      if (old) touch(rec, old.zone !== rec.zone || old.slot !== rec.slot ? `แก้ไข/ย้ายไป ${zoneName(rec.zone)} ${rec.slot || ''}`.trim() : 'แก้ไขข้อมูล'); else stamp(rec, 'สร้างการจอง');
      await saveTemp(rec, old);
      done(rec, 'temp', old ? 'บันทึกการแก้ไขแล้ว' : 'บันทึกการจองแล้ว');
    }
  } catch (err) { if (err instanceof UserErr) show(err.message); else { console.error(err); show('บันทึกไม่สำเร็จ ลองอีกครั้ง'); } }
  finally { btn.disabled = false; }
}
function done(rec, k, msg) {
  closeSheet(); toast(msg);
  S.zone = rec.zone; S.sel = k === 'perm' ? { perm: rec.id } : { temp: rec.id }; S.pop = rec.id;
  if (k === 'temp') { S.vDate = focusDate(rec); if (!overlap(rec.from, rec.to, S.vFrom, S.vTo)) { S.vFrom = rec.from; S.vTo = rec.to; S.follow = false; } }
  scheduleRender();
}

/* ---------- วันนี้ ---------- */
function todayRows() {   // รายการของวันที่และสถานที่ที่เลือก
  const d = S.tDate, fz = S.tZone || '';
  return db.temp.filter(t => onDay(t, d) && (!fz || t.zone === fz));
}
function renderToday() {
  const d = S.tDate; $('tDate').value = d;
  const zs = db.zones.filter(z => acceptsTemp(z) || db.temp.some(t => t.zone === z.id));
  if (S.tZone && !zs.some(z => z.id === S.tZone)) S.tZone = '';
  $('tZone').innerHTML = '<option value="">ทุกสถานที่</option>' + zs.map(z => `<option value="${esc(z.id)}">${esc(z.name)}</option>`).join(''); $('tZone').value = S.tZone || '';
  const list = todayRows().sort((a, b) => a.from.localeCompare(b.from));
  const active = list.filter(t => !t.cancelled), nowN = list.filter(t => dayStatus(t, d) === 'now').length;
  const zLabel = S.tZone ? zoneName(S.tZone) : 'ทุกสถานที่';
  $('todayLead').textContent = `${d === today() ? 'วันนี้ ' : ''}${fDL.format(toD(d))}`;
  if (!list.length) { $('todayBody').innerHTML = `<div class="empty">ไม่มีรถเข้าจอด${S.tZone ? ' ที่' + esc(zLabel) : ''} วันที่ ${fmtDate(d)}<br><button class="btn pri" data-act="new-temp">+ บันทึกคำขอ</button></div>`; return; }
  const RANK = { now: 0, today: 1, upcoming: 1, expired: 2, cancelled: 3 };
  const zones = db.zones.filter(z => list.some(t => t.zone === z.id));
  // สรุปจำนวนรถต่อสถานที่ (สำหรับแคปหน้าจอส่ง รปภ.)
  const one = zones.length === 1;
  const tbl = zones.map(z => { const rows = active.filter(t => t.zone === z.id); return `${one ? '' : `<tr class="ds-zone"><th colspan="4">${esc(z.name)} <small>${rows.length} คัน</small></th></tr>`}${rows.map((t, i) => `<tr><td class="nw">${i + 1}.</td><td class="nw"><b>${esc(t.plate)}</b></td><td>${esc(t.name)}${t.slot ? ` <small>ช่อง ${esc(t.slot)}</small>` : ''}${isRep(t) ? ` <small>(${esc(repBadge(t))})</small>` : isMulti(t) ? ` <small>(ถึง ${fmtDate(dEnd(t))})</small>` : ''}</td><td class="nw">${esc(t.from)}–${esc(t.to)}</td></tr>`).join('')}`; }).join('');
  const sum = `<div class="day-sum"><div class="day-sum-h"><b>รถขอเข้าจอด ${esc(zLabel)}</b><span>${fDL.format(toD(d))}</span></div>
    <div class="day-sum-g">${one ? '' : zones.map(z => { const n = active.filter(t => t.zone === z.id).length; return `<div class="ds"><b>${n}</b><span>${esc(z.name)}${z.free ? ` <small>/ จุ ${capOf(z)} คัน</small>` : ''}</span></div>`; }).join('')}
    <div class="ds tot"><b>${active.length}</b><span>${one ? `คัน ที่${esc(zLabel)}${zones[0].free ? ` <small>(จุ ${capOf(zones[0])} คัน)</small>` : ''}` : 'รวมทุกสถานที่ (คัน)'}${d === today() && nowN ? ` <small>จอดอยู่ตอนนี้ ${nowN}</small>` : ''}</span></div></div>
    ${active.length ? `<table class="ds-tbl"><thead><tr><th></th><th>ทะเบียน</th><th>ชื่อ / บริษัท</th><th>เวลา</th></tr></thead><tbody>${tbl}</tbody></table>` : ''}
    <p class="ds-foot">แคปหน้าจอส่วนนี้ส่ง รปภ. ได้เลย หรือกด "คัดลอกข้อความ" แล้ววางใน LINE</p></div>
    <h3 class="ds-detail">รายละเอียดคำขอ</h3>`;
  $('todayBody').innerHTML = sum + zones.map(z => {
    const rows = list.filter(t => t.zone === z.id).sort((a, b) => RANK[dayStatus(a, d)] - RANK[dayStatus(b, d)] || a.from.localeCompare(b.from));
    return `<div class="zone-block"><h3>${esc(z.name)} <small>${rows.filter(t => !t.cancelled).length} คัน</small></h3>${rows.map(t => {
      const st = dayStatus(t, d);
      return `<div class="req ${st}"><div class="req-time">${esc(t.from)}<br><span class="muted" style="font-size:.85em">ถึง ${esc(t.to)}</span></div>
        <div><div class="req-name">${esc(t.name)} <span class="status st-${st}">${ST_TXT[st]}</span>${isRep(t) ? ` <span class="status st-multi st-rep">${repBadge(t)}</span>` : isMulti(t) ? ` <span class="status st-multi">จองต่อเนื่อง ถึง ${fmtDate(dEnd(t))}</span>` : ''}</div>
        <div class="req-sub">${esc(t.kind || '')} ทะเบียน <b>${esc(t.plate)}</b> ${z.free ? 'จอดอิสระ' : t.slot ? 'ช่อง ' + esc(t.slot) : 'ยังไม่ระบุช่อง'}${t.note ? '<br>' + esc(t.note) : ''}</div>
        <div class="req-sub noprint">บันทึกโดย ${esc(t.createdBy || '—')} ${fmtTs(t.createdAt)}</div></div>
        <div class="req-act noprint"><button class="link" data-act="goto-temp" data-id="${esc(t.id)}">ดูในผัง</button><button class="link" data-act="edit-temp" data-id="${esc(t.id)}">แก้ไข</button>${isLive(t) ? `<button class="link" data-act="cancel-temp" data-id="${esc(t.id)}">ยกเลิก</button>` : ''}<button class="link danger" data-act="del-temp" data-id="${esc(t.id)}">ลบ</button></div></div>`;
    }).join('')}</div>`;
  }).join('');
  guardTrim($('todayBody'));
}
function todayText() {   // ข้อความสรุปสำหรับวางใน LINE ส่ง รปภ.
  const d = S.tDate, list = todayRows().filter(t => !t.cancelled).sort((a, b) => a.from.localeCompare(b.from));
  const out = [`รถขอเข้าจอด ${fDL.format(toD(d))}${S.tZone ? ' (' + zoneName(S.tZone) + ')' : ''} รวม ${list.length} คัน`];
  db.zones.filter(z => list.some(t => t.zone === z.id)).forEach(z => {
    const rows = list.filter(t => t.zone === z.id);
    out.push('', `■ ${z.name} ${rows.length} คัน`);
    rows.forEach((t, i) => out.push(`${i + 1}. ${t.plate}  ${t.name}  ${t.from}–${t.to}${t.slot ? '  ช่อง ' + t.slot : ''}${isRep(t) ? '  (' + repBadge(t) + ')' : isMulti(t) ? '  (ถึง ' + fmtDate(dEnd(t)) + ')' : ''}`));
  });
  return out.join('\n');
}

/* ---------- ตรวจเช็คประจำวัน (แทนแบบฟอร์มกระดาษ) ----------
   เอกสาร chk_<zone>_<date> (วันละ 1 ครั้งต่อสถานที่) : { zone, date, items: { <ช่อง>: { slot, r, seen, note, exp:{name,plate}, by, at } } }
   r = ok (มีรถ ทะเบียนตรง) / wrong (ทะเบียนไม่ตรง หรือมีรถอื่นจอดช่องว่าง) / none (ไม่มีรถจอด หรือว่างตามปกติ) */
const ckKey = sl => 's_' + normSlot(sl).replace(/[^a-z0-9฀-๿]/g, '_');
// แยกตามกะ: กะกลางวัน 07:00–19:00 (id เดิม chk_<zone>_<date>) / กะกลางคืน 19:00–07:00 (chk_<zone>_<date>_n) กะกลางคืนนับเป็นวันที่เริ่มกะ
const SHIFTS = { d: { name: 'กะกลางวัน', time: '07:00–19:00' }, n: { name: 'กะกลางคืน', time: '19:00–07:00' } };
const curShift = () => { const n = nowHM(); return n < '07:00' ? { date: addDays(today(), -1), sh: 'n' } : { date: today(), sh: n < '19:00' ? 'd' : 'n' }; };
const shiftKey = (d, sh) => `${d}_${sh}`;
const isFutureShift = (d, sh) => { const c = curShift(); return shiftKey(d, sh) > shiftKey(c.date, c.sh); };
const ckId = (z, d, sh = 'd') => `chk_${z}_${d}${sh === 'n' ? '_n' : ''}`;
const ckShiftOf = c => c.shift || (/_n$/.test(c.id) ? 'n' : 'd');
const ckDocOf = (zid, d, sh) => db.checks.find(c => c.id === ckId(zid, d, sh));
/* ชื่อผู้ตรวจ: ใส่เองตอนเริ่มตรวจ เครื่องจำไว้เฉพาะกะนั้น (บัญชี guard01 ใช้ร่วมกันได้หลายคน) */
const INS_KEY = 'parking_inspector', INS_RECENT = 'parking_inspector_recent';
function inspectorFor(d, sh) { try { const o = JSON.parse(localStorage.getItem(INS_KEY) || '{}'); return o.k === shiftKey(d, sh) && o.u === (user && user.email) ? o.name : ''; } catch (e) { return ''; } }
function recentInspectors() { try { return JSON.parse(localStorage.getItem(INS_RECENT) || '[]'); } catch (e) { return []; } }
function setInspector(name, d, sh) {
  try {
    localStorage.setItem(INS_KEY, JSON.stringify({ name, k: shiftKey(d, sh), u: user && user.email }));
    localStorage.setItem(INS_RECENT, JSON.stringify([name, ...recentInspectors().filter(x => x !== name)].slice(0, 8)));
  } catch (e) {}
  S.inspector = { name, k: shiftKey(d, sh) };
}
async function askInspector(force, d = S.cDate, sh = S.cShift, opt = {}) {
  const k = shiftKey(d, sh);
  if (!force) { const cur = (S.inspector && S.inspector.k === k && S.inspector.name) || inspectorFor(d, sh); if (cur) { S.inspector = { name: cur, k }; return cur; } }
  const rec = recentInspectors(), pre = (S.inspector && S.inspector.name) || (!isGuard && by()) || '';
  const pr = openDialog({ title: opt.title || 'ชื่อผู้ตรวจ', body: `<p>${SHIFTS[sh].name} (${SHIFTS[sh].time}) วันที่ ${fmtDate(d)}</p>
    <form id="insForm" style="margin-top:10px"><label class="f"><span>ชื่อ-นามสกุล ผู้ตรวจ</span><input id="insName" maxlength="40" required autocomplete="off" list="insList" value="${esc(pre)}" placeholder="เช่น สมศักดิ์ ใจดี"></label>
    <datalist id="insList">${rec.map(n => `<option value="${esc(n)}">`).join('')}</datalist>
    ${rec.length ? `<div class="ins-recent">${rec.map(n => `<button type="button" class="btn ghost sm" data-ins="${esc(n)}">${esc(n)}</button>`).join('')}</div>` : ''}</form>
    <p class="muted" style="margin-top:8px;font-size:.88em">ชื่อนี้จะอยู่ในผลตรวจทุกช่องของกะนี้ เปลี่ยนคนตรวจกลางกะได้ที่ปุ่ม "เปลี่ยนผู้ตรวจ"</p>`,
    buttons: [{ label: 'ยกเลิก', value: false }, { label: opt.ok || 'เริ่มตรวจ', value: true, cls: 'pri' }] });
  const inp = $('insName'); if (inp) { inp.focus(); inp.select(); }
  const ok = await pr;
  const v =String(($('insName') || {}).value || '').trim().replace(/\s+/g, ' ');
  if (!ok) return '';
  if (!v) { toast('กรุณาใส่ชื่อผู้ตรวจ'); return ''; }
  setInspector(v, d, sh); return v;
}
const CK_TXT = { ok: 'มีรถ ทะเบียนตรง', wrong: 'ทะเบียนไม่ตรง', none: 'ไม่มีรถจอด' };
const ckLabel = (r, owned) => !r ? 'ยังไม่ตรวจ' : owned ? CK_TXT[r] : r === 'none' ? 'ว่าง' : 'มีรถอื่นจอด';
function expectedAt(z, sl, date) {   // ใครควรจอดช่องนี้ในวันนั้น
  const p = permAt(date).find(x => zoneOn(x, date) === z.id && permOn(x, date) && normSlot(slotOn(x, date)) === normSlot(sl));
  if (p) return { name: p.name, plate: p.plate, kind: 'perm', id: p.id };
  const t = db.temp.filter(x => !x.cancelled && x.zone === z.id && onDay(x, date) && normSlot(x.slot) === normSlot(sl)).sort((a, b) => a.from.localeCompare(b.from));
  if (t.length) return { name: t.map(x => x.name).join(', '), plate: t.map(x => x.plate).join(', '), kind: 'temp', time: t.map(x => `${x.from}–${x.to}`).join(', ') };
  return null;
}
const ckDoc = () => ckDocOf(S.cZone, S.cDate, S.cShift);
const ckEditable = () => can('check.do') && !isFutureShift(S.cDate, S.cShift) && (isAdmin || S.cDate >= addDays(today(), -1));   // ยังไม่ถึงกะแก้ไม่ได้ / แก้ย้อนหลังได้ 1 วัน ผู้ดูแลแก้ได้ทุกวัน
function sortSlots(list) { return list.slice().sort((a, b) => String(a).localeCompare(String(b), undefined, { numeric: true })); }
function renderCheck() {
  const zs = db.zones.filter(z => !z.free), isL = S.cZone === LOFT_OPT;
  if (!isL && !zs.some(z => z.id === S.cZone)) S.cZone = zs[0] ? zs[0].id : null;
  const lz = loftZone();
  $('cZone').innerHTML = zs.map(z => `<option value="${esc(z.id)}">${esc(z.name)}</option>`).join('') + `<option value="${LOFT_OPT}">${esc(lz.name)}</option>`; $('cZone').value = S.cZone || '';
  $('chkMain').hidden = isL; $('loftBody').hidden = !isL; $('cDate').hidden = isL; $('cShift').hidden = isL;
  if (isL) { $('cLead').textContent = 'ลาน Loft: นับจำนวนรถที่จอดอยู่ช่วงเช้า/บ่าย และบัตรสูญหาย (ไม่ตรวจรายช่อง)'; return renderLoft(); }
  if (!S.cShift) { const c = curShift(); S.cDate = c.date; S.cShift = c.sh; }
  $('cDate').value = S.cDate; $('cDate').max = today(); $('cShift').value = S.cShift;
  const z = getZone(S.cZone);
  if (!z) { $('cStage').innerHTML = '<div class="empty" style="margin:20px">ยังไม่มีสถานที่ที่มีเลขช่อง</div>'; $('cPanel').innerHTML = ''; $('cTable').innerHTML = ''; $('cProg').innerHTML = ''; return; }
  const doc = ckDoc(), items = (doc && doc.items) || {}, slots = sortSlots(z.slots);
  const res = sl => (items[ckKey(sl)] || {}).r || '';
  const cnt = { ok: 0, wrong: 0, none: 0 }; slots.forEach(sl => { const r = res(sl); if (r) cnt[r]++; });
  const done = cnt.ok + cnt.wrong + cnt.none, pct = slots.length ? Math.round(done / slots.length * 100) : 0;
  const whoAll = [...new Set(Object.values(items).map(i => i.by).filter(Boolean))].join(', ');
  $('cLead').textContent = `${z.name} ${fDL.format(toD(S.cDate))} ${SHIFTS[S.cShift].name} (${SHIFTS[S.cShift].time})${whoAll ? ` ผู้ตรวจ ${whoAll}` : ''}`;
  const insNow = ckEditable() ? ((S.inspector && S.inspector.k === shiftKey(S.cDate, S.cShift) && S.inspector.name) || inspectorFor(S.cDate, S.cShift)) : '';
  const insHtml = ckEditable() ? `<span class="ck-ins">ผู้ตรวจ <b>${insNow ? esc(insNow) : '<span class="muted">ยังไม่ระบุ</span>'}</b> <button class="link" data-act="ck-who" type="button">${insNow ? 'เปลี่ยนผู้ตรวจ' : 'ใส่ชื่อ'}</button></span>` : '';
  $('cProg').innerHTML = `<div class="cbar"><i style="width:${pct}%"></i></div><div class="cnums"><span><b>${done}</b>/${slots.length} ตรวจแล้ว</span><span class="c-ok"><b>${cnt.ok}</b> ตรง</span><span class="c-none"><b>${cnt.none}</b> ไม่มีรถ/ว่าง</span><span class="c-wrong"><b>${cnt.wrong}</b> ไม่ตรง</span>${insHtml}${isFutureShift(S.cDate, S.cShift) ? '<span class="muted">ยังไม่ถึงเวลากะนี้</span>' : !ckEditable() ? '<span class="muted">ดูย้อนหลัง แก้ไขไม่ได้</span>' : done < slots.length ? `<button class="btn sm pri" data-act="ck-next">ตรวจช่องถัดไป</button>` : '<span class="c-ok"><b>ตรวจครบแล้ว</b></span>'}${slots.length && done >= slots.length && !isFutureShift(S.cDate, S.cShift) ? '<button class="btn sm pri" type="button" data-act="ck-img">📷 บันทึกรูปแผนผัง</button>' : ''}</div>`;
  // ผัง
  const cell = (sl, pos) => {
    const ex = expectedAt(z, sl, S.cDate), r = res(sl), sel = S.cSlot && normSlot(S.cSlot) === normSlot(sl), tg = tagOf(z, sl);
    return `<button type="button" class="slot ${pos ? pos.cls : ''} ck ck-${r || 'todo'} ${ex ? 'owned' : ''} ${sel ? 'sel' : ''} ${tg ? 't-' + tg : ''}" data-act="ck-sel" data-slot="${esc(sl)}" ${pos ? `style="${pos.style}"` : ''} aria-label="${esc(`ช่อง ${sl} ${ex ? ex.name : 'ไม่มีเจ้าของ'} ${ckLabel(r, !!ex)}`)}" aria-pressed="${sel}">
      <span class="num">${esc(sl)}</span>${tg ? `<span class="stag">${tg === 'vip' ? 'VIP' : 'ผบ.'}</span>` : ''}${lblHtml(z, sl)}<span class="ckm">${r === 'ok' ? '✓' : r === 'none' ? (ex ? '✕' : '–') : r === 'wrong' ? '!' : ''}</span>${ex ? `<span class="cko">${esc(short(firstName(ex.name), 14))}</span>` : ''}</button>`;
  };
  let lot;
  if (validLayout(z)) { const r = customLot(z, cell); lot = `<div class="lot custom" id="cLot" style="width:${r.w}px;height:${r.h}px">${r.html}</div>`; }
  else { const per = z.perRow, rows = []; for (let i = 0; i < z.slots.length; i += per) rows.push(z.slots.slice(i, i + per)); lot = `<div class="lot" id="cLot">${rows.map((r, ri) => `${ri % 2 === 0 ? '<div class="lane"></div>' : ''}<div class="prow ${ri % 2 ? 'down' : 'up'}">${r.map(sl => cell(sl)).join('')}</div>`).join('')}<div class="lane"></div></div>`; }
  const st = $('cStage'), sx = st.scrollLeft;
  st.innerHTML = `<div class="sizer" id="cSizer">${lot}</div>`;
  const L = $('cLot'), avail = Math.max(260, st.clientWidth - 16), sc = Math.max(window.innerWidth <= 760 ? 0.5 : 0.3, Math.min(1.1, avail / L.offsetWidth));
  L.style.setProperty('--s', sc.toFixed(3)); L.style.setProperty('--tilt', '0deg');
  $('cSizer').style.width = Math.max(avail, L.offsetWidth * sc + 24) + 'px'; $('cSizer').style.height = Math.ceil(L.offsetHeight * sc + 30) + 'px';
  st.scrollLeft = sx;
  renderCheckPanel(z, items);
  // ตารางตรวจทีละช่อง
  const ed = ckEditable();
  $('cPrintHead').innerHTML = `<h2>แบบฟอร์มตรวจเช็ครถประจำวัน</h2><p>${esc(z.name)}${z.note ? ' (' + esc(z.note) + ')' : ''} วันที่ ${fmtDate(S.cDate)} ${SHIFTS[S.cShift].name}</p>`;
  $('cTable').innerHTML = `<thead><tr><th>ช่อง</th><th>ผู้มีสิทธิ์จอด / ทะเบียน</th><th>ผลตรวจ</th><th>ทะเบียนที่พบ / หมายเหตุ</th><th class="noprint">ผู้ตรวจ</th></tr></thead><tbody>${slots.map(sl => {
    const ex = expectedAt(z, sl, S.cDate), it = items[ckKey(sl)] || {}, r = it.r || '', tg = tagOf(z, sl);
    const btn = (v, t) => `<button type="button" class="ckb ckb-${v} ${r === v ? 'on' : ''}" data-act="ck-set" data-slot="${esc(sl)}" data-r="${v}" ${ed ? '' : 'disabled'} aria-pressed="${r === v}">${t}</button>`;
    return `<tr class="${S.cSlot && normSlot(S.cSlot) === normSlot(sl) ? 'cur' : ''}"><td class="nw"><b>${esc(sl)}</b>${tg ? `<div class="sub">${TAG_TXT[tg]}</div>` : ''}</td>
      <td>${ex ? `${esc(ex.name)}<div class="sub">${esc(ex.plate)}${ex.time ? ' ' + esc(ex.time) : ''}</div>` : '<span class="muted">ไม่มีเจ้าของ</span>'}</td>
      <td class="nw"><div class="ckbs">${ex ? btn('ok', '✓ ตรง') + btn('wrong', '! ไม่ตรง') + btn('none', '✕ ไม่มีรถ') : btn('none', '– ว่าง') + btn('wrong', '! มีรถจอด')}</div><span class="print-only">${esc(ckLabel(r, !!ex))}</span></td>
      <td>${esc(it.seen || '')}${it.note ? `<div class="sub">${esc(it.note)}</div>` : ''}${ed && (r === 'wrong' || it.note) ? ` <button class="link noprint" data-act="ck-sel" data-slot="${esc(sl)}">${it.seen || it.note ? 'แก้' : 'ใส่ทะเบียน'}</button>` : ''}</td>
      <td class="sub nw noprint">${esc(it.by || '')}${it.at ? '<br>' + fmtTs(it.at) : ''}</td></tr>`;
  }).join('')}</tbody>`;
  renderCheckPrint(z);
}
/* แบบฟอร์มสำหรับพิมพ์: A4 แผ่นเดียว แบ่ง 2 คอลัมน์ ผลของกะกลางวันและกะกลางคืนอยู่ข้างกันในแถวเดียวกัน */
function renderCheckPrint(z) {
  const slots = sortSlots(z.slots), half = Math.ceil(slots.length / 2);
  const sh = { d: ckDocOf(z.id, S.cDate, 'd'), n: ckDocOf(z.id, S.cDate, 'n') }, its = k => (sh[k] && sh[k].items) || {};
  const cellOf = (it, owned) => {
    if (!it || !it.r) return '';
    const t = it.r === 'ok' ? '<b>✓</b> ตรง' : it.r === 'none' ? (owned ? '<b>✕</b> ไม่มีรถ' : '<b>–</b> ว่าง') : `<b>!</b> ${it.seen ? esc(it.seen) : owned ? 'ไม่ตรง' : 'มีรถจอด'}`;
    return `<span class="pr pr-${it.r}">${t}</span>${it.note ? `<small>${esc(short(it.note, 26))}</small>` : ''}`;
  };
  const row = sl => {
    const ex = expectedAt(z, sl, S.cDate), tg = tagOf(z, sl), k = ckKey(sl);
    return `<tr><td class="c-no">${esc(sl)}${tg ? `<small>${tg === 'vip' ? 'VIP' : 'ผบ.'}</small>` : ''}${labelOf(z, sl) ? `<small>${esc(labelOf(z, sl))}</small>` : ''}</td>
      <td class="c-who">${ex ? `<b>${esc(ex.plate)}</b><span>${esc(short(ex.name, 22))}</span>` : '<span class="c-empty">ว่าง</span>'}</td>
      <td class="c-sh">${cellOf(its('d')[k], !!ex)}</td><td class="c-sh">${cellOf(its('n')[k], !!ex)}</td></tr>`;
  };
  const table = list => `<table class="ptbl"><thead><tr><th>ช่อง</th><th>ทะเบียน / ผู้มีสิทธิ์จอด</th><th>กะกลางวัน</th><th>กะกลางคืน</th></tr></thead><tbody>${list.map(row).join('')}</tbody></table>`;
  const sum = k => {
    const v = Object.values(its(k)).filter(i => i && i.r), c = { ok: 0, wrong: 0, none: 0 }; v.forEach(i => c[i.r]++);
    const who = [...new Set(v.map(i => i.by).filter(Boolean))].join(', '), ts = v.map(i => i.at).filter(Boolean).sort((a, b) => a - b);
    const hm = t => new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(t));
    return `<div class="pf-sh"><div><b>${SHIFTS[k].name}</b> ${SHIFTS[k].time}</div>
      <div>ตรวจ ${v.length}/${slots.length} · ตรง ${c.ok} · ไม่ตรง ${c.wrong} · ไม่มีรถ/ว่าง ${c.none}</div>
      <div>ผู้ตรวจ ${who ? `<b>${esc(who)}</b>` : '..............................'} เวลา ${ts.length ? `${hm(ts[0])}–${hm(ts[ts.length - 1])} น.` : '.............. น.'}</div>
      <div class="pf-sign">ลงชื่อ ..........................................</div></div>`;
  };
  $('cPrintForm').innerHTML = `<div class="pf-head"><div><h2>แบบฟอร์มตรวจเช็ครถประจำวัน</h2><p>${esc(z.name)}${z.note ? ' (' + esc(z.note) + ')' : ''}</p></div>
      <div class="pf-meta"><div>วันที่ <b>${fmtDate(S.cDate)}</b></div><div>รวม ${slots.length} ช่อง · ✓ ตรง · ! ไม่ตรง (ทะเบียนที่พบ) · ✕ ไม่มีรถ · – ว่าง</div></div></div>
    <div class="pf-cols">${table(slots.slice(0, half))}${table(slots.slice(half))}</div>
    <div class="pf-foot">${sum('d')}${sum('n')}</div>`;
}
function renderCheckPanel(z, items) {
  const p = $('cPanel'), sl = S.cSlot;
  if (!sl || !hasSlot(z, sl)) {
    p.innerHTML = `<div class="panel-empty"><h3>ตรวจทีละช่อง</h3><ol><li>เลือกสถานที่และวันที่</li><li>แตะช่องในผัง หรือกด "ตรวจช่องถัดไป"</li><li>เลือกผล ระบบจะไปช่องถัดไปให้เอง</li></ol><p style="margin-top:10px">หรือกดปุ่มผลในตารางด้านล่างได้เลย ผลจะบันทึกทันทีพร้อมชื่อผู้ตรวจและเวลา</p></div>`;
    return;
  }
  const ex = expectedAt(z, sl, S.cDate), it = items[ckKey(sl)] || {}, ed = ckEditable(), tg = tagOf(z, sl);
  const big = (v, t, cls) => `<button type="button" class="btn ${cls} ckbig ${it.r === v ? 'on' : ''}" data-act="ck-set" data-slot="${esc(sl)}" data-r="${v}" data-adv="1" ${ed ? '' : 'disabled'}>${t}</button>`;
  p.innerHTML = `<div class="p-slot">${esc(sl)}</div><div class="p-zone">${esc(z.name)} ${fmtDate(S.cDate)}${lblHtml(z, sl, 'plbl')}</div>
    <p style="margin-top:10px"><span class="status st-${it.r === 'ok' ? 'free' : it.r === 'wrong' ? 'cancelled' : it.r === 'none' ? 'expired' : 'today'}">${ckLabel(it.r, !!ex)}</span> ${tg ? `<span class="status st-${tg}">${TAG_TXT[tg]}</span>` : ''}</p>
    <dl>${ex ? `<dt>ผู้มีสิทธิ์</dt><dd>${esc(ex.name)}</dd><dt>ทะเบียน</dt><dd><b style="font-size:1.15rem">${esc(ex.plate)}</b></dd>${ex.time ? `<dt>เวลาจอง</dt><dd>${esc(ex.time)}</dd>` : ''}` : '<dt>ผู้มีสิทธิ์</dt><dd>ไม่มี (ช่องว่าง)</dd>'}
    ${it.by ? `<dt>ตรวจโดย</dt><dd>${esc(it.by)}${it.acct && !isGuard ? ` <span class="muted">(${esc(it.acct)})</span>` : ''}<br><span class="muted">${fmtTs(it.at)}</span></dd>` : ''}</dl>${planBox(z, sl, S.cDate)}
    <div class="ckgrid">${ex ? big('ok', '✓ มีรถ ทะเบียนตรง', 'ck-okb') + big('wrong', '! มีรถ ทะเบียนไม่ตรง', 'ck-wrongb') + big('none', '✕ ไม่มีรถจอด', 'ck-noneb') : big('none', '– ว่าง ไม่มีรถ', 'ck-noneb') + big('wrong', '! มีรถอื่นจอด', 'ck-wrongb')}</div>
    <form id="ckForm" class="grid2" style="margin-top:12px"><label class="f"><span>ทะเบียนที่พบ</span><input name="seen" maxlength="20" value="${esc(it.seen || '')}" ${ed ? '' : 'disabled'} placeholder="ถ้าไม่ตรง"></label>
    <label class="f"><span>หมายเหตุ</span><input name="note" maxlength="80" value="${esc(it.note || '')}" ${ed ? '' : 'disabled'}></label>
    ${ed ? `<div class="span2 row-gap"><button class="btn sm" type="submit">บันทึกทะเบียน/หมายเหตุ</button>${it.r ? `<button class="btn ghost sm" type="button" data-act="ck-clear" data-slot="${esc(sl)}">ล้างผลช่องนี้</button>` : ''}</div>` : ''}</form>`;
}
async function saveCheck(sl, patch) {
  const z = getZone(S.cZone); if (!z || !ckEditable()) return false;
  const who = await askInspector(); if (!who) return false;
  const id = ckId(z.id, S.cDate, S.cShift), cur = db.checks.find(c => c.id === id), k = ckKey(sl), ex = expectedAt(z, sl, S.cDate), n = Date.now(), acct = shortId(user && user.email);
  const prev = (cur && cur.items && cur.items[k]) || {}, wasFull = ckFull(z, cur);
  const item = patch === null ? null : { ...prev, ...patch, slot: sl, exp: ex ? { name: ex.name, plate: ex.plate, ...(ex.id ? { id: ex.id } : {}) } : null, by: who, acct, at: n };
  const base = { id, zone: z.id, date: S.cDate, shift: S.cShift, updatedAt: n, updatedBy: who, updatedAcct: acct };
  const merged = { ...(cur || { createdAt: n, by: who }), ...base, items: { ...((cur && cur.items) || {}) } };
  if (item) merged.items[k] = item; else delete merged.items[k];
  docs.set(id, toDoc('check', merged)); rebuild();
  if (!fs) { demoSave(); ckAskImg(z, wasFull); return true; }
  const F = firebase.firestore.FieldValue;
  try { await col.doc(id).set({ ...base, docKind: 'check', ...(cur ? {} : { createdAt: n, by: who }), items: { [k]: item ? JSON.parse(JSON.stringify(item)) : F.delete() } }, { merge: true }); }
  catch (e) { writeErr(e); }
  ckAskImg(z, wasFull);
  return true;
}
const ckFull = (z, d) => { const it = (d && d.items) || {}; return z.slots.length > 0 && z.slots.every(sl => (it[ckKey(sl)] || {}).r); };
function ckAskImg(z, wasFull) {   // ตรวจครบทุกช่องครั้งแรก → ถามว่าจะบันทึกรูปไหม
  if (wasFull || !ckFull(z, ckDoc())) return;
  const key = ckId(z.id, S.cDate, S.cShift); S.cAsked = S.cAsked || {}; if (S.cAsked[key]) return; S.cAsked[key] = 1;
  setTimeout(async () => { if (await askConfirm('ตรวจครบทุกช่องแล้ว ต้องการบันทึกรูปแผนผังเลยหรือไม่', '📷 บันทึกรูป', false, 'ตรวจครบแล้ว')) ckImage(); }, 350);
}
let ckFontCss;
async function ckFonts() {   // ฝังฟอนต์ลงในรูป (ไม่งั้นรูปจะใช้ฟอนต์ระบบ); ถ้าโหลดไม่ได้ก็ข้าม
  if (ckFontCss !== undefined) return ckFontCss;
  ckFontCss = '';
  try {
    const css = await (await fetch('https://fonts.googleapis.com/css2?family=Chakra+Petch:wght@500;600;700&family=IBM+Plex+Sans+Thai:wght@400;500;600;700&display=swap')).text(), out = [];
    for (const b of css.split('/*').slice(1)) {
      if (!/^\s*(thai|latin)\s*\*\//.test(b)) continue;
      const m = b.match(/url\((https:[^)]+)\)/); if (!m) continue;
      const blob = await (await fetch(m[1])).blob(), d = await new Promise(r => { const f = new FileReader(); f.onload = () => r(f.result); f.readAsDataURL(blob); });
      out.push(b.slice(b.indexOf('*/') + 2).replace(m[1], d));
    }
    ckFontCss = out.join('\n');
  } catch (e) { ckFontCss = ''; }
  return ckFontCss;
}
async function nodeToPng(node, W) {   // แปลง DOM (ที่อยู่ในหน้าแล้ว) เป็นรูป PNG ผ่าน SVG foreignObject
  await (document.fonts && document.fonts.ready); await new Promise(r => requestAnimationFrame(r));
  const h = Math.ceil(node.getBoundingClientRect().height);
  const css = await (await fetch('styles.css')).text(), st = document.createElement('style'); st.textContent = (await ckFonts()) + '\n' + css; node.insertBefore(st, node.firstChild);
  const xml = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${h}"><foreignObject x="0" y="0" width="${W}" height="${h}">${new XMLSerializer().serializeToString(node)}</foreignObject></svg>`;
  const img = new Image(), su = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(xml);
  await new Promise((res, rej) => { img.onload = res; img.onerror = () => rej(new Error('img')); img.src = su; });
  const k = Math.min(2, 4000 / W, 9000 / h), cv = document.createElement('canvas'); cv.width = Math.round(W * k); cv.height = Math.round(h * k);
  const cx = cv.getContext('2d'); cx.fillStyle = '#fff'; cx.fillRect(0, 0, cv.width, cv.height); cx.drawImage(img, 0, 0, cv.width, cv.height);
  return new Promise(r => cv.toBlob(r, 'image/png'));
}
/* ---------- ใบแจ้งช่องจอด: ทะเบียนเดียว เห็นเฉพาะช่องของตัวเอง (ไม่มีชื่อ/ทะเบียนของคนอื่น) ---------- */
const noticeOfPerm = p => { const mv = hasMove(p) && p.move.date >= today(); return { name: p.name, plate: p.plate, zone: mv ? moveZone(p) : p.zone, slot: mv ? p.move.slot : p.slot, date: mv ? p.move.date : (p.since || ''), moved: mv }; };
const noticeOfQueue = e => ({ name: e.name, plate: e.plate, zone: e.assign.zone, slot: e.assign.slot, date: e.assign.date, moved: false });
function noticeText(n) {
  const z = getZone(n.zone), lines = [`เรียน คุณ${n.name}`, '', `ทะเบียนรถ ${n.plate}`, z && z.free ? `จอดได้ที่ ${z.name} (จอดอิสระ ไม่มีเลขช่อง)` : `${n.moved ? 'ช่องจอดรถประจำใหม่' : 'ช่องจอดรถประจำ'}ของท่านคือ ช่อง ${n.slot} ที่ ${zoneName(n.zone)}`];
  if (n.date) lines.push(`ใช้ช่องนี้ได้ตั้งแต่วันที่ ${fmtDate(n.date)}`);
  lines.push('', 'กรุณาจอดเฉพาะช่องที่ระบุ ตามรูปแผนผังที่แนบ', '', 'ฝ่ายอาคารสถานที่');
  return lines.join('\n');
}
async function noticePng(n) {
  const z = getZone(n.zone); if (!z || z.free) return null;
  const cell = (sl, pos) => normSlot(sl) === normSlot(n.slot)
    ? `<button type="button" class="slot ${pos ? pos.cls : ''} perm hl" ${pos ? `style="${pos.style}"` : ''}><span class="num">${esc(sl)}</span><svg class="car perm" viewBox="0 0 40 72"><use href="#car"/></svg><span class="tag"><i class="tn">${esc(sl)}</i><span class="tnm">${tagName(n.name)}</span><small>${esc(n.plate)}</small></span></button>`
    : `<button type="button" class="slot ${pos ? pos.cls : ''} free" ${pos ? `style="${pos.style}"` : ''}><span class="num">${esc(sl)}</span></button>`;   // ช่องอื่น: เลขช่องอย่างเดียว ไม่มีข้อมูลคนอื่น
  let lot;
  if (validLayout(z)) { const r = customLot(z, cell); lot = `<div class="lot custom" style="width:${r.w}px;height:${r.h}px;position:relative;left:auto;top:auto;transform:none;margin:0 auto;overflow:hidden;transition:none">${r.html}</div>`; }
  else { const per = z.perRow, rows = []; for (let i = 0; i < z.slots.length; i += per) rows.push(z.slots.slice(i, i + per)); lot = `<div class="lot" style="position:relative;left:auto;top:auto;transform:none;margin:0 auto;transition:none">${rows.map((r, ri) => `${ri % 2 === 0 ? '<div class="lane"></div>' : ''}<div class="prow ${ri % 2 ? 'down' : 'up'}">${r.map(sl => cell(sl)).join('')}</div>`).join('')}<div class="lane"></div></div>`; }
  const host = document.createElement('div'); host.style.cssText = 'position:fixed;left:-20000px;top:0';
  host.innerHTML = `<div style="width:640px;background:#fff;color:#17212B;font-family:var(--f-ui);font-size:15px;line-height:1.4">
    <div style="padding:16px 22px 10px;border-bottom:4px solid #2a7dd1"><div style="font:700 22px var(--f-sign)">ช่องจอดรถของท่าน</div>
      <div style="margin-top:4px"><b style="font-size:26px;font-family:var(--f-sign)">ช่อง ${esc(n.slot)}</b> · ${esc(zoneName(n.zone))}</div>
      <div style="color:#33404d;margin-top:2px">${esc(n.name)} · ทะเบียน ${esc(n.plate)}${n.date ? ' · ใช้ได้ตั้งแต่ ' + esc(fmtDate(n.date)) : ''}</div></div>
    <div class="stage v2d" style="overflow:visible;background:none;min-height:0;border-radius:0;padding:16px 0 12px"><svg width="0" height="0" style="position:absolute">${(document.getElementById('car') || { outerHTML: '' }).outerHTML}</svg><div style="padding:0 18px">${lot}</div></div>
    <div style="padding:2px 22px 12px;color:#7a8794;font-size:12px">ช่องที่มีรถคือช่องของท่าน · ผังนี้แสดงตำแหน่งช่องเท่านั้น</div></div>`;
  document.body.appendChild(host);
  const L = host.querySelector('.lot'); host.firstElementChild.style.width = Math.max(640, L.offsetWidth + 40) + 'px';
  try { return await nodeToPng(host.firstElementChild, Math.max(640, L.offsetWidth + 40)); } finally { host.remove(); }
}
async function showNotice(n) {
  if (!n || !n.slot) return;
  toast('กำลังสร้างใบแจ้งช่อง…');
  let blob = null; try { blob = await noticePng(n); } catch (e) { blob = null; }
  $('toast').hidden = true;
  const url = blob ? URL.createObjectURL(blob) : '', txt = noticeText(n), subj = `แจ้งช่องจอดรถประจำ ทะเบียน ${n.plate}`;
  const fname = `ช่องจอด-${n.plate}-${n.slot}.png`.replace(/[^\p{L}\p{N} ._-]/gu, '').replace(/ +/g, '-'), file = blob ? new File([blob], fname, { type: 'image/png' }) : null;
  const canShare = !!(file && navigator.canShare && navigator.canShare({ files: [file] }));
  const btns = [{ label: 'ปิด', value: false }];
  if (blob) btns.push({ label: 'บันทึกรูป', value: 'dl', cls: canShare ? '' : 'pri' }); if (canShare) btns.push({ label: 'แชร์', value: 'share', cls: 'pri' });
  const v = await openDialog({ title: 'แจ้งช่องจอด: ' + n.plate, body: `${blob ? `<img src="${url}" alt="ตำแหน่งช่องจอด" style="width:100%;max-height:62vh;object-fit:contain;border-radius:8px;border:1px solid var(--line)">` : `<p class="muted">ไม่มีรูปผัง (จอดอิสระ หรือสร้างรูปไม่ได้)</p><pre style="white-space:pre-wrap;font:inherit">${esc(txt)}</pre>`}<p class="muted" style="font-size:.85em;margin-top:8px">รูปนี้มีเฉพาะข้อมูลของคนนี้ ส่งทีละคน</p>`, buttons: btns });
  if (v === 'dl') download(fname, blob, 'image/png');
  else if (v === 'share') { try { await navigator.share({ files: [file], text: txt, title: subj }); } catch (e) { /* ยกเลิก */ } }
  if (url) setTimeout(() => URL.revokeObjectURL(url), 2000);
}
function exportNotices() {   // CSV สำหรับ mail merge: 1 แถวต่อ 1 คน เห็นเฉพาะช่องของคนนั้น
  const q = ($('dQ').value || '').trim().toLowerCase(), rows = dataRowsPerm(q, $('dZone') ? $('dZone').value : '', 'on').map(noticeOfPerm);
  if (!rows.length) return toast('ไม่มีรายการ');
  download(`แจ้งช่องจอด-${today()}.csv`, toCSV([['ชื่อ-นามสกุล', 'ทะเบียน', 'สถานที่', 'ช่อง', 'เริ่มใช้', 'หัวข้ออีเมล', 'ข้อความ']].concat(rows.map(n => [n.name, n.plate, zoneName(n.zone), n.slot, n.date ? dmy(n.date) : '', `แจ้งช่องจอดรถประจำ ทะเบียน ${n.plate}`, noticeText(n)]))), 'text/csv;charset=utf-8');
}
async function ckImage() {   // วาดแผนผังตรวจเช็คทั้งผังเป็นรูปเดียว (PNG) แล้วให้บันทึก/แชร์
  const z = getZone(S.cZone), L = $('cLot'); if (!z || !L) return;
  toast('กำลังสร้างรูป…');
  const doc = ckDoc(), items = (doc && doc.items) || {}, slots = sortSlots(z.slots), cnt = { ok: 0, wrong: 0, none: 0 };
  slots.forEach(sl => { const r = (items[ckKey(sl)] || {}).r; if (r) cnt[r]++; });
  const who = [...new Set(Object.values(items).map(i => i.by).filter(Boolean))].join(', '), last = Math.max(0, ...Object.values(items).map(i => i.at || 0));
  const notes = slots.map(sl => ({ sl, it: items[ckKey(sl)] || {} })).filter(({ it }) => it.r === 'wrong' || it.note || (it.seen && it.r));
  const W = Math.max(L.offsetWidth + 56, 720), sh = SHIFTS[S.cShift];
  const cl = L.cloneNode(true); cl.removeAttribute('id'); cl.style.cssText += ';position:relative;left:auto;top:auto;transform:none;margin:0 auto;overflow:hidden;transition:none;--s:1;--tilt:0deg';
  cl.querySelectorAll('.sel').forEach(e => e.classList.remove('sel')); cl.querySelectorAll('[data-act]').forEach(e => e.removeAttribute('data-act'));
  const chip = (bg, fg, t) => `<span style="display:inline-block;border-radius:999px;padding:4px 12px;font-weight:700;font-size:15px;background:${bg};color:${fg};margin:0 8px 6px 0">${t}</span>`;
  const sym = (c, t, bg) => `<span style="display:inline-flex;align-items:center;gap:6px;margin-right:18px"><i style="display:inline-block;width:20px;height:20px;border-radius:5px;background:${bg};color:#fff;font:700 14px/20px var(--f-sign);text-align:center;font-style:normal">${c}</i>${t}</span>`;
  const rows = notes.map(({ sl, it }) => `<tr><td style="padding:6px 8px;border-top:1px solid #dde3ea;font-weight:700;white-space:nowrap">${esc(sl)}</td><td style="padding:6px 8px;border-top:1px solid #dde3ea">${it.exp ? esc(it.exp.name) + '<div style="color:#5b6877;font-size:13px">' + esc(it.exp.plate || '') + '</div>' : '<span style="color:#5b6877">ไม่มีเจ้าของ</span>'}</td><td style="padding:6px 8px;border-top:1px solid #dde3ea;white-space:nowrap">${esc(it.seen || '—')}</td><td style="padding:6px 8px;border-top:1px solid #dde3ea;white-space:nowrap;color:${it.r === 'wrong' ? '#C0392B' : '#33404d'};font-weight:700">${esc(ckLabel(it.r, !!it.exp))}</td><td style="padding:6px 8px;border-top:1px solid #dde3ea">${esc(it.note || '')}</td></tr>`).join('');
  const th = t => `<th style="text-align:left;padding:6px 8px;font-size:13px;color:#5b6877">${t}</th>`;
  const host = document.createElement('div'); host.style.cssText = 'position:fixed;left:-20000px;top:0';
  host.innerHTML = `<div class="ckimg" style="width:${W}px;background:#fff;color:#17212B;font-family:var(--f-ui);font-size:15px;line-height:1.35">
    <div style="padding:18px 24px 10px;border-bottom:4px solid #2a7dd1"><div style="font:700 24px var(--f-sign)">ผลตรวจเช็คที่จอดรถ · ${esc(z.name)}</div>
      <div style="color:#5b6877;margin:2px 0 10px">${esc(fDL.format(toD(S.cDate)))} · ${esc(sh.name)} (${esc(sh.time)})</div>
      <div>${chip('#E8F0FB', '#1d56a6', `ตรวจแล้ว ${cnt.ok + cnt.wrong + cnt.none}/${slots.length}`)}${chip('#E3F4EA', '#14744A', 'ตรง ' + cnt.ok)}${chip('#EEF1F4', '#55606d', 'ไม่มีรถ/ว่าง ' + cnt.none)}${chip('#FBE5E5', '#B02A2A', 'ไม่ตรง ' + cnt.wrong)}</div>
      <div>ผู้ตรวจ <b>${esc(who || '—')}</b>${last ? ' · ตรวจล่าสุด ' + esc(fmtTs(last)) : ''}</div></div>
    <div class="stage v2d chk" style="overflow:visible;background:none;min-height:0;border-radius:0;padding:18px 0 14px"></div>
    <div style="padding:2px 24px 12px">${sym('✓', 'มีรถ ทะเบียนตรง', '#2E9E6E')}${sym('✕', 'ไม่มีรถ (ช่องมีเจ้าของ)', '#C8604F')}${sym('!', 'มีรถ ทะเบียนไม่ตรง', '#D6402E')}${sym('–', 'ว่าง ไม่มีรถ', '#8A939C')}</div>
    ${rows ? `<div style="padding:4px 24px 14px"><div style="font:700 17px var(--f-sign);margin-bottom:4px">รายการที่พบ / หมายเหตุ (${notes.length})</div><table style="width:100%;border-collapse:collapse"><thead><tr>${th('ช่อง')}${th('ผู้จอดตามระบบ')}${th('ทะเบียนที่พบ')}${th('ผลตรวจ')}${th('หมายเหตุ')}</tr></thead><tbody>${rows}</tbody></table></div>` : ''}
    <div style="padding:6px 24px 14px;color:#7a8794;font-size:12px">บันทึกจากระบบจองที่จอดรถ ITC2 · ${esc(fmtTs(Date.now()))}</div></div>`;
  host.querySelector('.stage').appendChild(cl); document.body.appendChild(host);
  let blob, url;
  try {
    blob = await nodeToPng(host.firstElementChild, W);
  } catch (e) { host.remove(); return info('สร้างรูปไม่สำเร็จ', 'เบราว์เซอร์นี้สร้างรูปไม่ได้ ลองใช้ Chrome หรือแคปหน้าจอแทน'); }
  host.remove(); if (!blob) return info('สร้างรูปไม่สำเร็จ', 'เบราว์เซอร์นี้สร้างรูปไม่ได้ ลองใช้ Chrome หรือแคปหน้าจอแทน');
  url = URL.createObjectURL(blob); $('toast').hidden = true;
  const fname = `ตรวจที่จอด-${z.name}-${S.cDate}-${sh.name}.png`.replace(/[^\p{L}\p{N} ._-]/gu, '').replace(/ +/g, '-'), file = new File([blob], fname, { type: 'image/png' });
  const canShare = !!(navigator.canShare && navigator.canShare({ files: [file] }));
  const btns = [{ label: 'ปิด', value: false }, { label: 'บันทึกลงเครื่อง', value: 'dl', cls: canShare ? '' : 'pri' }]; if (canShare) btns.push({ label: 'แชร์ / ส่ง LINE', value: 'share', cls: 'pri' });
  const v = await openDialog({ title: 'รูปแผนผังที่ตรวจแล้ว', body: `<img src="${url}" alt="รูปแผนผังตรวจเช็ค" style="width:100%;max-height:60vh;object-fit:contain;border-radius:8px;border:1px solid var(--line)">`, buttons: btns });
  if (v === 'dl') download(fname, blob, 'image/png');
  else if (v === 'share') { try { await navigator.share({ files: [file], title: fname }); } catch (e) { /* ยกเลิก */ } }
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
function nextUnchecked(z, from) {
  const items = (ckDoc() || {}).items || {}, list = sortSlots(z.slots), i0 = from ? list.findIndex(x => normSlot(x) === normSlot(from)) : -1;
  for (let k = 1; k <= list.length; k++) { const sl = list[(i0 + k) % list.length]; if (!(items[ckKey(sl)] || {}).r) return sl; }
  return null;
}
function exportCheck() {
  const z = getZone(S.cZone); if (!z) return;
  const items = (ckDoc() || {}).items || {};
  const rows = [['สถานที่', 'วันที่', 'กะ', 'ช่อง', 'ผู้มีสิทธิ์จอด', 'ทะเบียนที่ลงไว้', 'ผลตรวจ', 'ทะเบียนที่พบ', 'หมายเหตุ', 'ผู้ตรวจ', 'บัญชีที่ใช้', 'เวลา']];
  sortSlots(z.slots).forEach(sl => { const it = items[ckKey(sl)] || {}, ex = it.exp || expectedAt(z, sl, S.cDate); rows.push([z.name, dmy(S.cDate), SHIFTS[S.cShift].name, sl, ex ? ex.name : '', ex ? ex.plate : '', ckLabel(it.r, !!ex), it.seen || '', it.note || '', it.by || '', it.acct || '', it.at ? fmtTs(it.at) : '']); });
  download(`ตรวจเช็ค-${z.name}-${S.cDate}-${SHIFTS[S.cShift].name}.csv`, toCSV(rows), 'text/csv;charset=utf-8');
}
function checkStats(days) {   // สำหรับหน้าสรุป
  const d0 = addDays(today(), -(days - 1)), list = db.checks.filter(c => c.date >= d0 && c.date <= today());
  const st = { rounds: list.length, ok: 0, none: 0, wrong: 0, owned: 0, noneBy: new Map(), wrongBy: new Map() };
  list.forEach(c => Object.values(c.items || {}).forEach(it => {
    if (!it || !it.r) return; const owned = !!it.exp;
    if (owned) { st.owned++; st[it.r]++; } else if (it.r === 'wrong') st.wrong++;
    const key = `${zoneName(c.zone)} ช่อง ${it.slot}${owned ? ' ' + it.exp.name : ''}`;
    if (owned && it.r === 'none') st.noneBy.set(key, (st.noneBy.get(key) || 0) + 1);
    if (it.r === 'wrong') st.wrongBy.set(key, (st.wrongBy.get(key) || 0) + 1);
  }));
  return st;
}

/* ---------- สรุป ---------- */
function rangeTemps(days) { const from = addDays(today(), -(days - 1)), to = today(); return db.temp.filter(t => !t.cancelled && t.date <= to && dEnd(t) >= from); }
function movesCardHtml() {
  let movesCard = '';
  if (can('perm.moves')) {
    const { sched, done, waiting } = moveData(), R = S.mvRange || 90, d2 = R >= 3650 ? done : done.filter(x => x.at >= Date.now() - R * 864e5);
    movesCard = `<div class="card wide"><h3>สรุปการย้ายช่อง (ที่จอดระยะยาว)</h3><p class="muted">กำหนดย้ายล่วงหน้า <b>${sched.length}</b> คน${isAdmin ? ` (รวมจองจากคิวรอ ${sched.filter(x => x.q).length}) · ยังรอคิว <b>${waiting.length}</b> คน` : ''} · ย้ายแล้ว <b>${d2.length}</b> ครั้ง</p>
      <div class="utools"><select id="mvRange" aria-label="ช่วงเวลา">${[[30, '30 วันล่าสุด'], [90, '90 วันล่าสุด'], [365, '1 ปีล่าสุด'], [3650, 'ทั้งหมด']].map(([v, t]) => `<option value="${v}" ${v === R ? 'selected' : ''}>${t}</option>`).join('')}</select>${can('data.export') ? '<button class="btn ghost sm" data-act="export-moves">ส่งออก CSV</button>' : ''}</div>
      <h4 style="margin:6px 0">กำหนดย้ายล่วงหน้า</h4><div class="table-wrap" style="overflow-x:auto"><table class="tbl"><thead><tr><th>วันที่ย้าย</th><th>ชื่อ-นามสกุล</th><th>ทะเบียน</th><th>จาก</th><th>ไป</th><th>ผู้บันทึก</th></tr></thead><tbody>${sched.map(x => `<tr><td class="nw">${esc(fmtDate(x.date))}</td><td>${esc(x.name)}${x.q ? ' <span class="status st-upcoming">จากคิวรอ</span>' : ''}</td><td class="nw">${x.plate ? esc(x.plate) : (x.q ? '<span class="status st-soon">รอข้อมูล</span>' : '')}</td><td>${esc(x.from)}</td><td>${esc(x.to)}</td><td class="muted">${esc(x.by)}</td></tr>`).join('') || '<tr><td colspan="6" class="muted">ไม่มีรายการที่กำหนดไว้</td></tr>'}</tbody></table></div>
      ${isAdmin ? `<h4 style="margin:14px 0 6px">ยังรอคิว (ยังไม่ได้กำหนดช่อง)</h4><div class="table-wrap" style="overflow-x:auto"><table class="tbl"><thead><tr><th>อันดับ</th><th>ชื่อ-นามสกุล</th><th>ทะเบียน</th><th>ต้องการ</th><th>ประเภท / ช่องปัจจุบัน</th><th>เข้าคิวเมื่อ</th></tr></thead><tbody>${waiting.map(x => `<tr><td>${x.rank}</td><td><b>${esc(x.name)}</b>${x.level === 'exec' ? ' <span class="status st-vip">ผู้บริหาร</span>' : ''}</td><td class="nw">${x.plate ? esc(x.plate) : '<span class="status st-soon">รอข้อมูล</span>'}</td><td>${esc(x.want)}</td><td>${esc(x.kind)}${x.cur ? ' · ' + esc(x.cur) : ''}</td><td class="nw muted">${esc(fmtTs(x.at))}</td></tr>`).join('') || '<tr><td colspan="6" class="muted">ไม่มีคนรอคิว</td></tr>'}</tbody></table></div>` : ''}
      <h4 style="margin:14px 0 6px">ย้ายแล้ว</h4><div class="table-wrap" style="overflow-x:auto;max-height:360px"><table class="tbl"><thead><tr><th>วันเวลา</th><th>ชื่อ-นามสกุล</th><th>ทะเบียน</th><th>จาก</th><th>ไป</th><th>วิธี</th><th>โดย</th></tr></thead><tbody>${d2.map(x => `<tr><td class="nw">${esc(fmtTs(x.at))}</td><td>${esc(x.name)}</td><td class="nw">${esc(x.plate)}</td><td>${esc(x.from)}</td><td>${esc(x.to)}</td><td>${x.auto ? 'อัตโนมัติตามกำหนด' : 'แก้ไขโดยผู้ดูแล'}</td><td class="muted">${esc(x.by)}</td></tr>`).join('') || '<tr><td colspan="7" class="muted">ยังไม่มีการย้ายในช่วงนี้</td></tr>'}</tbody></table></div>
      <p class="muted" style="margin-top:8px;font-size:.88rem">ประวัติการย้ายก่อนอัปเดตนี้แสดงเฉพาะที่ระบบย้ายให้อัตโนมัติ การย้ายที่แก้ไขโดยตรงจะบันทึกครบตั้งแต่อัปเดตนี้เป็นต้นไป</p></div>`;
  }
  return movesCard;
}
function renderSum() {
  const okMv = can('perm.moves'); $('stabMove').hidden = !okMv;
  const st = S.stab === 'move' && !okMv ? 'period' : (S.stab || 'period');
  document.querySelectorAll('[data-act="stab"]').forEach(b => b.setAttribute('aria-selected', b.dataset.s === st));
  $('perBody').hidden = st !== 'period'; $('rateBody').hidden = st !== 'rate'; $('moveBody').hidden = st !== 'move'; $('sumBody').hidden = st !== 'over'; $('sumOverCtl').hidden = st !== 'over';
  $('sumLead').textContent = st === 'period' ? 'ใครมาจอดเท่าไหร่ ทั้งรถชั่วคราวและช่องประจำ' : st === 'rate' ? '% การมาจอดช่องประจำ เทียบหลายเดือน' : '';
  if (st === 'period') return renderPeriod();
  if (st === 'rate') return renderRate();
  if (st === 'move') { $('sumLead').textContent = 'กำหนดย้ายล่วงหน้า คนที่ยังรอคิว และประวัติการย้ายช่อง ในที่เดียว'; $('moveBody').innerHTML = movesCardHtml() || '<div class="card"><p class="muted">ไม่มีสิทธิ์ดูสรุปการย้ายช่อง</p></div>'; return; }
  const R = +$('sRange').value || 30, d0 = addDays(today(), -(R - 1)), tl = rangeTemps(R), n = nowHM();
  $('sumLead').textContent = `${fmtDate(d0)} ถึง ${fmtDate(today())}`;
  let cap = 0, usedNow = 0;
  const occRows = db.zones.map(z => { const o = occupancy(z, today(), n, m2hm(hm2m(n) + 1)); cap += o.cap; usedNow += o.used; return { z, o }; });
  const todayReq = db.temp.filter(t => onDay(t, today()) && !t.cancelled).length;
  const kpi = `<div class="kpis"><div class="kpi"><b>${cap}</b><span>ความจุรวมทุกสถานที่</span></div><div class="kpi"><b>${usedNow}</b><span>จอดอยู่ตอนนี้ (${cap ? Math.round(usedNow / cap * 100) : 0}%)</span></div>
    <div class="kpi"><b>${todayReq}</b><span>คำขอวันนี้</span></div><div class="kpi"><b>${tl.length}</b><span>คำขอใน ${R} วัน</span></div></div>`;
  const occ = `<div class="card wide"><h3>ตอนนี้ (${n} น.)</h3>${occRows.map(({ z, o }) => {
    const base = Math.max(o.cap, o.used, 1);
    return `<div class="occ"><span>${esc(z.name)}</span><div class="occ-bar" title="ระยะยาว ${o.perm} ชั่วคราว ${o.tmp}"><i class="p" style="width:${o.perm / base * 100}%"></i><i class="t" style="width:${o.tmp / base * 100}%"></i></div><span class="occ-num">${o.used}/${o.cap}</span></div>`;
  }).join('')}<div class="legend"><span><i class="lg perm"></i>ระยะยาว</span><span><i class="lg temp"></i>ชั่วคราว</span></div></div>`;
  // กราฟรายวัน
  const days = []; for (let i = 0; i < R; i++) days.push(addDays(d0, i));
  const cnt = days.map(d => tl.filter(t => onDay(t, d)).length), mx = Math.max(1, ...cnt);
  const chart = chartCard('จำนวนรถชั่วคราวที่ขอเข้าจอด ต่อวัน', `แต่ละแท่ง = จำนวนคำขอจอดชั่วคราวในวันนั้น (คัน) ย้อนหลัง ${R} วัน`,
    barChart(days.map((d, i) => ({ label: dLab(d), v: cnt[i], cls: d === today() ? 'now' : '', tip: `${fmtDate(d)}: ${cnt[i]} คัน` })), { unit: 'คัน', label: 'คำขอรายวัน' }),
    '<span><i class="lg lg-a"></i>วันที่ผ่านมา</span><span><i class="lg lg-now"></i>วันนี้</span>');
  const hb = (title, pairs, cls = '') => { const m = Math.max(1, ...pairs.map(p => p[1])); return `<div class="card ${cls}"><h3>${title}</h3>${pairs.length ? pairs.map(([k, v]) => `<div class="hbar"><span class="lbl" title="${esc(k)}">${esc(k)}</span><div><div class="bar" style="width:${v / m * 100}%"></div></div><span class="n">${v}</span></div>`).join('') : '<p class="muted">ยังไม่มีข้อมูล</p>'}</div>`; };
  const group = (arr, f) => { const m = new Map(); arr.forEach(x => { const k = f(x) || '(ไม่ระบุ)'; m.set(k, (m.get(k) || 0) + 1); }); return [...m.entries()].sort((a, b) => b[1] - a[1]); };
  const permA = db.permanent.filter(p => p.active);
  $('sumBody').innerHTML = kpi + `<div class="sum-grid">${occ}${chart}
    ${hb('ตามประเภทผู้จอด', group(tl, t => t.kind), 'third')}${hb('ตามสถานที่', group(tl, t => zoneName(t.zone)), 'third')}${hb('ผู้ขอใช้บ่อยที่สุด', group(tl, t => t.name.trim()).slice(0, 8), 'third')}
    ${hb(`ช่องประจำตามแผนก (${permA.length} คน)`, group(permA, p => p.dept).slice(0, 12))}${hb('ช่องประจำตามสถานที่', group(permA, p => zoneName(p.zone)))}
    ${(() => { const c = checkStats(R); if (!c.rounds) return '<div class="card wide"><h3>ผลตรวจเช็ค</h3><p class="muted">ยังไม่มีการตรวจเช็คในช่วงนี้</p></div>';
      const pc = v => c.owned ? Math.round(v / c.owned * 100) + '%' : '—';
      return `<div class="card wide"><h3>ผลตรวจเช็ค ${c.rounds} ครั้ง (วัน × กะ × สถานที่)</h3><div class="kpis" style="margin:0 0 14px"><div class="kpi"><b>${pc(c.ok)}</b><span>มีรถ ทะเบียนตรง</span></div><div class="kpi"><b>${pc(c.none)}</b><span>ช่องประจำที่ไม่มีรถจอด</span></div><div class="kpi"><b>${c.wrong}</b><span>ทะเบียนไม่ตรง / รถอื่นจอด</span></div><div class="kpi"><b>${c.owned}</b><span>ช่องประจำที่ตรวจ (ครั้ง)</span></div></div></div>`
        + hb('ช่องประจำที่ไม่มีรถจอดบ่อย', [...c.noneBy.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8)) + hb('ทะเบียนไม่ตรงบ่อย', [...c.wrongBy.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8)); })()}</div>`;
}

/* ---------- กราฟแท่งแบบอ่านง่าย: มีเส้นแกน ตัวเลขบนแท่ง หน่วย และคำอธิบาย ---------- */
const niceMax = v => { if (v <= 5) return 5; const p = Math.pow(10, Math.floor(Math.log10(v))), n = v / p; return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * p; };
/* items: [{ label, v (ตัวเลข หรือ null = ไม่มีข้อมูล), cls: '' | 'now' | 'future' | 'pct', tip }] */
function barChart(items, o = {}) {
  const W = 1200, H = o.h || 200, L = 52, R = 10, T = 22, n = Math.max(1, items.length);
  const max = o.pct ? 100 : niceMax(Math.max(1, ...items.map(x => x.v || 0)));
  const slot = (W - L - R) / n, bw = Math.min(64, slot * 0.78), y = v => T + (H - T) * (1 - v / max);
  const step = n <= 16 ? 1 : n <= 31 ? 2 : Math.ceil(n / 16), showVal = n <= 40;
  const grid = [0, 0.5, 1].map(f => { const v = max * f; return `<line x1="${L}" y1="${y(v).toFixed(1)}" x2="${W - R}" y2="${y(v).toFixed(1)}" class="gl${f ? '' : ' g0'}"/><text x="${L - 8}" y="${(y(v) + 4).toFixed(1)}" text-anchor="end" class="ax">${o.pct ? Math.round(v) + '%' : (Number.isInteger(v) ? v : v.toFixed(1))}</text>`; }).join('');
  const bars = items.map((x, i) => {
    const cx = L + slot * i + slot / 2, X = (cx - bw / 2).toFixed(1);
    const near = j => step > 1 && items[j] && items[j].cls === 'now', lab = (i % step === 0 && !near(i + 1) && !near(i - 1)) || x.cls === 'now' ? `<text x="${cx.toFixed(1)}" y="${H + 18}" text-anchor="middle" class="xl${x.cls === 'now' ? ' xnow' : ''}">${esc(x.label)}</text>` : '';
    if (x.v == null) return lab + `<text x="${cx.toFixed(1)}" y="${H - 4}" text-anchor="middle" class="nd">–</text>`;
    const h = Math.max(x.v ? 2 : 0, (H - y(x.v) + T - T)), top = y(x.v);
    return `<g class="b ${x.cls || ''}"><rect x="${X}" y="${top.toFixed(1)}" width="${bw.toFixed(1)}" height="${(H - top).toFixed(1)}" rx="3"><title>${esc(x.tip || '')}</title></rect>${showVal && (x.v || o.pct) ? `<text x="${cx.toFixed(1)}" y="${(top - 6).toFixed(1)}" text-anchor="middle" class="bv">${o.pct ? Math.round(x.v) + '%' : x.v}</text>` : ''}</g>${lab}`;
  }).join('');
  return `<div class="bchart-wrap"><svg class="bchart" viewBox="0 0 ${W} ${H + 28}" role="img" aria-label="${esc(o.label || '')}">${grid}${bars}<text x="4" y="12" class="ax unit">${esc(o.unit || '')}</text></svg></div>`;
}
const chartCard = (title, sub, svg, legend = '', cls = 'wide') => `<div class="card ${cls} chart-card"><h3>${title}</h3>${sub ? `<p class="chart-sub">${sub}</p>` : ''}${legend ? `<div class="legend chart-lg">${legend}</div>` : ''}<div class="chart">${svg}</div></div>`;
const dLab = d => `${+d.slice(8)} ${TH_MON[+d.slice(5, 7) - 1]}`;   // 16 พ.ย.
const dmy = d => d ? `${d.slice(8, 10)}/${d.slice(5, 7)}/${+d.slice(0, 4) + 543}` : '';   // 16/11/2569

/* ---------- ช่องเลือกวันที่: แสดงเป็น วัน/เดือน/ปี (พ.ศ.) ทุกเครื่อง ไม่ขึ้นกับภาษาของเบราว์เซอร์ ---------- */
const VALD = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
const fmtInput = (v, type) => { if (!v) return type === 'month' ? 'เลือกเดือน' : 'วว/ดด/ปปปป'; const [y, m, d] = v.split('-'); return type === 'month' ? `${TH_MONL[+m - 1]} ${+y + 543}` : `${d}/${m}/${+y + 543}`; };
function thaiDate(inp) {
  if (!inp || inp.dataset.td) return; inp.dataset.td = '1';
  const w = document.createElement('span'); w.className = 'dpw'; inp.parentNode.insertBefore(w, inp); w.appendChild(inp);
  const lab = document.createElement('span'); lab.className = 'dpv'; lab.setAttribute('aria-hidden', 'true'); w.appendChild(lab);
  const upd = () => { lab.textContent = fmtInput(VALD.get.call(inp), inp.type); };
  Object.defineProperty(inp, 'value', { get() { return VALD.get.call(this); }, set(v) { VALD.set.call(this, v); upd(); }, configurable: true });
  inp.addEventListener('input', upd); inp.addEventListener('change', upd);
  inp.addEventListener('click', () => { try { inp.showPicker(); } catch (e) {} });
  upd();
}
const thaiDates = root => (root || document).querySelectorAll('input[type="date"], input[type="month"]').forEach(thaiDate);

/* ================= สรุปตามช่วงเวลา: รายวัน / รายสัปดาห์ / รายเดือน / ทั้งปี =================
   รถชั่วคราว: นับจากคำขอที่ไม่ถูกยกเลิก 1 คัน 1 วัน = 1 ครั้ง (จองหลายวันนับทุกวันที่อยู่ในช่วง)
   ช่องประจำ: นับจากผลตรวจเช็ค วันที่ทะเบียนตรงกะใดกะหนึ่ง = มาจอด / วันที่ช่องนั้นถูกตรวจ = วันทั้งหมด */
const P_MODES = { day: 'รายวัน', week: 'รายสัปดาห์', month: 'รายเดือน', year: 'ทั้งปี' };
const dowOf = d => new Date(d + 'T00:00:00Z').getUTCDay();
function perRange(mode, a) {
  if (mode === 'day') return [a, a];
  if (mode === 'week') { const s = addDays(a, -((dowOf(a) + 6) % 7)); return [s, addDays(s, 6)]; }
  if (mode === 'month') { const ym = a.slice(0, 7); return [ym + '-01', `${ym}-${String(monDays(ym)).padStart(2, '0')}`]; }
  return [a.slice(0, 4) + '-01-01', a.slice(0, 4) + '-12-31'];
}
function perLabel(mode, a) {
  const [s, e] = perRange(mode, a), y = n => +n + 543;
  if (mode === 'day') return fDL.format(toD(s));
  if (mode === 'week') return `${fDS.format(toD(s))} – ${fD.format(toD(e))}`;
  if (mode === 'month') return monLabel(s.slice(0, 7), true);
  return `ปี ${y(s.slice(0, 4))}`;
}
function perShift(mode, a, n) {
  if (mode === 'day') return addDays(a, n);
  if (mode === 'week') return addDays(a, 7 * n);
  if (mode === 'month') { let [y, m] = a.slice(0, 7).split('-').map(Number); m += n; while (m > 12) { m -= 12; y++; } while (m < 1) { m += 12; y--; } return `${y}-${String(m).padStart(2, '0')}-01`; }
  return `${+a.slice(0, 4) + n}-01-01`;
}
const perState = () => S.per || (S.per = { mode: 'month', a: today(), zone: '', view: 'temp' });
const dayList = (s, e) => { const out = []; for (let d = s; d <= e && out.length < 370; d = addDays(d, 1)) out.push(d); return out; };
function periodData(s, e, zid) {
  const days = dayList(s, e);
  // รถชั่วคราว
  const temps = db.temp.filter(t => !t.cancelled && (!zid || t.zone === zid) && t.date <= e && dEnd(t) >= s);
  const tv = [];   // [{t, d}]
  temps.forEach(t => days.forEach(d => { if (onDay(t, d)) tv.push({ t, d }); }));
  const who = new Map();
  tv.forEach(({ t, d }) => {
    const k = normName(t.name).toLowerCase() + '|' + String(t.plate || '').replace(/\s+/g, '');
    if (!who.has(k)) who.set(k, { name: t.name, plate: t.plate, kinds: new Set(), zones: new Set(), days: new Set(), last: d });
    const o = who.get(k); o.kinds.add(t.kind || 'ชั่วคราว'); o.zones.add(zoneName(t.zone)); o.days.add(d); if (d > o.last) o.last = d;
  });
  const tRows = [...who.values()].map(o => ({ ...o, n: o.days.size })).sort((a, b) => b.n - a.n || b.last.localeCompare(a.last));
  // ช่องประจำ
  const per = new Map(), ckDays = new Set(); let wrong = 0;
  db.checks.filter(c => c.date >= s && c.date <= e && (!zid || c.zone === zid)).forEach(c => Object.values(c.items || {}).forEach(it => {
    if (!it || !it.r) return; ckDays.add(c.date);
    if (it.r === 'wrong') wrong++;
    if (!it.exp) return;
    const p = personOf(it.exp), k = c.zone + '|' + normSlot(it.slot) + '|' + p.key;
    if (!per.has(k)) per.set(k, { zone: c.zone, slot: it.slot, person: p, d: {} });
    const o = per.get(k); o.d[c.date] = Math.max(o.d[c.date] ?? 0, it.r === 'ok' ? 1 : 0);
  }));
  const pRows = [...per.values()].map(o => { const v = Object.values(o.d); return { ...o, park: v.filter(x => x === 1).length, tot: v.length }; })
    .map(o => ({ ...o, pct: o.tot ? o.park / o.tot : null }))
    .sort((a, b) => zoneName(a.zone).localeCompare(zoneName(b.zone)) || String(a.slot).localeCompare(String(b.slot), undefined, { numeric: true }));
  const park = pRows.reduce((x, r) => x + r.park, 0), tot = pRows.reduce((x, r) => x + r.tot, 0);
  // แนวโน้ม: รายวัน (ปี = รายเดือน)
  const byMonth = days.length > 62, buckets = byMonth ? [...new Set(days.map(d => d.slice(0, 7)))] : days;
  const key = d => byMonth ? d.slice(0, 7) : d;
  const trend = buckets.map(b => ({ b, temp: tv.filter(x => key(x.d) === b).length, park: 0, tot: 0 }));
  const tIdx = new Map(trend.map((x, i) => [x.b, i]));
  pRows.forEach(r => Object.entries(r.d).forEach(([d, v]) => { const x = trend[tIdx.get(key(d))]; if (x) { x.tot++; x.park += v; } }));
  const group = (arr, f) => { const m = new Map(); arr.forEach(x => { const k = f(x) || '(ไม่ระบุ)'; m.set(k, (m.get(k) || 0) + 1); }); return [...m.entries()].sort((a, b) => b[1] - a[1]); };
  return { s, e, days, tv, tRows, plates: new Set(tv.map(x => String(x.t.plate || '').replace(/\s+/g, ''))).size, pRows, park, tot, pct: tot ? park / tot : null, ckDays: ckDays.size, wrong, trend, byMonth,
    byZone: group(tv, x => zoneName(x.t.zone)), byKind: group(tv, x => x.t.kind || 'ชั่วคราว') };
}
function renderPeriod() {
  const P = perState(), box = $('perBody'); if (!box) return;
  const [s, e] = perRange(P.mode, P.a), D = periodData(s, e, P.zone), zs = db.zones;
  const ring = v => { const p = v == null ? 0 : Math.round(v * 100), C = 2 * Math.PI * 26; return `<svg class="ring" viewBox="0 0 64 64" aria-hidden="true"><circle cx="32" cy="32" r="26" fill="none" stroke="var(--line)" stroke-width="7"/><circle cx="32" cy="32" r="26" fill="none" stroke="var(--sign)" stroke-width="7" stroke-linecap="round" stroke-dasharray="${(C * p / 100).toFixed(1)} ${C.toFixed(1)}" transform="rotate(-90 32 32)"/><text x="32" y="37" text-anchor="middle">${v == null ? '—' : p + '%'}</text></svg>`; };
  const kpis = `<div class="pk-grid">
    <div class="pk pk-a"><b>${D.tv.length}</b><span>รถชั่วคราวเข้าจอด (ครั้ง)</span><small>ทะเบียนไม่ซ้ำ ${D.plates} คัน</small></div>
    <div class="pk pk-b"><b>${D.park}</b><span>ช่องประจำมาจอด (คน-วัน)</span><small>จากที่ตรวจ ${D.tot} ครั้ง</small></div>
    <div class="pk pk-c">${ring(D.pct)}<div><b>${D.pct == null ? '—' : pctTxt(D.pct)}</b><span>อัตราการมาจอดช่องประจำ</span><small>${D.pRows.length} คน</small></div></div>
    <div class="pk pk-d"><b>${D.ckDays}</b><span>วันที่มีการตรวจเช็ค</span><small>ทะเบียนไม่ตรง ${D.wrong} ครั้ง</small></div></div>`;
  // กราฟแนวโน้ม
  const hourly = P.mode === 'day', td = today();
  let chartA, chartB = '';
  if (hourly) {
    const HRS = []; for (let h = 6; h <= 21; h++) { const a = String(h).padStart(2, '0') + ':00', z = String(h + 1).padStart(2, '0') + ':00', v = D.tv.filter(x => x.t.from < z && x.t.to > a).length; HRS.push({ label: h + ' น.', v, tip: `${a}–${z} น.: มีรถชั่วคราวในลาน ${v} คัน` }); }
    chartA = chartCard('รถชั่วคราวในลาน แต่ละชั่วโมง', 'แต่ละแท่ง = จำนวนรถชั่วคราวที่อยู่ในลานช่วงชั่วโมงนั้น (ตามเวลาที่ขอเข้า–ออก)', barChart(HRS, { unit: 'คัน', label: 'รถชั่วคราวรายชั่วโมง' }));
  } else {
    const A = D.trend.map(x => { const lbl = D.byMonth ? TH_MON[+x.b.slice(5) - 1] : dLab(x.b), when = D.byMonth ? monLabel(x.b, true) : fmtDate(x.b); const fut = D.byMonth ? x.b > td.slice(0, 7) : x.b > td, now = D.byMonth ? x.b === td.slice(0, 7) : x.b === td;
      return { label: lbl, v: x.temp, cls: now ? 'now' : fut ? 'future' : '', tip: `${when}: รถชั่วคราว ${x.temp} ${D.byMonth ? 'ครั้ง' : 'คัน'}${fut ? ' (จองล่วงหน้า)' : ''}` }; });
    const hasFut = A.some(x => x.cls === 'future'), hasNow = A.some(x => x.cls === 'now');
    chartA = chartCard(`รถชั่วคราวเข้าจอด ${D.byMonth ? 'รายเดือน' : 'รายวัน'}`, D.byMonth ? 'แต่ละแท่ง = จำนวนครั้งที่รถชั่วคราวเข้าจอดในเดือนนั้น (1 คัน 1 วัน = 1 ครั้ง)' : 'แต่ละแท่ง = จำนวนรถชั่วคราวที่ขอเข้าจอดในวันนั้น (คัน)',
      barChart(A, { unit: D.byMonth ? 'ครั้ง' : 'คัน', label: 'รถชั่วคราวเข้าจอด' }),
      `<span><i class="lg lg-a"></i>วันที่ผ่านมา</span>${hasNow ? `<span><i class="lg lg-now"></i>${D.byMonth ? 'เดือนนี้' : 'วันนี้'}</span>` : ''}${hasFut ? '<span><i class="lg lg-fut"></i>จองล่วงหน้า (ยังไม่ถึงวัน)</span>' : ''}`);
    const B = D.trend.filter(x => D.byMonth ? x.b <= td.slice(0, 7) : x.b <= td).map(x => ({ label: D.byMonth ? TH_MON[+x.b.slice(5) - 1] : dLab(x.b), v: x.tot ? x.park / x.tot * 100 : null, cls: 'pct', tip: x.tot ? `${D.byMonth ? monLabel(x.b, true) : fmtDate(x.b)}: มาจอด ${x.park} จาก ${x.tot} ช่องที่ตรวจ (${pctTxt(x.park / x.tot)})` : 'ไม่ได้ตรวจ' }));
    chartB = B.some(x => x.v != null) ? chartCard(`ช่องประจำ: % ที่มาจอดจริง ${D.byMonth ? 'รายเดือน' : 'รายวัน'}`, 'แต่ละแท่ง = จากช่องประจำที่ รปภ. ตรวจ มีกี่ % ที่เจอรถทะเบียนของเจ้าของช่อง (ยิ่งสูงยิ่งใช้ช่องคุ้ม) · ขีด – = วันที่ไม่ได้ตรวจ',
      barChart(B, { pct: true, unit: '% มาจอด', label: 'อัตราการมาจอดช่องประจำ' })) : '';
  }
  const hb = (title, pairs) => { const m = Math.max(1, ...pairs.map(p => p[1])); return `<div class="card third"><h3>${title}</h3>${pairs.length ? pairs.slice(0, 8).map(([k, v]) => `<div class="hbar"><span class="lbl" title="${esc(k)}">${esc(k)}</span><div><div class="bar" style="width:${v / m * 100}%"></div></div><span class="n">${v}</span></div>`).join('') : '<p class="muted">ไม่มีข้อมูลในช่วงนี้</p>'}</div>`; };
  const lowP = D.pRows.filter(r => r.pct != null).sort((a, b) => a.pct - b.pct).slice(0, 8).map(r => [`${r.slot} ${r.person.name}`, Math.round(r.pct * 100)]);
  const hbPct = `<div class="card third"><h3>ช่องประจำ มาจอดน้อยสุด</h3>${lowP.length ? lowP.map(([k, v]) => `<div class="hbar"><span class="lbl" title="${esc(k)}">${esc(k)}</span><div><div class="bar bar-p" style="width:${v}%"></div></div><span class="n">${v}%</span></div>`).join('') : '<p class="muted">ยังไม่มีผลตรวจในช่วงนี้</p>'}</div>`;
  // ตาราง ใครมาจอดเท่าไหร่
  const tTbl = D.tRows.length ? `<table class="tbl"><thead><tr><th>#</th><th>ชื่อ / บริษัท</th><th>ทะเบียน</th><th>ประเภท</th><th>สถานที่</th><th class="num">จำนวนวัน</th><th>มาล่าสุด</th></tr></thead><tbody>${D.tRows.map((r, i) => `<tr><td class="muted">${i + 1}</td><td>${esc(r.name)}</td><td class="nw"><b>${esc(r.plate)}</b></td><td>${esc([...r.kinds].join(', '))}</td><td>${esc([...r.zones].join(', '))}</td><td class="num"><b>${r.n}</b></td><td class="nw">${fmtDate(r.last)}</td></tr>`).join('')}</tbody></table>` : '<p class="muted" style="padding:16px 0">ไม่มีรถชั่วคราวในช่วงนี้</p>';
  const pTbl = D.pRows.length ? `<table class="tbl rate-tbl"><thead><tr><th>สถานที่</th><th>ช่อง</th><th>ชื่อ-นามสกุล</th><th>ทะเบียน</th><th class="num">มาจอด</th><th class="num">วันที่ตรวจ</th><th class="num">%</th></tr></thead><tbody>${D.pRows.map(r => `<tr><td>${esc(zoneName(r.zone))}</td><td class="nw"><b>${esc(r.slot)}</b></td><td>${esc(r.person.name)}${r.person.dept ? `<div class="sub">${esc(r.person.dept)}</div>` : ''}</td><td class="nw">${esc(r.person.plate)}</td><td class="num">${r.park}</td><td class="num">${r.tot}</td><td class="num rate-tot"><b>${pctTxt(r.pct)}</b><i class="rate-bar"><i style="width:${Math.round((r.pct || 0) * 100)}%"></i></i></td></tr>`).join('')}</tbody></table>` : '<p class="muted" style="padding:16px 0">ยังไม่มีผลตรวจเช็คช่องประจำในช่วงนี้</p>';
  box.innerHTML = `<div class="per-bar">
      <div class="seg" role="tablist">${Object.entries(P_MODES).map(([k, v]) => `<button type="button" data-act="per-mode" data-m="${k}" aria-selected="${P.mode === k}">${v}</button>`).join('')}</div>
      <div class="per-nav"><button class="btn ghost sm" data-act="per-nav" data-n="-1" type="button" aria-label="ก่อนหน้า">◀</button><b>${esc(perLabel(P.mode, P.a))}</b><button class="btn ghost sm" data-act="per-nav" data-n="1" type="button" aria-label="ถัดไป">▶</button>${perRange(P.mode, P.a)[0] <= today() && today() <= perRange(P.mode, P.a)[1] ? '' : '<button class="link" data-act="per-now" type="button">กลับมาปัจจุบัน</button>'}</div>
      <div class="per-r"><select id="pZone" aria-label="สถานที่"><option value="">ทุกสถานที่</option>${zs.map(z => `<option value="${esc(z.id)}"${z.id === P.zone ? ' selected' : ''}>${esc(z.name)}</option>`).join('')}</select>
      <button class="btn pri" data-act="per-xlsx" type="button">ดาวน์โหลด Excel</button></div></div>
    ${kpis}
    <div class="sum-grid">
      ${chartA}${chartB}
      ${hb('รถชั่วคราว ตามสถานที่', D.byZone)}${hb('รถชั่วคราว ตามประเภทผู้จอด', D.byKind)}${hbPct}
      <div class="card wide"><div class="per-th"><h3>ใครมาจอดเท่าไหร่</h3><div class="seg">${[['temp', `รถชั่วคราว (${D.tRows.length})`], ['perm', `ช่องประจำ (${D.pRows.length})`]].map(([k, v]) => `<button type="button" data-act="per-view" data-v="${k}" aria-selected="${P.view === k}">${v}</button>`).join('')}</div></div>
      <div class="table-wrap per-tbl">${P.view === 'perm' ? pTbl : tTbl}</div></div>
    </div>`;
}
function exportPeriodXlsx() {
  const P = perState(), [s, e] = perRange(P.mode, P.a), D = periodData(s, e, P.zone), title = `${P_MODES[P.mode]} ${perLabel(P.mode, P.a)}${P.zone ? ' · ' + zoneName(P.zone) : ''}`;
  const H = a => a.map(v => ({ v, s: 2 }));
  const sum = [[{ v: `สรุปการใช้ที่จอด ${title}`, s: 1 }], [{ v: `ช่วงวันที่ ${dmy(s)} ถึง ${dmy(e)} · สร้างจากแอปที่จอดรถ ${fmtTs(Date.now())}`, s: 9 }], [],
    H(['รายการ', 'จำนวน']), [{ v: 'รถชั่วคราวเข้าจอด (ครั้ง)', s: 3 }, { v: D.tv.length, s: 4 }], [{ v: 'ทะเบียนรถชั่วคราวไม่ซ้ำ (คัน)', s: 3 }, { v: D.plates, s: 4 }],
    [{ v: 'ช่องประจำมาจอด (คน-วัน)', s: 3 }, { v: D.park, s: 4 }], [{ v: 'ช่องประจำที่ตรวจ (ครั้ง)', s: 3 }, { v: D.tot, s: 4 }], [{ v: 'อัตราการมาจอดช่องประจำ', s: 3 }, D.pct == null ? { v: '', s: 4 } : { v: D.pct, s: 6 }],
    [{ v: 'วันที่มีการตรวจเช็ค', s: 3 }, { v: D.ckDays, s: 4 }], [{ v: 'ทะเบียนไม่ตรง (ครั้ง)', s: 3 }, { v: D.wrong, s: 4 }], [],
    H([D.byMonth ? 'เดือน' : 'วันที่', 'รถชั่วคราว (ครั้ง)', 'ช่องประจำมาจอด', 'ช่องประจำที่ตรวจ', '% มาจอด']),
    ...D.trend.map(x => [{ v: D.byMonth ? monLabel(x.b, true) : dmy(x.b), s: 3 }, { v: x.temp, s: 4 }, { v: x.park, s: 4 }, { v: x.tot, s: 4 }, x.tot ? { v: x.park / x.tot, s: 6 } : { v: '', s: 4 }])];
  const tS = [[{ v: `รถชั่วคราว ${title}`, s: 1 }], H(['ลำดับ', 'ชื่อ / บริษัท', 'ทะเบียน', 'ประเภท', 'สถานที่', 'จำนวนวัน', 'มาล่าสุด']),
    ...D.tRows.map((r, i) => [{ v: i + 1, s: 4 }, { v: r.name, s: 3 }, { v: r.plate, s: 3 }, { v: [...r.kinds].join(', '), s: 3 }, { v: [...r.zones].join(', '), s: 3 }, { v: r.n, s: 4 }, { v: dmy(r.last), s: 4 }])];
  const pS = [[{ v: `ช่องประจำ ${title}`, s: 1 }], H(['ลำดับ', 'สถานที่', 'ช่อง', 'ชื่อ-นามสกุล', 'รหัส', 'แผนก', 'ทะเบียน', 'วันที่จอด', 'วันทั้งหมด', '%']),
    ...D.pRows.map((r, i) => { const ri = i + 3; return [{ v: i + 1, s: 4 }, { v: zoneName(r.zone), s: 3 }, { v: r.slot, s: 4 }, { v: r.person.name, s: 3 }, { v: r.person.empId || '', s: 3 }, { v: r.person.dept || '', s: 3 }, { v: r.person.plate || '', s: 3 }, { v: r.park, s: 4 }, { v: r.tot, s: 4 }, { f: `IF(I${ri}>0,H${ri}/I${ri},"")`, v: r.pct == null ? '' : r.pct, s: 6 }]; })];
  const lS = [[{ v: `รายการรถชั่วคราวรายวัน ${title}`, s: 1 }], H(['วันที่', 'เวลา', 'ชื่อ / บริษัท', 'ทะเบียน', 'ประเภท', 'สถานที่', 'ช่อง', 'หมายเหตุ', 'บันทึกโดย']),
    ...D.tv.slice().sort((a, b) => a.d.localeCompare(b.d) || a.t.from.localeCompare(b.t.from)).map(({ t, d }) => [{ v: dmy(d), s: 3 }, { v: `${t.from}–${t.to}`, s: 4 }, { v: t.name, s: 3 }, { v: t.plate, s: 3 }, { v: t.kind || '', s: 3 }, { v: zoneName(t.zone), s: 3 }, { v: t.slot || '', s: 4 }, { v: t.note || '', s: 3 }, { v: t.createdBy || '', s: 3 }])];
  const blob = xBook([{ name: 'สรุป', xml: xSheet(sum, { widths: [30, 18, 16, 16, 12], merges: ['A1:E1', 'A2:E2'] }) },
    { name: 'รถชั่วคราว', xml: xSheet(tS, { widths: [7, 32, 14, 22, 26, 11, 14], merges: ['A1:G1'], freeze: [0, 2] }) },
    { name: 'ช่องประจำ', xml: xSheet(pS, { widths: [7, 20, 7, 26, 12, 20, 14, 10, 11, 9], merges: ['A1:J1'], freeze: [0, 2] }) },
    { name: 'รายการรายวัน', xml: xSheet(lS, { widths: [14, 13, 30, 14, 20, 22, 7, 26, 18], merges: ['A1:I1'], freeze: [0, 2] }) }]);
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `สรุปที่จอด-${P_MODES[P.mode]}-${s}${s === e ? '' : '-ถึง-' + e}.xlsx`; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 800);
  toast('ดาวน์โหลด Excel แล้ว');
}

/* ================= อัตราการมาจอดช่องประจำ (รายเดือน) =================
   นับจากผลตรวจเช็ค: วันที่ช่องนั้นถูกตรวจ = วันทั้งหมด / วันที่ทะเบียนตรงกะใดกะหนึ่ง = วันที่จอด
   ผูกกับคนที่มีสิทธิ์จอดในวันที่ตรวจ (เก็บไว้ในผลตรวจ) เปลี่ยนเจ้าของกลางเดือนก็แยกแถวให้เอง */
const TH_MON = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];
const TH_MONL = ['มกราคม', 'กุมภาพันธ์', 'มีนาคม', 'เมษายน', 'พฤษภาคม', 'มิถุนายน', 'กรกฎาคม', 'สิงหาคม', 'กันยายน', 'ตุลาคม', 'พฤศจิกายน', 'ธันวาคม'];
const monLabel = (ym, long) => { const [y, m] = ym.split('-').map(Number); return long ? `${TH_MONL[m - 1]} ${y + 543}` : `${TH_MON[m - 1]} ${String(y + 543).slice(2)}`; };
const monList = (a, b) => { const out = []; let [y, m] = a.split('-').map(Number); const [y2, m2] = b.split('-').map(Number); while ((y < y2 || (y === y2 && m <= m2)) && out.length < 24) { out.push(`${y}-${String(m).padStart(2, '0')}`); if (++m > 12) { m = 1; y++; } } return out; };
const monDays = ym => { const [y, m] = ym.split('-').map(Number); return new Date(Date.UTC(y, m, 0)).getUTCDate(); };
const normName = s => String(s || '').replace(/^(คุณ|นาย|นางสาว|นาง|น\.ส\.)\s*/, '').replace(/\s+/g, ' ').trim();
function personOf(exp) {   // หาข้อมูลพนักงานจากผลตรวจ (id ช่องประจำ หรือชื่อ)
  const p = (exp.id && db.permanent.find(x => x.id === exp.id)) || db.permanent.find(x => normName(x.name) === normName(exp.name));
  return { key: p ? p.id : 'n:' + normName(exp.name), name: exp.name, plate: (p && p.plate) || exp.plate, empId: p ? p.empId : '', dept: p ? p.dept : '', division: p ? p.division : '' };
}
/* คืน { zones: [{ z, days:Set(วันที่ที่ลานนี้มีการตรวจ), rows:[{ slot, person, d:{date:1|0} }] }] } ของเดือน ym */
function monthRate(ym, zid) {
  const out = [];
  db.zones.filter(z => !z.free && (!zid || z.id === zid)).forEach(z => {
    const docs = db.checks.filter(c => c.zone === z.id && c.date.slice(0, 7) === ym), days = new Set(), rows = new Map();
    docs.forEach(c => Object.values(c.items || {}).forEach(it => {
      if (!it || !it.r) return; days.add(c.date);
      if (!it.exp) return;
      const per = personOf(it.exp), k = normSlot(it.slot) + '|' + per.key;
      if (!rows.has(k)) rows.set(k, { slot: it.slot, person: per, d: {} });
      const r = rows.get(k), v = it.r === 'ok' ? 1 : 0;
      r.d[c.date] = Math.max(r.d[c.date] ?? 0, v);   // ทะเบียนตรงกะใดกะหนึ่ง = 1
    }));
    const list = [...rows.values()].map(r => { const v = Object.values(r.d); r.park = v.filter(x => x === 1).length; r.tot = v.length; r.pct = r.tot ? r.park / r.tot : null; return r; })
      .sort((a, b) => String(a.slot).localeCompare(String(b.slot), undefined, { numeric: true }) || Object.keys(a.d).sort()[0].localeCompare(Object.keys(b.d).sort()[0]));
    out.push({ z, days, rows: list });
  });
  return out;
}
/* รวมหลายเดือน: แถวละคน (ต่อสถานที่ + ช่อง) พร้อม % รายเดือนและรวม */
function rateMatrix(months, zid) {
  const per = new Map();
  months.forEach(ym => monthRate(ym, zid).forEach(({ z, rows }) => rows.forEach(r => {
    const k = z.id + '|' + normSlot(r.slot) + '|' + r.person.key;
    if (!per.has(k)) per.set(k, { z, slot: r.slot, person: r.person, m: {}, park: 0, tot: 0 });
    const o = per.get(k); o.m[ym] = { park: r.park, tot: r.tot }; o.park += r.park; o.tot += r.tot;
  })));
  return [...per.values()].map(o => ({ ...o, pct: o.tot ? o.park / o.tot : null }))
    .sort((a, b) => zoneName(a.z.id).localeCompare(zoneName(b.z.id)) || String(a.slot).localeCompare(String(b.slot), undefined, { numeric: true }));
}
const pctTxt = v => v == null ? '—' : (Math.round(v * 1000) / 10).toFixed(1).replace(/\.0$/, '') + '%';
function rateState() {
  const cur = today().slice(0, 7);
  if (!S.rate) { const prev = monList(addDays(today().slice(0, 8) + '01', -1).slice(0, 7), cur)[0]; S.rate = { from: prev, to: cur, zone: '', th: '', sort: 'slot' }; }
  return S.rate;
}
function renderRate() {
  const R = rateState(), box = $('rateBody'); if (!box) return;
  const zs = db.zones.filter(z => !z.free), months = monList(R.from <= R.to ? R.from : R.to, R.from <= R.to ? R.to : R.from), th = R.th === '' ? null : Math.max(0, Math.min(100, +R.th)) / 100;
  let rows = rateMatrix(months, R.zone);
  if (R.sort === 'pct') rows = rows.slice().sort((a, b) => (a.pct ?? 2) - (b.pct ?? 2));
  const low = th == null ? 0 : rows.filter(r => r.pct != null && r.pct < th).length;
  const cell = (o) => o && o.tot ? `<b>${pctTxt(o.park / o.tot)}</b><small>${o.park}/${o.tot}</small>` : '<span class="muted">—</span>';
  box.innerHTML = `<div class="card wide rate-card">
    <div class="rate-head"><div><h3>อัตราการมาจอดช่องประจำ</h3><p class="muted">วันที่จอด = วันที่ทะเบียนตรงกะใดกะหนึ่ง · วันทั้งหมด = วันที่ช่องนั้นถูกตรวจเช็ค</p></div>
      <div class="rate-ctl">
        <label>สถานที่<select id="rZone"><option value="">ทุกสถานที่</option>${zs.map(z => `<option value="${esc(z.id)}"${z.id === R.zone ? ' selected' : ''}>${esc(z.name)}</option>`).join('')}</select></label>
        <label>ตั้งแต่เดือน<input id="rFrom" type="month" value="${R.from}" max="${today().slice(0, 7)}"></label>
        <label>ถึงเดือน<input id="rTo" type="month" value="${R.to}" max="${today().slice(0, 7)}"></label>
        <label>ไฮไลต์ต่ำกว่า<span class="rate-th"><input id="rTh" type="number" min="0" max="100" step="5" value="${esc(R.th)}" placeholder="—">%</span></label>
        <label>เรียง<select id="rSort"><option value="slot"${R.sort === 'slot' ? ' selected' : ''}>ตามช่อง</option><option value="pct"${R.sort === 'pct' ? ' selected' : ''}>% น้อยไปมาก</option></select></label>
        <button class="btn pri" data-act="rate-xlsx" type="button">ดาวน์โหลด Excel</button>
      </div></div>
    ${rows.length ? `<p class="rate-note">${rows.length} คน · ${months.length} เดือน${th != null ? ` · <b class="${low ? 'rate-low-t' : ''}">ต่ำกว่า ${Math.round(th * 100)}% : ${low} คน</b>` : ''}</p>
    <div class="table-wrap"><table class="tbl rate-tbl"><thead><tr><th>สถานที่</th><th>ช่อง</th><th>ชื่อ-นามสกุล</th><th>ทะเบียน</th>${months.map(m => `<th class="num">${monLabel(m)}</th>`).join('')}<th class="num">รวม</th></tr></thead><tbody>
    ${rows.map(r => `<tr class="${th != null && r.pct != null && r.pct < th ? 'rate-low' : ''}"><td>${esc(r.z.name)}</td><td class="nw"><b>${esc(r.slot)}</b></td><td>${esc(r.person.name)}${r.person.dept ? `<div class="sub">${esc(r.person.dept)}</div>` : ''}</td><td class="nw">${esc(r.person.plate)}</td>
      ${months.map(m => `<td class="num">${cell(r.m[m])}</td>`).join('')}<td class="num rate-tot">${cell(r)}<i class="rate-bar"><i style="width:${r.pct == null ? 0 : Math.round(r.pct * 100)}%"></i></i></td></tr>`).join('')}
    </tbody></table></div>` : '<p class="muted" style="padding:18px 0">ยังไม่มีผลตรวจเช็คในช่วงเดือนนี้</p>'}</div>`;
  thaiDates(box);
}
function rateBind() {
  document.addEventListener('change', e => {
    const t = e.target;
    if (t.id === 'pZone') { perState().zone = t.value; setTimeout(renderPeriod, 0); return; }
    const R = S.rate; if (!R || !t.id || !/^r(Zone|From|To|Th|Sort)$/.test(t.id)) return;
    const v = t.value;
    if (t.id === 'rZone') R.zone = v; if (t.id === 'rSort') R.sort = v; if (t.id === 'rTh') R.th = v === '' ? '' : String(Math.max(0, Math.min(100, +v || 0)));
    if (t.id === 'rFrom' && /^\d{4}-\d{2}$/.test(v)) R.from = v; if (t.id === 'rTo' && /^\d{4}-\d{2}$/.test(v)) R.to = v;
    setTimeout(renderRate, 0);
  });
}

/* ---------- เขียนไฟล์ .xlsx เอง (มีสี เส้นตาราง สูตร) ไม่ต้องโหลดไลบรารีจากเน็ต ---------- */
const CRC_T = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = b => { let c = 0xFFFFFFFF; for (let i = 0; i < b.length; i++) c = CRC_T[(c ^ b[i]) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };
function zipStore(files) {   // ZIP แบบไม่บีบอัด (Excel เปิดได้ปกติ)
  const enc = new TextEncoder(), parts = [], central = []; let off = 0;
  const u16 = v => [v & 255, (v >>> 8) & 255], u32 = v => [v & 255, (v >>> 8) & 255, (v >>> 16) & 255, (v >>> 24) & 255];
  files.forEach(([name, text]) => {
    const nb = enc.encode(name), data = enc.encode(text), crc = crc32(data);
    const head = [...u32(0x04034b50), ...u16(20), ...u16(0x0800), ...u16(0), ...u16(0), ...u16(0x21), ...u32(crc), ...u32(data.length), ...u32(data.length), ...u16(nb.length), ...u16(0)];
    parts.push(new Uint8Array(head), nb, data);
    central.push(new Uint8Array([...u32(0x02014b50), ...u16(20), ...u16(20), ...u16(0x0800), ...u16(0), ...u16(0), ...u16(0x21), ...u32(crc), ...u32(data.length), ...u32(data.length), ...u16(nb.length), ...u16(0), ...u16(0), ...u16(0), ...u16(0), ...u32(0), ...u32(off)]), nb);
    off += head.length + nb.length + data.length;
  });
  const cSize = central.reduce((s, p) => s + p.length, 0);
  return new Blob([...parts, ...central, new Uint8Array([...u32(0x06054b50), 0, 0, 0, 0, ...u16(files.length), ...u16(files.length), ...u32(cSize), ...u32(off), 0, 0])], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}
const xEsc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
const colL = n => { let s = ''; n++; while (n) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = (n - m - 1) / 26; } return s; };
/* style ids: 0 ปกติ 1 หัวเรื่อง 2 หัวตาราง 3 ข้อความ 4 ตัวเลขกลาง 5 วันที่ไม่ได้ตรวจ(เทา) 6 % 7 % ต่ำกว่าเกณฑ์ 8 ข้อความต่ำกว่าเกณฑ์ 9 คำอธิบาย 10 หัววันเสาร์อาทิตย์ */
const XSTYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<fonts count="5"><font><sz val="10"/><name val="Tahoma"/></font><font><b/><sz val="14"/><name val="Tahoma"/></font><font><b/><sz val="10"/><name val="Tahoma"/></font><font><b/><sz val="10"/><color rgb="FFC00000"/><name val="Tahoma"/></font><font><i/><sz val="9"/><color rgb="FF595959"/><name val="Tahoma"/></font></fonts>
<fills count="6"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFDDEBF7"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFD9D9D9"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFFCE4E4"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFFFF2CC"/></patternFill></fill></fills>
<borders count="2"><border/><border><left style="thin"><color rgb="FFA6A6A6"/></left><right style="thin"><color rgb="FFA6A6A6"/></right><top style="thin"><color rgb="FFA6A6A6"/></top><bottom style="thin"><color rgb="FFA6A6A6"/></bottom></border></borders>
<cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="11">
<xf/>
<xf fontId="1" applyFont="1"/>
<xf fontId="2" fillId="2" borderId="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>
<xf borderId="1" applyBorder="1" applyAlignment="1"><alignment vertical="center"/></xf>
<xf borderId="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>
<xf fillId="3" borderId="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>
<xf numFmtId="10" fontId="2" borderId="1" applyNumberFormat="1" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>
<xf numFmtId="10" fontId="3" fillId="4" borderId="1" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>
<xf fillId="4" borderId="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center"/></xf>
<xf fontId="4" applyFont="1"/>
<xf fontId="2" fillId="5" borderId="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>
</cellXfs></styleSheet>`;
function xSheet(rows, opt = {}) {   // rows: [[cell...]] cell = {v, s, f} หรือค่า
  const cols = (opt.widths || []).map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('');
  const body = rows.map((r, ri) => `<row r="${ri + 1}"${opt.heights && opt.heights[ri] ? ` ht="${opt.heights[ri]}" customHeight="1"` : ''}>${r.map((c, ci) => {
    if (c == null) return ''; const o = typeof c === 'object' ? c : { v: c }, ref = colL(ci) + (ri + 1), s = o.s ? ` s="${o.s}"` : '';
    if (o.f) return `<c r="${ref}"${s}${typeof o.v === 'string' ? ' t="str"' : ''}><f>${xEsc(o.f)}</f>${o.v != null && o.v !== '' ? `<v>${xEsc(o.v)}</v>` : ''}</c>`;
    if (o.v == null || o.v === '') return s ? `<c r="${ref}"${s}/>` : '';
    return typeof o.v === 'number' ? `<c r="${ref}"${s}><v>${o.v}</v></c>` : `<c r="${ref}"${s} t="inlineStr"><is><t xml:space="preserve">${xEsc(o.v)}</t></is></c>`;
  }).join('')}</row>`).join('');
  const merges = (opt.merges || []).length ? `<mergeCells count="${opt.merges.length}">${opt.merges.map(m => `<mergeCell ref="${m}"/>`).join('')}</mergeCells>` : '';
  const pane = opt.freeze ? `<sheetViews><sheetView workbookViewId="0"><pane xSplit="${opt.freeze[0]}" ySplit="${opt.freeze[1]}" topLeftCell="${colL(opt.freeze[0])}${opt.freeze[1] + 1}" activePane="bottomRight" state="frozen"/></sheetView></sheetViews>` : '';
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>${pane}<sheetFormatPr defaultRowHeight="18"/>${cols ? `<cols>${cols}</cols>` : ''}<sheetData>${body}</sheetData>${merges}<pageMargins left="0.3" right="0.3" top="0.4" bottom="0.4" header="0.2" footer="0.2"/><pageSetup paperSize="9" orientation="landscape" fitToWidth="1" fitToHeight="0"/></worksheet>`;
}
function xBook(sheets) {   // sheets: [{name, xml}]
  const safe = n => n.replace(/[\\/?*[\]:]/g, ' ').slice(0, 31);
  const files = [
    ['[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sheets.map((s, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>`],
    ['_rels/.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
    ['xl/workbook.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheets.map((s, i) => `<sheet name="${xEsc(safe(s.name))}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets><calcPr calcId="191029" fullCalcOnLoad="1"/></workbook>`],
    ['xl/_rels/workbook.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((s, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`],
    ['xl/styles.xml', XSTYLES],
    ...sheets.map((s, i) => [`xl/worksheets/sheet${i + 1}.xml`, s.xml])
  ];
  return zipStore(files);
}
/* แผ่นรายเดือนต่อสถานที่ หน้าตาเหมือนไฟล์เดิม: ลำดับ รหัส ชื่อ นามสกุล แผนก ฝ่าย ทะเบียน ช่อง หมายเหตุ | 1..31 | วันที่จอด วันทั้งหมด % */
function monthSheet(ym, z, rows, days, th) {
  const nd = monDays(ym), D0 = 9, cP = D0 + 31, cT = cP + 1, cR = cT + 1, last = colL(cR);
  const head = ['ลำดับที่', 'รหัส', 'ชื่อ', 'นามสกุล', 'แผนก', 'ฝ่าย', 'ทะเบียนรถ', 'หมายเลขช่องจอด', 'หมายเหตุ'];
  const dow = d => new Date(`${ym}-${String(d).padStart(2, '0')}T00:00:00Z`).getUTCDay();
  const out = [[{ v: `ข้อมูลที่จอดรถยนต์ ${z.name} ประจำเดือน ${monLabel(ym, true)}`, s: 1 }], [{ v: 'สร้างจากผลตรวจเช็คในแอปที่จอดรถ · 1 = ทะเบียนตรงกะใดกะหนึ่ง · 0 = ตรวจแล้วไม่พบรถ/ทะเบียนไม่ตรง · ช่องว่าง = วันนั้นไม่ได้ตรวจช่องนี้ · คอลัมน์สีเทา = วันที่ไม่มีการตรวจลานนี้ · สีเหลือง = เสาร์-อาทิตย์', s: 9 }]];
  const hr = head.map(v => ({ v, s: 2 }));
  for (let d = 1; d <= 31; d++) { const date = `${ym}-${String(d).padStart(2, '0')}`; hr.push(d > nd ? { v: '', s: 5 } : { v: d, s: days.has(date) ? ([0, 6].includes(dow(d)) ? 10 : 2) : 5 }); }
  hr.push({ v: 'วันที่จอด', s: 2 }, { v: 'วันทั้งหมด', s: 2 }, { v: '%', s: 2 }); out.push(hr);
  rows.forEach((r, i) => {
    const ri = out.length + 1, nm = normName(r.person.name).split(' '), low = th != null && r.pct != null && r.pct < th, ts = low ? 8 : 3;
    const row = [{ v: i + 1, s: 4 }, { v: r.person.empId || '', s: ts }, { v: nm[0] || '', s: ts }, { v: nm.slice(1).join(' '), s: ts }, { v: r.person.dept || '', s: ts }, { v: r.person.division || '', s: ts }, { v: r.person.plate || '', s: ts }, { v: `ช่อง ${r.slot}`, s: ts }, { v: '', s: ts }];
    for (let d = 1; d <= 31; d++) { const date = `${ym}-${String(d).padStart(2, '0')}`, v = r.d[date]; row.push(d > nd || !days.has(date) ? { v: v ?? '', s: 5 } : { v: v ?? '', s: 4 }); }
    row.push({ f: `SUM(${colL(D0)}${ri}:${colL(D0 + 30)}${ri})`, v: r.park, s: 4 }, { f: `COUNT(${colL(D0)}${ri}:${colL(D0 + 30)}${ri})`, v: r.tot, s: 4 }, { f: `IF(${colL(cT)}${ri}>0,${colL(cP)}${ri}/${colL(cT)}${ri},"")`, v: r.pct == null ? '' : r.pct, s: low ? 7 : 6 });
    out.push(row);
  });
  if (!rows.length) out.push([{ v: 'ยังไม่มีผลตรวจเช็คของเดือนนี้', s: 9 }]);
  out.push([], [{ v: `วันที่มีการตรวจลานนี้ ${days.size} วัน${th != null ? ` · เกณฑ์ ${Math.round(th * 100)}% (แถวสีชมพู = ต่ำกว่าเกณฑ์)` : ''}`, s: 9 }]);
  return xSheet(out, { widths: [7, 13, 13, 15, 22, 16, 18, 13, 10, ...Array(31).fill(3.6), 9, 10, 9], merges: [`A1:${last}1`, `A2:${last}2`], freeze: [9, 3], heights: { 2: 30 } });
}
function exportRateXlsx() {
  const R = rateState(), months = monList(R.from <= R.to ? R.from : R.to, R.from <= R.to ? R.to : R.from), th = R.th === '' ? null : +R.th / 100;
  const sheets = [], mat = rateMatrix(months, R.zone);
  // แผ่นสรุปหลายเดือน
  const sh = [[{ v: `สรุปอัตราการมาจอดช่องประจำ ${monLabel(months[0], true)}${months.length > 1 ? ' ถึง ' + monLabel(months[months.length - 1], true) : ''}`, s: 1 }],
    [{ v: 'แต่ละเดือนแสดง % (วันที่จอด/วันทั้งหมด) · รวม = รวมทุกเดือนที่เลือก', s: 9 }],
    ['ลำดับ', 'สถานที่', 'ช่อง', 'ชื่อ-นามสกุล', 'รหัส', 'แผนก', 'ทะเบียน', ...months.map(m => monLabel(m)), 'วันที่จอด', 'วันทั้งหมด', '% รวม'].map(v => ({ v, s: 2 }))];
  mat.forEach((r, i) => {
    const low = th != null && r.pct != null && r.pct < th, ts = low ? 8 : 3, ri = sh.length + 1, c0 = 7 + months.length;
    sh.push([{ v: i + 1, s: 4 }, { v: r.z.name, s: ts }, { v: r.slot, s: 4 }, { v: r.person.name, s: ts }, { v: r.person.empId || '', s: ts }, { v: r.person.dept || '', s: ts }, { v: r.person.plate || '', s: ts },
      ...months.map(m => { const o = r.m[m]; return o && o.tot ? { v: o.park / o.tot, s: th != null && o.park / o.tot < th ? 7 : 6 } : { v: '', s: 5 }; }),
      { v: r.park, s: 4 }, { v: r.tot, s: 4 }, { f: `IF(${colL(c0 + 1)}${ri}>0,${colL(c0)}${ri}/${colL(c0 + 1)}${ri},"")`, v: r.pct == null ? '' : r.pct, s: low ? 7 : 6 }]);
  });
  if (!mat.length) sh.push([{ v: 'ยังไม่มีผลตรวจเช็คในช่วงนี้', s: 9 }]);
  if (th != null) sh.push([], [{ v: `เกณฑ์ ${Math.round(th * 100)}% · ต่ำกว่าเกณฑ์ ${mat.filter(r => r.pct != null && r.pct < th).length} คน (แถวสีชมพู)`, s: 9 }]);
  const lastS = colL(9 + months.length);
  sheets.push({ name: 'สรุปหลายเดือน', xml: xSheet(sh, { widths: [6, 18, 7, 26, 13, 22, 16, ...months.map(() => 10), 10, 10, 10], merges: [`A1:${lastS}1`, `A2:${lastS}2`], freeze: [4, 3] }) });
  months.forEach(ym => monthRate(ym, R.zone).forEach(({ z, rows, days }) => sheets.push({ name: `${z.name.replace(/\s*\(.*\)/, '').slice(0, 20)} ${monLabel(ym)}`, xml: monthSheet(ym, z, rows, days, th) })));
  const fn = `อัตราการจอด-${months[0]}${months.length > 1 ? '-ถึง-' + months[months.length - 1] : ''}.xlsx`;
  const a = document.createElement('a'); a.href = URL.createObjectURL(xBook(sheets)); a.download = fn; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 800);
  toast('ดาวน์โหลด Excel แล้ว');
}

/* ---------- ข้อมูล ---------- */
function renderData() {
  const qb = document.querySelector('[data-dtab="queue"]'); if (qb) qb.hidden = !isAdmin; if (S.dtab === 'queue' && !isAdmin) S.dtab = 'perm';
  $('qFore').hidden = true; $('dTable').parentElement.hidden = false;
  document.querySelectorAll('[data-dtab]').forEach(b => b.setAttribute('aria-selected', b.dataset.dtab === S.dtab));
  if (S.dtab === 'reg') return renderReg();
  if (S.dtab === 'queue') return renderQueue();
  $('dCards').hidden = true; $('dZone').hidden = false;
  const perm = S.dtab === 'perm', chk = S.dtab === 'chk';
  const zlist = perm ? db.zones.filter(isPermZone) : chk ? db.zones.filter(z => !z.free) : db.zones, zv = $('dZone').value;
  $('dZone').innerHTML = '<option value="">ทุกสถานที่</option>' + zlist.map(z => `<option value="${esc(z.id)}">${esc(z.name)}</option>`).join(''); $('dZone').value = zlist.some(z => z.id === zv) ? zv : '';
  const sv = $('dStatus').value, sopts = chk ? [['', 'ทุกวัน'], ['issue', 'มีรายการผิดปกติ']] : perm ? [['', 'ทุกสถานะ'], ['on', 'ใช้งานอยู่'], ['off', 'คืนช่องแล้ว']] : [['', 'ทุกสถานะ'], ['live', 'ยังใช้งาน'], ['now', 'กำลังจอด'], ['upcoming', 'จองล่วงหน้า'], ['expired', 'สิ้นสุดแล้ว'], ['cancelled', 'ยกเลิก']];
  $('dStatus').innerHTML = sopts.map(([v, l]) => `<option value="${v}">${l}</option>`).join(''); $('dStatus').value = sopts.some(o => o[0] === sv) ? sv : '';
  $('dNew').textContent = chk ? '+ เริ่มตรวจวันนี้' : perm ? '+ ลงทะเบียนช่องประจำ' : '+ บันทึกการจอง'; $('dImport').hidden = !perm; $('dExportForm').hidden = !perm; $('dExportNotice').hidden = !perm;
  const q = $('dQ').value.trim().toLowerCase(), fz = $('dZone').value, fs_ = $('dStatus').value;
  if (chk) {
    const rows = dataRowsChk(q, fz, fs_);
    $('dCount').textContent = `${rows.length} วันที่ตรวจ`;
    $('dTable').innerHTML = `<thead><tr><th>วันที่</th><th>สถานที่</th><th>ตรวจแล้ว</th><th>ไม่มีรถ</th><th>ทะเบียนไม่ตรง / รถอื่น</th><th>ผู้ตรวจ</th><th></th></tr></thead><tbody>` +
      (rows.map(({ c, n, tot, none, wrong, who }) => `<tr><td class="nw">${fmtDate(c.date)}<div class="sub">${SHIFTS[ckShiftOf(c)].name}</div></td><td>${esc(zoneName(c.zone))}</td><td class="nw">${n}/${tot}</td><td>${none ? `<b>${none}</b>` : 0}</td><td>${wrong ? `<b style="color:var(--stop)">${wrong}</b>` : 0}</td><td class="sub">${esc(who)}<br>${fmtTs(c.updatedAt)}</td>
        <td class="keep nw"><button class="link" data-act="ck-open" data-id="${esc(c.id)}">เปิด</button></td></tr>`).join('') || '<tr><td colspan="7" class="muted" style="text-align:center;padding:28px">ยังไม่มีการตรวจเช็ค</td></tr>') + '</tbody>';
    return;
  }
  if (perm) {
    const rows = dataRowsPerm(q, fz, fs_);
    $('dCount').textContent = `${rows.length} รายการ`;
    $('dTable').innerHTML = `<thead><tr><th>ชื่อ-นามสกุล</th><th>รหัส</th><th>ทะเบียน</th><th>ฝ่าย / แผนก</th><th>สถานที่</th><th>ช่อง</th><th>สถานะ</th><th>แก้ไขล่าสุด</th><th></th></tr></thead><tbody>` +
      (rows.map(p => `<tr class="${p.active ? '' : 'off'}"><td><b>${esc(p.name)}</b></td><td class="nw">${esc(p.empId)}</td><td class="nw"><span class="plate-pill">${esc(p.plate)}</span></td><td>${esc(p.division)}<div class="sub">${esc(p.dept)}</div></td><td>${esc(zoneName(p.zone))}</td><td class="c-slot"><b>${esc(p.slot)}</b>${p.active && hasMove(p) ? `<div class="sub" style="color:#1F57B0">→ ${moveZone(p) !== p.zone ? esc(zoneName(moveZone(p))) + ' ' : ''}ช่อง ${esc(p.move.slot)}<br>ตั้งแต่ ${fmtDate(p.move.date)}</div>` : ""}${p.active && p.endDate ? `<div class="sub" style="color:#B4471A">ถึง ${fmtDate(p.endDate)}</div>` : ""}</td>
        <td class="keep nw"><span class="status ${p.active ? 'st-perm' : 'st-expired'}">${p.active ? 'ใช้งานอยู่' : 'คืนช่องแล้ว'}</span></td><td class="keep nw sub">${fmtTs(p.updatedAt)}<br>${esc(p.updatedBy || '')}</td>
        <td class="keep nw"><button class="link" data-act="goto-perm" data-id="${esc(p.id)}">ดูในผัง</button>${p.active ? `<button class="link" data-act="notice" data-kind="perm" data-id="${esc(p.id)}">แจ้งช่อง</button>` : ''}<button class="link" data-act="edit-perm" data-id="${esc(p.id)}">แก้ไข</button><button class="link" data-act="toggle-perm" data-id="${esc(p.id)}">${p.active ? 'คืนช่อง' : 'ใช้งานอีกครั้ง'}</button><button class="link" data-act="hist" data-kind="perm" data-id="${esc(p.id)}">ประวัติ</button><button class="link danger" data-act="del-perm" data-id="${esc(p.id)}">ลบ</button></td></tr>`).join('')
        || '<tr><td colspan="9" class="muted" style="text-align:center;padding:28px">ยังไม่มีข้อมูล ลงทะเบียนหรือนำเข้าไฟล์ Excel</td></tr>') + '</tbody>';
  } else {
    const rows = dataRowsTemp(q, fz, fs_);
    $('dCount').textContent = `${rows.length} รายการ`;
    $('dTable').innerHTML = `<thead><tr><th>วันที่</th><th>เวลา</th><th>ชื่อ / บริษัท</th><th>ทะเบียน</th><th>สถานที่</th><th>ช่อง</th><th>สถานะ</th><th>บันทึกโดย</th><th></th></tr></thead><tbody>` +
      (rows.slice(0, 500).map(t => { const st = tStatus(t); return `<tr class="${st === 'expired' ? 'off' : ''}"><td class="nw">${fmtDate(t.date)}${isRep(t) ? `<div class="sub">${repBadge(t)}</div>` : isMulti(t) ? `<div class="sub">ถึง ${fmtDate(dEnd(t))} (${dayCount(t)} วัน)</div>` : ''}</td><td class="nw">${esc(t.from)}–${esc(t.to)}</td><td><b>${esc(t.name)}</b><div class="sub">${esc(t.kind || '')}${t.note ? ' / ' + esc(t.note) : ''}</div></td><td class="nw"><span class="plate-pill">${esc(t.plate)}</span></td><td>${esc(zoneName(t.zone))}</td><td class="nw">${esc(t.slot || '—')}</td>
        <td class="keep"><span class="status st-${st}">${ST_TXT[st]}</span></td><td class="keep sub">${esc(t.createdBy || '—')}<br>${fmtTs(t.createdAt)}</td>
        <td class="keep nw"><button class="link" data-act="goto-temp" data-id="${esc(t.id)}">ดูในผัง</button><button class="link" data-act="edit-temp" data-id="${esc(t.id)}">แก้ไข</button>${isLive(t) ? `<button class="link" data-act="cancel-temp" data-id="${esc(t.id)}">ยกเลิก</button>` : ''}<button class="link" data-act="hist" data-kind="temp" data-id="${esc(t.id)}">ประวัติ</button><button class="link danger" data-act="del-temp" data-id="${esc(t.id)}">ลบ</button></td></tr>`; }).join('')
        || '<tr><td colspan="9" class="muted" style="text-align:center;padding:28px">ไม่มีรายการตามตัวกรองนี้</td></tr>') + (rows.length > 500 ? `<tr><td colspan="9" class="muted">แสดง 500 จาก ${rows.length} รายการ ใช้ตัวกรองหรือส่งออก CSV เพื่อดูทั้งหมด</td></tr>` : '') + '</tbody>';
  }
}
/* ================= รอคิวที่จอดระยะยาว (เฉพาะผู้ดูแลระบบ) =================
   คิวรวมของ PILOT PLANT และบ่อบำบัดน้ำเสีย เก็บเป็นเอกสาร docKind 'queue' ใน parkings
   ลำดับ = ord (ผู้ดูแลตั้งเอง)  ช่องว่างที่คาดการณ์คิดจากช่องที่ไม่มีผู้ใช้ / วันสุดท้ายที่ใช้ช่อง / วันที่กำหนดย้ายช่อง
   ยืนยันให้จอด = ตั้งเป็นการย้ายตามกำหนดวัน (ผู้ที่มีช่องอยู่แล้ว: ตั้ง move ในช่องประจำเดิม  รายใหม่: จองช่องไว้ แล้วระบบลงทะเบียนช่องประจำให้เองเมื่อถึงวัน) */
const Q_KIND = { new: 'รายใหม่', move: 'ย้ายสถานที่', slot: 'ย้ายช่องในที่เดิม' };
const qNotify = () => { try { const v = +localStorage.getItem('q_notify'); return [7, 14, 30].includes(v) ? v : 14; } catch (e) { return 14; } };
const permZones = () => db.zones.filter(isPermZone);
/* คิวที่ถึงวันเริ่มใช้ช่องแล้ว (และข้อมูลครบ) ถือว่าเข้าจอดแล้ว: เป็นช่องประจำ ไม่ต้องแสดงในคิวอีก (ถ้าข้อมูลยังไม่ครบ ยังแสดงไว้ให้กรอก) */
const qDone = e => !!(e.assign && e.assign.date <= today() && !qMiss(e).length);
const qList = () => db.queue.filter(e => !qDone(e)).sort((a, b) => (a.ord ?? 1e9) - (b.ord ?? 1e9) || (a.createdAt || 0) - (b.createdAt || 0));
const qWait = () => qList().filter(e => !e.assign);
const qMiss = e => [!String(e.empId || '').trim() && 'รหัสพนักงาน', !String(e.plate || '').trim() && 'ทะเบียนรถ'].filter(Boolean);
const qWaitTag = '<span class="status st-soon">รอข้อมูล</span>';
const qWant = e => e.zone === 'any' ? 'ได้ทั้งสองสถานที่' : zoneName(e.zone);
function vacancies() {
  const td = today(), out = [], key = (z, s) => z + '|' + normSlot(s), reserved = new Set();
  db.permanent.filter(p => p.active && hasMove(p)).forEach(p => reserved.add(key(moveZone(p), p.move.slot)));
  db.queue.filter(e => e.assign).forEach(e => reserved.add(key(e.assign.zone, e.assign.slot)));
  permZones().forEach(z => z.slots.forEach(s => {
    if (isTmpSlot(z, s) || reserved.has(key(z.id, s))) return;
    const h = db.permanent.find(p => p.active && p.zone === z.id && normSlot(p.slot) === normSlot(s));
    if (!h) out.push({ zone: z.id, slot: s, date: td, why: 'ยังไม่มีผู้ใช้ช่อง' });
    else if (hasMove(h)) out.push({ zone: z.id, slot: s, date: h.move.date, why: `${h.name} ย้ายไป${moveZone(h) !== z.id ? zoneName(moveZone(h)) + ' ' : ''}ช่อง ${h.move.slot}` });
    else if (h.endDate) out.push({ zone: z.id, slot: s, date: addDays(h.endDate, 1), why: `${h.name} ใช้ช่องถึง ${fmtDate(h.endDate)}` });
  }));
  out.forEach(v => { if (v.date < td) v.date = td; v.days = Math.round((toD(v.date) - toD(td)) / 864e5); });
  return out.sort((a, b) => a.days - b.days || zoneName(a.zone).localeCompare(zoneName(b.zone)) || String(a.slot).localeCompare(String(b.slot), undefined, { numeric: true }));
}
const qCands = v => qWait().filter(e => (e.zone === 'any' || e.zone === v.zone) && !(e.kind === 'slot' && e.curZone !== v.zone) && !(e.kind === 'move' && e.curZone === v.zone));
const qRank = e => qWait().findIndex(x => x.id === e.id) + 1;
function renderQBanner() {
  const el = $('qBanner'); if (!el) return;
  if (!isAdmin || (S.tab === 'data' && S.dtab === 'queue')) { el.hidden = true; return; }
  const nd = qNotify(), notes = vacancies().filter(v => v.days <= nd).map(v => ({ v, c: qCands(v)[0] })).filter(x => x.c);
  if (!notes.length) { el.hidden = true; return; }
  el.innerHTML = `<div class="qb-t"><b>รอคิวที่จอดระยะยาว</b> · ช่องใกล้ว่าง ${notes.length} ช่อง</div><div class="qb-l">${notes.slice(0, 3).map(({ v, c }) => `<div>${v.days === 0 ? 'ว่างแล้ววันนี้' : 'อีก ' + v.days + ' วัน (' + fmtDate(v.date) + ')'} · ${esc(zoneName(v.zone))} ช่อง ${esc(v.slot)} → คิวที่ ${qRank(c)} ${esc(c.name)}</div>`).join('')}${notes.length > 3 ? `<div class="muted">และอีก ${notes.length - 3} ช่อง</div>` : ''}</div><button class="btn pri sm" type="button" data-act="q-open">ดูคิวและยืนยัน</button>`;
  el.hidden = false;
}
function renderQueue() {
  const nd = qNotify(), perm = permZones(), all = qList(), wait = all.filter(e => !e.assign), res = all.filter(e => e.assign), vac = vacancies();
  $('dZone').hidden = false;
  const zv = $('dZone').value;
  $('dZone').innerHTML = '<option value="">ทุกสถานที่</option>' + perm.map(z => `<option value="${esc(z.id)}">${esc(z.name)}</option>`).join(''); $('dZone').value = perm.some(z => z.id === zv) ? zv : '';
  const sv = $('dStatus').value, so = [['', 'ทุกสถานะ'], ['wait', 'รอคิว'], ['res', 'จองช่องแล้ว'], ['exec', 'ผู้บริหาร']];
  $('dStatus').innerHTML = so.map(([v, l]) => `<option value="${v}">${l}</option>`).join(''); $('dStatus').value = so.some(o => o[0] === sv) ? sv : '';
  $('dNew').textContent = '+ เพิ่มเข้าคิว'; $('dImport').hidden = true;
  const q = $('dQ').value.trim().toLowerCase(), fz = $('dZone').value, f = $('dStatus').value;
  const soon = vac.filter(v => v.days <= nd), now0 = vac.filter(v => v.days === 0);
  const card = (num, unit, title, sub, ico, cls, k) => `<button type="button" class="rcard ${cls}${S.qF && S.qF.t === 'card' && S.qF.v === k ? ' on' : ''}" aria-pressed="${!!(S.qF && S.qF.t === 'card' && S.qF.v === k)}" data-act="q-card" data-f="${k}"><span class="rc-t">${title}</span><span class="rc-i">${ico}</span><b class="rc-n">${num}<small> ${unit}</small></b><span class="rc-s">${sub}</span></button>`;
  $('dCards').hidden = false;
  $('dCards').innerHTML = card(wait.length, 'คน', 'รอคิวทั้งหมด', 'คิวรวม PILOT PLANT และบ่อบำบัด', '≡', 'c-all', 'wait')
    + card(wait.filter(e => e.level === 'exec').length, 'คน', 'ผู้บริหารในคิว', 'ลำดับตั้งเองโดยผู้ดูแล', '★', 'c-soon', 'exec')
    + card(soon.length, 'ช่อง', `ว่างภายใน ${nd} วัน`, `ว่างแล้ววันนี้ ${now0.length} ช่อง`, '⏱', 'c-ok', 'vac')
    + card(res.length, 'คน', 'จองช่องแล้ว', 'รอถึงวันเริ่มใช้ช่อง', '✓', 'c-all', 'res');
  const view = S.qView === 'dash' ? 'dash' : 'list';
  $('dTable').parentElement.hidden = false;
  $('qFore').hidden = false;
  if (view === 'dash') { $('qFore').innerHTML = qToggle(view) + qDashHtml(vac); return renderQRows(wait, res, vac, fz, f, q); }
  const nowV = vac.filter(v => v.days === 0), futV = vac.filter(v => v.days > 0 && v.days <= 180);
  const nowRows = perm.map(z => { const l = nowV.filter(v => v.zone === z.id); if (!l.length) return ''; const c = qCands({ zone: z.id }), c0 = c[0];
    return `<tr class="q-soon"><td class="nw"><b>${esc(z.name)}</b></td><td class="nw"><span class="status st-free">ว่างแล้ว ${l.length} ช่อง</span></td><td><div class="q-chips">${l.map(v => c0 ? `<button type="button" class="q-chip" data-act="q-confirm" data-id="${esc(v.zone)}|${esc(v.slot)}" title="ยืนยันให้จอดช่อง ${esc(v.slot)}">${esc(v.slot)}</button>` : `<span class="q-chip off">${esc(v.slot)}</span>`).join('')}</div></td>
      <td>${c0 ? `คิวที่ ${qRank(c0)} <b>${esc(c0.name)}</b>${c0.level === 'exec' ? ' <span class="status st-vip">ผู้บริหาร</span>' : ''}<div class="sub">${Q_KIND[c0.kind]}${qMiss(c0).length ? ' · ยังขาด' + qMiss(c0).join('/') : ''}${c.length > 1 ? ` · ตรงกัน ${c.length} คน` : ''}</div>` : '<span class="muted">ไม่มีคนรอคิวที่ตรงกับสถานที่นี้</span>'}</td><td class="keep sub">${c0 ? 'กดเลขช่องเพื่อยืนยัน' : ''}</td></tr>`; }).join('');
  const futRows = futV.map(v => { const c = qCands(v), c0 = c[0]; return `<tr class="${v.days <= nd ? 'q-soon' : ''}"><td class="nw"><b>${esc(zoneName(v.zone))}</b> ช่อง <b>${esc(v.slot)}</b></td>
      <td class="nw"><span class="status ${v.days <= nd ? 'st-today' : 'st-expired'}">อีก ${v.days} วัน</span><div class="sub">${fmtDate(v.date)}</div></td><td class="sub">${esc(v.why)}</td>
      <td>${c0 ? `คิวที่ ${qRank(c0)} <b>${esc(c0.name)}</b>${c0.level === 'exec' ? ' <span class="status st-vip">ผู้บริหาร</span>' : ''}<div class="sub">${Q_KIND[c0.kind]}${qMiss(c0).length ? ' · ยังขาด' + qMiss(c0).join('/') : ''}${c.length > 1 ? ` · ตรงกัน ${c.length} คน` : ''}</div>` : '<span class="muted">ไม่มีคนรอคิวที่ตรงกับสถานที่นี้</span>'}</td>
      <td class="keep nw">${c0 ? `<button class="btn pri sm" type="button" data-act="q-confirm" data-id="${esc(v.zone)}|${esc(v.slot)}">ยืนยันให้จอด</button>` : ''}</td></tr>`; }).join('');
  $('qFore').innerHTML = qToggle(view) + `<div class="card"><div class="per-th"><h3>ช่องว่างที่คาดการณ์ <small class="muted" style="font-weight:500">ว่างแล้ว ${nowV.length} · ภายใน 180 วัน ${futV.length} ช่อง</small></h3><div class="row-gap"><span class="muted">แจ้งเตือนล่วงหน้า</span><div class="seg">${[7, 14, 30].map(n => `<button type="button" data-act="q-notify" data-id="${n}" aria-selected="${n === nd}">${n} วัน</button>`).join('')}</div></div></div>
    <p class="muted" style="margin:0 0 10px;font-size:.88rem">คิดจากช่องที่ยังไม่มีผู้ใช้ วันสุดท้ายที่ใช้ช่อง และวันที่กำหนดย้ายช่อง ระบบแนะนำคนแรกในคิวที่ตรงกับสถานที่นั้น (แถวสีเหลืองคือช่องที่ว่างแล้วหรืออยู่ในช่วงแจ้งเตือน)</p>
    <div class="table-wrap q-scroll"><table class="tbl"><thead><tr><th>ช่อง</th><th>ว่างเมื่อ</th><th>สาเหตุ / เลขช่อง</th><th>คิวที่แนะนำ</th><th></th></tr></thead><tbody>${nowRows}${futRows || (nowRows ? '' : '<tr><td colspan="5" class="muted" style="text-align:center;padding:22px">ยังไม่มีช่องที่คาดว่าจะว่าง</td></tr>')}</tbody></table></div></div>`;
  return renderQRows(wait, res, vac, fz, f, q);
}
function qFOk(e, fset) { const F = S.qF; if (!F) return true; if (F.t === 'card') return F.v === 'wait' ? !e.assign : F.v === 'exec' ? e.level === 'exec' : F.v === 'res' ? !!e.assign : true; return fset ? fset.has(e.id) : true; }
function qFTitle() { const F = S.qF; if (!F) return ''; if (F.t === 'card') return { wait: 'รอคิวทั้งหมด', exec: 'ผู้บริหารในคิว', res: 'จองช่องแล้ว' }[F.v] || ''; const r = qDrillData(F, qWait(), vacancies()); return r ? r.title : ''; }
function renderQRows(wait, res, vac, fz, f, q) {
  const fset = S.qF && S.qF.t !== 'card' ? new Set(((qDrillData(S.qF, wait, vac) || {}).people || []).map(e => e.id)) : null;
  const rows = [...wait, ...res].filter(e => qFOk(e, fset) && (!fz || e.zone === 'any' || e.zone === fz) && (!f || (f === 'wait' ? !e.assign : f === 'res' ? !!e.assign : e.level === 'exec')) && (!q || [e.name, e.empId, e.plate, e.dept, e.division, e.note].join(' ').toLowerCase().includes(q)));
  $('dCount').innerHTML = `${rows.length} รายการ` + (S.qF ? ` · กรอง: <b>${esc(qFTitle())}</b> <button class="link" type="button" data-act="q-f-x">ล้างตัวกรอง</button>` : '');
  $('dTable').innerHTML = `<thead><tr><th>อันดับ</th><th>ชื่อ-นามสกุล</th><th>รหัส</th><th>ทะเบียน</th><th>ฝ่าย / แผนก</th><th>ต้องการ</th><th>สถานะ</th><th></th></tr></thead><tbody>` +
    (rows.map(e => { const r = qRank(e);
      const rk = e.assign ? '<span class="muted">—</span>' : `<span class="q-rank"><select data-qrank="${esc(e.id)}" aria-label="เลือกอันดับ">${wait.map((_, i) => `<option value="${i + 1}"${i + 1 === r ? ' selected' : ''}>${i + 1}</option>`).join('')}</select><button class="btn icon sm" type="button" data-act="q-up" data-id="${esc(e.id)}" aria-label="เลื่อนขึ้น">↑</button><button class="btn icon sm" type="button" data-act="q-down" data-id="${esc(e.id)}" aria-label="เลื่อนลง">↓</button></span>`;
      return `<tr><td class="nw">${rk}</td><td><b>${esc(e.name)}</b>${e.level === 'exec' ? ' <span class="status st-vip">ผู้บริหาร</span>' : ''}<div class="sub">${Q_KIND[e.kind]}${e.note ? ' · ' + esc(e.note) : ''}</div></td><td class="nw">${e.empId ? esc(e.empId) : qWaitTag}</td><td class="nw">${e.plate ? '<span class="plate-pill">' + esc(e.plate) + '</span>' : qWaitTag}</td><td>${esc(e.division)}<div class="sub">${esc(e.dept)}</div></td>
      <td>${esc(qWant(e))}${e.kind !== 'new' ? `<div class="sub">ปัจจุบัน ${esc(zoneName(e.curZone))} ช่อง ${esc(e.curSlot)}</div>` : ''}</td>
      <td class="keep nw">${e.assign ? `<span class="status st-upcoming">จองช่องแล้ว</span><div class="sub">${esc(zoneName(e.assign.zone))} ช่อง ${esc(e.assign.slot)}<br>ตั้งแต่ ${fmtDate(e.assign.date)}${qMiss(e).length ? '<br><b style="color:#B4471A">ยังขาด' + qMiss(e).join('/') + '</b>' : ''}</div>` : `<span class="status st-today">รอคิว</span><div class="sub">เข้าคิว ${fmtTs(e.createdAt)}</div>`}</td>
      <td class="keep nw"><button class="link" type="button" data-act="q-edit" data-id="${esc(e.id)}">แก้ไข</button>${e.assign ? `<button class="link" type="button" data-act="notice" data-kind="queue" data-id="${esc(e.id)}">แจ้งช่อง</button><button class="link danger" type="button" data-act="q-unreserve" data-id="${esc(e.id)}">ยกเลิกการจอง</button>` : ''}</td></tr>`; }).join('')
      || '<tr><td colspan="8" class="muted" style="text-align:center;padding:28px">ยังไม่มีคนรอคิว กด "+ เพิ่มเข้าคิว"</td></tr>') + '</tbody>';
}
const qToggle = v => `<div class="per-th" style="margin-bottom:10px"><div class="seg" role="tablist">${[['list', 'รายการและช่องว่าง'], ['dash', 'Dashboard']].map(([k, t]) => `<button type="button" role="tab" data-act="q-view" data-id="${k}" aria-selected="${v === k}">${t}</button>`).join('')}</div></div>`;
const Q_AGE = [[0, 6, 'ไม่ถึง 7 วัน'], [7, 29, '7–29 วัน'], [30, 89, '30–89 วัน'], [90, 1e9, '90 วันขึ้นไป']];
const Q_VAC = [[0, 0, 'ว่างแล้ว'], [1, 7, 'ใน 7 วัน'], [8, 14, '8–14 วัน'], [15, 30, '15–30 วัน'], [31, 60, '31–60 วัน'], [61, 180, '61–180 วัน']];
const qAge = e => Math.max(0, Math.floor((Date.now() - (e.createdAt || Date.now())) / 864e5));
/* รายการที่ตรงกับแท่งที่กด: คืน {title, people} หรือ {title, slots} */
function qDrillData(d, wait, vac) {
  const k = d.t, v = d.v;
  if (k === 'zone') return { title: v === 'any' ? 'รอคิว: ได้ทั้งสองสถานที่' : `รอคิว: ${zoneName(v)}`, people: wait.filter(e => e.zone === v) };
  if (k === 'kind') return { title: `ประเภทคำขอ: ${Q_KIND[v]}`, people: wait.filter(e => e.kind === v) };
  if (k === 'age') { const r = Q_AGE[+v]; return { title: `รอมาแล้ว ${r[2]}`, people: wait.filter(e => qAge(e) >= r[0] && qAge(e) <= r[1]) }; }
  if (k === 'div') return { title: `ฝ่าย: ${v}`, people: wait.filter(e => (e.division || '—') === v) };
  if (k === 'miss') return { title: v === 'ok' ? 'ข้อมูลครบ' : v === 'plate' ? 'ขาดทะเบียนรถ' : 'ขาดรหัสพนักงาน', people: wait.filter(e => v === 'ok' ? !qMiss(e).length : v === 'plate' ? !String(e.plate || '').trim() : !String(e.empId || '').trim()) };
  if (k === 'vac') { const r = Q_VAC[+v]; return { title: `ช่องว่าง: ${r[2]}`, slots: vac.filter(x => x.days >= r[0] && x.days <= r[1]) }; }
  if (k === 'zneed') return { title: `คนรอ ${zoneName(v)} (รวมที่ได้ทั้งสองที่)`, people: wait.filter(e => e.zone === v || e.zone === 'any') };
  if (k === 'zvac') return { title: `ช่องว่างภายใน 30 วัน: ${zoneName(v)}`, slots: vac.filter(x => x.zone === v && x.days <= 30) };
  return null;
}
function qDrillHtml(d, wait, vac) {
  const r = qDrillData(d, wait, vac); if (!r) return '';
  const body = r.slots ? `<thead><tr><th>ช่อง</th><th>ว่างเมื่อ</th><th>สาเหตุ</th><th>คิวที่แนะนำ</th><th></th></tr></thead><tbody>${r.slots.map(v => { const c0 = qCands(v)[0]; return `<tr><td class="nw"><b>${esc(zoneName(v.zone))}</b> ช่อง <b>${esc(v.slot)}</b></td><td class="nw">${v.days ? `อีก ${v.days} วัน <span class="sub">${fmtDate(v.date)}</span>` : '<span class="status st-free">ว่างแล้ว</span>'}</td><td class="sub">${esc(v.why)}</td><td>${c0 ? `คิวที่ ${qRank(c0)} <b>${esc(c0.name)}</b>` : '<span class="muted">—</span>'}</td><td class="keep nw">${c0 ? `<button class="btn pri sm" type="button" data-act="q-confirm" data-id="${esc(v.zone)}|${esc(v.slot)}">ยืนยันให้จอด</button>` : ''}</td></tr>`; }).join('') || '<tr><td colspan="5" class="muted">ไม่มีรายการ</td></tr>'}</tbody>`
    : `<thead><tr><th>อันดับ</th><th>ชื่อ-นามสกุล</th><th>รหัส</th><th>ทะเบียน</th><th>ฝ่าย / แผนก</th><th>ต้องการ</th><th>รอมาแล้ว</th><th></th></tr></thead><tbody>${r.people.map(e => `<tr><td>${qRank(e)}</td><td><b>${esc(e.name)}</b>${e.level === 'exec' ? ' <span class="status st-vip">ผู้บริหาร</span>' : ''}<div class="sub">${Q_KIND[e.kind]}</div></td><td class="nw">${e.empId ? esc(e.empId) : '<span class="status st-soon">รอข้อมูล</span>'}</td><td class="nw">${e.plate ? esc(e.plate) : '<span class="status st-soon">รอข้อมูล</span>'}</td><td>${esc(e.division || '')}<div class="sub">${esc(e.dept || '')}</div></td><td>${esc(qWant(e))}</td><td class="nw">${qAge(e)} วัน</td><td class="keep nw"><button class="link" type="button" data-act="q-edit" data-id="${esc(e.id)}">แก้ไข</button></td></tr>`).join('') || '<tr><td colspan="8" class="muted">ไม่มีรายการ</td></tr>'}</tbody>`;
  return `<div class="card" id="qDrill" style="margin-top:14px"><div class="per-th"><h3>${esc(r.title)} <small class="muted" style="font-weight:500">${(r.slots || r.people).length} รายการ</small></h3><button class="btn ghost sm" type="button" data-act="q-drill-x">ปิดรายการ</button></div><div class="table-wrap q-scroll"><table class="tbl">${body}</table></div></div>`;
}
function qBars(title, items, note, key) {
  const mx = Math.max(1, ...items.map(i => i.n));
  return `<div class="card"><h3>${title}</h3>${items.some(i => i.n) ? items.map(i => { const cur = S.qDrill || S.qF, on = !!cur && cur.t === key && String(cur.v) === String(i.v); return `<button type="button" class="qbar qbar-b${on ? ' on' : ''}" data-act="q-drill" data-t="${key}" data-v="${esc(i.v)}" aria-pressed="${on}" ${i.n ? '' : 'disabled'}><span class="qb-l">${esc(i.l)}</span><span class="qb-t"><i style="width:${Math.round(i.n / mx * 100)}%${i.c ? ';background:' + i.c : ''}"></i></span><b>${i.n}</b></button>`; }).join('') : '<p class="muted">ยังไม่มีข้อมูล</p>'}${note ? `<p class="muted" style="font-size:.85rem;margin-top:8px">${note}</p>` : ''}</div>`;
}
function qDashHtml(vac) {
  const wait = qWait(), res = db.queue.filter(e => e.assign && !qDone(e)), now = Date.now(), perm = permZones(), nd = qNotify();
  const age = qAge, cnt = (l, f) => { const m = new Map(); l.forEach(e => { const k = f(e); m.set(k, (m.get(k) || 0) + 1); }); return m; };
  const avg = wait.length ? Math.round(wait.reduce((a, e) => a + age(e), 0) / wait.length) : 0, oldest = wait.slice().sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0)).slice(0, 5);
  const bucket = (days, ranges) => ranges.map(([a, b, l], i) => ({ l, v: i, n: days.filter(d => d >= a && d <= b).length }));
  const ageB = bucket(wait.map(age), Q_AGE), vacB = bucket(vac.map(v => v.days), Q_VAC);
  const zN = [{ l: 'ได้ทั้งสองสถานที่', v: 'any', n: wait.filter(e => e.zone === 'any').length, c: '#8A94A0' }, ...perm.map(z => ({ l: z.name, v: z.id, n: wait.filter(e => e.zone === z.id).length }))];
  const kN = Object.entries(Q_KIND).map(([k, l]) => ({ l, v: k, n: wait.filter(e => e.kind === k).length }));
  const dv = [...cnt(wait, e => e.division || '—').entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([l, n]) => ({ l, v: l, n }));
  const miss = [{ l: 'ข้อมูลครบ', v: 'ok', n: wait.filter(e => !qMiss(e).length).length, c: 'var(--go)' }, { l: 'ขาดทะเบียนรถ', v: 'plate', n: wait.filter(e => !String(e.plate || '').trim()).length, c: 'var(--mark)' }, { l: 'ขาดรหัสพนักงาน', v: 'emp', n: wait.filter(e => !String(e.empId || '').trim()).length, c: 'var(--mark)' }];
  const bal = perm.map(z => { const w = wait.filter(e => e.zone === z.id || e.zone === 'any').length, f = vac.filter(v => v.zone === z.id && v.days <= 30).length; return `<tr><td><b>${esc(z.name)}</b></td><td><button class="link" type="button" data-act="q-drill" data-t="zneed" data-v="${esc(z.id)}">${w} คน</button></td><td><button class="link" type="button" data-act="q-drill" data-t="zvac" data-v="${esc(z.id)}">${f} ช่อง</button></td><td>${f >= w ? '<span class="status st-free">เพียงพอ</span>' : `<span class="status st-soon">ขาดอีก ${w - f}</span>`}</td></tr>`; }).join('');
  return `<div class="qgrid">${qBars('รอคิวตามสถานที่ที่ต้องการ', zN, '', 'zone')}${qBars('ประเภทคำขอ', kN, '', 'kind')}${qBars('ระยะเวลาที่รอคิวมาแล้ว', ageB, `เฉลี่ย ${avg} วัน`, 'age')}${qBars('ช่องว่างที่คาดการณ์ (จำนวนช่อง)', vacB, '', 'vac')}${qBars('รอคิวตามฝ่าย', dv, '', 'div')}${qBars('ความครบถ้วนของข้อมูล', miss, 'รอข้อมูลก่อนจะยืนยันให้จอดวันนี้ไม่ได้', 'miss')}</div>
    ${S.qDrill ? qDrillHtml(S.qDrill, wait, vac) : '<p class="muted" style="margin:10px 2px 0;font-size:.88rem">กดการ์ดหรือแท่งกราฟเพื่อกรองรายชื่อในตารางด้านล่าง</p>'}
    <div class="qgrid" style="margin-top:14px"><div class="card"><h3>ความต้องการเทียบช่องว่าง (30 วัน)</h3><div class="table-wrap"><table class="tbl"><thead><tr><th>สถานที่</th><th>คนรอ (รวมที่ได้ทั้งสองที่)</th><th>ช่องว่างภายใน 30 วัน</th><th></th></tr></thead><tbody>${bal || '<tr><td colspan="4" class="muted">ไม่มีสถานที่ช่องประจำ</td></tr>'}</tbody></table></div></div>
    <div class="card"><h3>รอนานที่สุด 5 อันดับ</h3><div class="table-wrap"><table class="tbl"><thead><tr><th>อันดับ</th><th>ชื่อ-นามสกุล</th><th>รอมาแล้ว</th><th>ต้องการ</th></tr></thead><tbody>${oldest.map(e => `<tr><td>${qRank(e)}</td><td><b>${esc(e.name)}</b>${e.level === 'exec' ? ' <span class="status st-vip">ผู้บริหาร</span>' : ''}</td><td class="nw">${age(e)} วัน</td><td>${esc(qWant(e))}</td></tr>`).join('') || '<tr><td colspan="4" class="muted">ไม่มีคนรอคิว</td></tr>'}</tbody></table></div><p class="muted" style="margin-top:8px;font-size:.85rem">จองช่องแล้ว ${res.length} คน · ช่องจะว่างภายใน ${nd} วัน ${vac.filter(v => v.days <= nd).length} ช่อง</p></div></div>`;
}
async function qSaveOrder(order, force) {   // order = รายชื่อที่รอคิวตามลำดับใหม่ เขียนเฉพาะรายการที่ลำดับเปลี่ยน
  const ops = []; order.forEach((x, i) => { if (x.ord !== i + 1 || (force && force.id === x.id)) ops.push({ kind: 'queue', rec: { ...x, ord: i + 1 } }); });
  if (ops.length) await writeOps(ops).catch(() => {});
}
async function qMoveTo(id, idx) {
  const w = qWait(), i = w.findIndex(x => x.id === id); if (i < 0) return;
  const [it] = w.splice(i, 1); w.splice(Math.max(0, Math.min(w.length, idx)), 0, it); await qSaveOrder(w);
}
async function editQueue(id) {
  const e = id ? db.queue.find(x => x.id === id) : null; if (id && !e) return;
  const holders = db.permanent.filter(p => p.active && isPermZone(getZone(p.zone))).sort((a, b) => String(a.name).localeCompare(String(b.name), 'th'));
  let cur = e ? { ...e } : { name: '', empId: '', dept: '', division: '', plate: '', zone: 'any', level: 'normal', permId: '', note: '', pos: '' };
  const mk = c => `<div class="grid2">
    <label class="f span2"><span>ผู้ขอมีช่องประจำอยู่แล้ว (ขอย้าย) <small class="muted">เลือกถ้าเป็นรายเดิม ไม่เลือก = รายใหม่</small></span><select id="qHolder"><option value="">— รายใหม่ ยังไม่มีช่อง —</option>${holders.map(p => `<option value="${esc(p.id)}"${c.permId === p.id ? ' selected' : ''}>${esc(p.name)} · ${esc(zoneName(p.zone))} ช่อง ${esc(p.slot)}</option>`).join('')}</select></label>
    <label class="f span2"><span>ชื่อ-นามสกุล</span><input id="qName" maxlength="80" value="${esc(c.name || '')}"></label>
    <label class="f"><span>รหัสพนักงาน</span><input id="qEmp" maxlength="30" value="${esc(c.empId || '')}"><span class="chkline"><input type="checkbox" id="qEmpW"${!c.empId && c._chk !== false && (e || c._chk) ? ' checked' : ''}> รอข้อมูลก่อน (ยังไม่มีรหัส)</span></label>
    <label class="f"><span>ทะเบียนรถ</span><input id="qPlate" maxlength="40" value="${esc(c.plate || '')}" placeholder="เช่น 3กญ3532"><span class="chkline"><input type="checkbox" id="qPlateW"${!c.plate && (e || c._chk) ? ' checked' : ''}> รอข้อมูลก่อน (ยังไม่แจ้งทะเบียน)</span></label>
    <label class="f"><span>ฝ่าย</span><input id="qDiv" maxlength="60" value="${esc(c.division || '')}"></label>
    <label class="f"><span>แผนก</span><input id="qDept" maxlength="60" value="${esc(c.dept || '')}"></label>
    <label class="f"><span>สถานที่ที่ต้องการ</span><select id="qZone"><option value="any"${c.zone === 'any' ? ' selected' : ''}>ได้ทั้งสองสถานที่ (รายใหม่)</option>${permZones().map(z => `<option value="${esc(z.id)}"${c.zone === z.id ? ' selected' : ''}>${esc(z.name)}</option>`).join('')}</select></label>
    <label class="f"><span>ระดับ</span><select id="qLevel"><option value="normal"${c.level !== 'exec' ? ' selected' : ''}>ปกติ</option><option value="exec"${c.level === 'exec' ? ' selected' : ''}>ผู้บริหาร</option></select></label>
    ${e ? '' : `<label class="f"><span>อันดับในคิว <small class="muted">(ว่าง = ท้ายคิว)</small></span><input id="qPos" inputmode="numeric" maxlength="3" value="${esc(c.pos || '')}" placeholder="เช่น 1"></label>`}
    <label class="f ${e ? 'span2' : ''}"><span>หมายเหตุ <small class="muted">(ไม่ใส่ก็ได้)</small></span><input id="qNote" maxlength="120" value="${esc(c.note || '')}"></label>
    ${e && e.assign ? `<div class="span2" style="border-top:1px solid var(--line);padding-top:8px"><b>ช่องที่จองไว้</b> <span class="muted">แก้เลขช่อง สถานที่ หรือวันเริ่มใช้ได้ที่นี่</span></div>
    <label class="f"><span>สถานที่ที่จอง</span><select id="qAZone">${permZones().map(z => `<option value="${esc(z.id)}"${e.assign.zone === z.id ? ' selected' : ''}>${esc(z.name)}</option>`).join('')}</select></label>
    <label class="f"><span>เลขช่อง</span><input id="qASlot" maxlength="10" value="${esc(c.aSlot ?? e.assign.slot)}"></label>
    <label class="f span2"><span>วันเริ่มใช้ช่อง</span><input id="qADate" type="date" value="${esc(c.aDate || e.assign.date)}"></label>` : ''}
    <p class="muted span2" style="margin:0;font-size:.85rem">รายใหม่เลือก "ได้ทั้งสองสถานที่" หรือระบุที่เดียวก็ได้ ส่วนผู้ที่ขอย้ายต้องระบุสถานที่ปลายทาง (สถานที่เดิม = ย้ายช่องในที่เดิม)</p></div>`;
  for (;;) {
    const btns = [{ label: 'ยกเลิก', value: false }, { label: 'บันทึก', value: true, cls: 'pri' }]; if (e) btns.unshift({ label: 'นำออกจากคิว', value: 'del', cls: 'warn' });
    const r = await openDialog({ title: e ? 'แก้ไขข้อมูลคิว' : 'เพิ่มเข้าคิว', body: mk(cur), buttons: btns });
    if (!r) return;
    if (r === 'del') { if (!await askConfirm(`นำ <b>${esc(e.name)}</b> ออกจากคิว?`, 'นำออก', true)) { continue; } await writeOps([{ del: e.id }]).catch(() => {}); return toast('นำออกจากคิวแล้ว'); }
    const v = { permId: $('qHolder').value, name: $('qName').value.trim(), empId: $('qEmp').value.trim(), plate: fmtPlates($('qPlate').value), dept: $('qDept').value.trim(), division: $('qDiv').value.trim(), zone: $('qZone').value, level: $('qLevel').value, note: $('qNote').value.trim(), pos: $('qPos') ? $('qPos').value.trim() : '', _chk: true, _ew: $('qEmpW').checked, _pw: $('qPlateW').checked };
    if (v._ew) v.empId = ''; if (v._pw) v.plate = '';
    if ($('qASlot')) { v.aZone = $('qAZone').value; v.aSlot = $('qASlot').value.trim(); v.aDate = $('qADate').value; }
    const h = v.permId ? db.permanent.find(p => p.id === v.permId) : null;
    const err = !v.name ? 'ใส่ชื่อ-นามสกุล' : !v.empId && !v._ew ? 'ใส่รหัสพนักงาน หรือติ๊ก "รอข้อมูลก่อน"' : !v.plate && !v._pw ? 'ใส่ทะเบียนรถ หรือติ๊ก "รอข้อมูลก่อน"' : (h && v.zone === 'any') ? 'ผู้ที่มีช่องอยู่แล้วต้องเลือกสถานที่ปลายทาง'
      : db.queue.some(x => x.id !== (e && e.id) && ((v.permId && x.permId === v.permId) || (v.plate && normPlate(x.plate) === normPlate(v.plate)) || (v.empId && String(x.empId).toLowerCase() === v.empId.toLowerCase()))) ? 'คนนี้อยู่ในคิวแล้ว (รหัสหรือทะเบียนซ้ำ)'
      : (!h && v.empId && db.permanent.some(p => p.active && String(p.empId).toLowerCase() === v.empId.toLowerCase())) ? 'คนนี้มีช่องประจำอยู่แล้ว ให้เลือกจากรายการ "ผู้ขอมีช่องประจำอยู่แล้ว"' : '';
    let aErr = '';
    if (!err && e && e.assign && v.aSlot !== undefined) {
      const az = getZone(v.aZone), same = v.aZone === e.assign.zone && normSlot(v.aSlot) === normSlot(e.assign.slot);
      aErr = !v.aSlot || !v.aDate ? 'ใส่เลขช่องและวันเริ่มใช้ช่อง' : !az || !hasSlot(az, v.aSlot) ? `ไม่มีช่อง ${v.aSlot} ใน ${az ? az.name : 'สถานที่นี้'}` : !same && !vacancies().some(x => x.zone === v.aZone && normSlot(x.slot) === normSlot(v.aSlot) && x.date <= v.aDate) ? `ช่อง ${v.aSlot} ยังไม่ว่างในวันที่เลือก หรือถูกจองไปแล้ว` : v.aDate < today() ? 'วันเริ่มใช้ต้องไม่เป็นวันที่ผ่านมาแล้ว' : '';
      if (!aErr) v.aSlot = same ? e.assign.slot : (az.slots.find(x => normSlot(x) === normSlot(v.aSlot)) || v.aSlot);
    }
    if (err || aErr) { cur = v; await info('บันทึกไม่ได้', err || aErr); continue; }
    const rec = { ...(e || { id: uid() }), name: v.name, empId: v.empId, plate: v.plate, dept: v.dept, division: v.division, zone: h ? v.zone : v.zone, level: v.level, note: v.note, kind: h ? (v.zone === h.zone ? 'slot' : 'move') : 'new' };
    if (!v.note) delete rec.note;
    if (h) { rec.permId = h.id; rec.curZone = h.zone; rec.curSlot = h.slot; } else { delete rec.permId; delete rec.curZone; delete rec.curSlot; }
    if (e && e.assign && v.aSlot !== undefined) { const na = { zone: v.aZone, slot: v.aSlot, date: v.aDate }; if (na.zone !== e.assign.zone || na.slot !== e.assign.slot || na.date !== e.assign.date) { rec.assign = na; touch(rec, `แก้ช่องที่จอง ${zoneName(e.assign.zone)} ${e.assign.slot} → ${zoneName(na.zone)} ${na.slot} (เริ่ม ${fmtDate(na.date)})`); } else touch(rec, 'แก้ไขข้อมูลคิว'); await put('queue', rec).catch(() => {}); return toast('บันทึกแล้ว'); }
    if (e) { touch(rec, 'แก้ไขข้อมูลคิว'); await put('queue', rec).catch(() => {}); return toast('บันทึกแล้ว'); }
    stamp(rec, 'เข้าคิวรอที่จอดระยะยาว');
    const w = qWait(), p = parseInt(v.pos, 10); if (!p || p > w.length) w.push(rec); else w.splice(Math.max(0, p - 1), 0, rec);
    await qSaveOrder(w, rec); return toast('เพิ่มเข้าคิวแล้ว');
  }
}
async function confirmQueue(key) {
  const [zid, ...rest] = String(key).split('|'), slot = rest.join('|'), v = vacancies().find(x => x.zone === zid && normSlot(x.slot) === normSlot(slot));
  if (!v) return toast('ช่องนี้ไม่อยู่ในรายการช่องว่างแล้ว');
  const c = qCands(v); if (!c.length) return toast('ไม่มีคนรอคิวที่ตรงกับสถานที่นี้');
  let when = v.date;
  for (;;) {
    const r = await openDialog({ title: 'ยืนยันให้จอด', body: `<div class="grid2"><p class="span2" style="margin:0"><b>${esc(zoneName(v.zone))} ช่อง ${esc(v.slot)}</b><br><span class="muted">${v.days === 0 ? 'ว่างแล้วตอนนี้' : 'ว่างตั้งแต่ ' + fmtDate(v.date)} · ${esc(v.why)}</span></p>
      <label class="f span2"><span>ผู้ที่จะได้ช่อง</span><select id="qPick">${c.map(e => `<option value="${esc(e.id)}">คิวที่ ${qRank(e)} · ${esc(e.name)}${e.level === 'exec' ? ' (ผู้บริหาร)' : ''} · ${Q_KIND[e.kind]}</option>`).join('')}</select></label>
      <label class="f span2"><span>วันที่เริ่มใช้ช่องนี้</span><input id="qWhen" type="date" min="${esc(v.date)}" value="${esc(when)}"></label>
      <p class="muted span2" style="margin:0;font-size:.88rem">ระบบจะตั้งเป็นการย้ายตามกำหนดวันที่เลือก ถ้าเป็นผู้ที่มีช่องอยู่แล้ว ช่องเดิมจะว่างต่อและเข้ารายการช่องว่างที่คาดการณ์ รายใหม่จะถูกจองช่องไว้ แล้วลงทะเบียนช่องประจำให้อัตโนมัติเมื่อถึงวัน</p></div>`,
      buttons: [{ label: 'ยกเลิก', value: false }, { label: 'ยืนยัน', value: true, cls: 'pri' }] });
    if (!r) return;
    when = $('qWhen').value || v.date; const e = db.queue.find(x => x.id === $('qPick').value);
    try {
      if (!e) throw new UserErr('ไม่พบรายการคิวนี้แล้ว');
      if (when < v.date) throw new UserErr('วันเริ่มใช้ต้องไม่ก่อนวันที่ช่องว่าง');
      if (e.kind === 'new' && when <= today() && qMiss(e).length) throw new UserErr(`ยังไม่มี${qMiss(e).join(' และ ')} ของ ${e.name} กรอกข้อมูลก่อน (แก้ไขรายการคิว) หรือเลือกวันเริ่มใช้ล่วงหน้าเพื่อจองช่องไว้ก่อน`);
      await qAssign(e, v.zone, v.slot, when);
      return toast(`${e.name} → ${zoneName(v.zone)} ช่อง ${v.slot} ${when <= today() ? 'ย้ายแล้ว' : 'ตั้งกำหนดย้ายวันที่ ' + fmtDate(when)}`);
    } catch (x) { await info('ทำรายการไม่ได้', x instanceof UserErr ? x.message : 'บันทึกไม่สำเร็จ ลองอีกครั้ง'); }
  }
}
async function qAssign(e, zid, slot, date) {
  const td = today(), where = `${zoneName(zid)} ช่อง ${slot}`;
  if (e.kind !== 'new') {
    const old = db.permanent.find(p => p.id === e.permId && p.active);
    if (!old) throw new UserErr('ไม่พบช่องประจำเดิมของคนนี้ (อาจคืนช่องไปแล้ว) แก้ไขรายการหรือนำออกจากคิว');
    const rec = { ...old };
    if (date <= td) { rec.zone = zid; rec.slot = slot; delete rec.move; touch(rec, `ย้ายช่องจากคิวรอ ${zoneName(old.zone)} ${old.slot} → ${where}`, { mv: { fz: zoneName(old.zone), fs: old.slot, tz: zoneName(zid), ts: slot } }); }
    else { rec.move = { ...(zid !== rec.zone ? { zone: zid } : {}), slot, date }; touch(rec, `กำหนดย้ายช่องจากคิวรอ → ${where} ตั้งแต่ ${fmtDate(date)}`); }
    await savePerm(rec, old); await writeOps([{ del: e.id }]); return;
  }
  if (date <= td) { const rec = { id: 'pq' + e.id, name: e.name, empId: e.empId, plate: e.plate, dept: e.dept, division: e.division, zone: zid, slot, active: true }; stamp(rec, `ลงทะเบียนช่องประจำจากคิวรอ (${where})`); await savePerm(rec); await writeOps([{ del: e.id }]); return; }
  const rec = { ...e, assign: { zone: zid, slot, date } }; touch(rec, `จองช่อง ${where} ตั้งแต่ ${fmtDate(date)}`); await put('queue', rec);
}
function queuePlan() {   // ถึงวันที่จองไว้: ลงทะเบียนช่องประจำให้ผู้ที่รอคิว (รายใหม่) เอง
  if (!isAdmin || !user) return;
  const td = today();
  db.queue.filter(e => e.assign && e.assign.date <= td && !planned.has('q' + e.id + td)).forEach(e => {
    planned.add('q' + e.id + td);
    setTimeout(async () => {
      try {
        if (qMiss(e).length) { toast(`ถึงวันเริ่มใช้ช่องของ ${e.name} แล้ว แต่ยังไม่มี${qMiss(e).join(' และ ')} กรอกข้อมูลในรอคิวที่จอด`); return; }
        const rec = { id: 'pq' + e.id, name: e.name, empId: e.empId, plate: e.plate, dept: e.dept, division: e.division, zone: e.assign.zone, slot: e.assign.slot, active: true };
        stamp(rec, `ลงทะเบียนช่องประจำจากคิวรอ (ถึงวันที่ ${fmtDate(e.assign.date)})`);
        await savePerm(rec); await writeOps([{ del: e.id }]); toast(`ลงทะเบียนช่อง ${rec.slot} ให้ ${e.name} แล้ว (จากคิวรอ)`);
      } catch (x) { toast(`จัดช่องให้ ${e.name} ตามกำหนดไม่สำเร็จ: ${x && x.message ? x.message : 'ลองใหม่'}`); }
    }, 0);
  });
}
/* ================= นับรถลาน Loft (เช้า / บ่าย จันทร์–เสาร์) =================
   ตัวเลขคือ "จำนวนรถที่จอดอยู่ ณ เวลานั้น" (ไม่ใช่รถเข้าใหม่) จึงไม่รวมเช้า+บ่าย — สรุปเป็นค่าเฉลี่ยและส่วนต่างของแต่ละช่วงแทน
   เก็บเป็นเอกสาร docKind 'count' (id = ct_<ลาน>_<วัน>_<ช่วง>) ฟิลด์ n = จำนวนคัน, lost = บัตรสูญหาย (ใบ) ใส่ซ้ำช่วงเดิมจะเป็นการแก้ไขค่าเดิม
   ลานจอดมี 98 คัน ทุกคันต้องแลกบัตร จึงติดตามบัตรสูญหายด้วย */
const LOFT_CAP = 98;
const CT_SH = { am: 'เช้า', pm: 'บ่าย' };
const LOFT_OPT = '__loft';
const loftZone = () => db.zones.find(z => /loft/i.test(String(z.name))) || { id: 'loft', name: 'Loft' };   // ไม่พบสถานที่ชื่อ Loft ก็ยังบันทึกได้ (ใช้รหัส loft)
const isSun = d => dow(d) === 0;
const DOW_TH = ['อา.', 'จ.', 'อ.', 'พ.', 'พฤ.', 'ศ.', 'ส.'];
const noYear = s => String(s).replace(/ \d{4}$/, '');
const f1 = v => v == null || v === '' ? '—' : (Math.round(v * 10) / 10).toString();
const wkStart = d => addDays(d, -((dow(d) + 6) % 7));
const ctMap = (zid, from, to) => { const m = new Map(); db.counts.filter(c => (!zid || c.zone === zid) && (!from || c.date >= from) && (!to || c.date <= to)).forEach(c => { if (!m.has(c.date)) m.set(c.date, {}); m.get(c.date)[c.shift] = c; }); return m; };
function ctRows(R) {   // รายวัน จันทร์–เสาร์ ย้อนหลัง R วัน
  const z = loftZone(), td = today(), from = addDays(td, 1 - R), m = ctMap(z.id, from, td), rows = [];
  for (let d = from; d <= td; d = addDays(d, 1)) {
    if (isSun(d)) continue;
    const r = m.get(d) || {}, am = r.am ? +r.am.n : null, pm = r.pm ? +r.pm.n : null, has = !!(r.am || r.pm);
    rows.push({ d, am, pm, diff: am != null && pm != null ? pm - am : null, lost: has ? (r.am ? +r.am.lost || 0 : 0) + (r.pm ? +r.pm.lost || 0 : 0) : null, has, rec: r, by: [r.am, r.pm].filter(Boolean).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)).map(x => x.updatedBy || x.createdBy || '')[0] || '' });
  }
  return rows;
}
const avgOf = a => { const v = a.filter(x => x != null); return v.length ? v.reduce((s, x) => s + x, 0) / v.length : null; };
function ctGroup(rows, g) {   // g: day | week | month — เช้า/บ่ายเป็นค่าเฉลี่ย, บัตรสูญหายเป็นผลรวม
  if (g === 'day') return rows.filter(r => r.has || r.d <= today()).map(r => ({ key: r.d, label: `${DOW_TH[dow(r.d)]} ${fmtDate(r.d)}`, short: r.d.slice(8, 10) + '/' + r.d.slice(5, 7), am: r.am, pm: r.pm, diff: r.diff, lost: r.lost, days: r.has ? 1 : 0, by: r.by, d: r.d }));
  const m = new Map();
  rows.forEach(r => { const k = g === 'week' ? wkStart(r.d) : r.d.slice(0, 7); if (!m.has(k)) m.set(k, []); m.get(k).push(r); });
  return [...m.entries()].map(([k, l]) => {
    const am = avgOf(l.map(r => r.am)), pm = avgOf(l.map(r => r.pm)), hasL = l.some(r => r.has);
    const label = g === 'week' ? `${noYear(fmtDate(k))} – ${fmtDate(addDays(k, 5))}` : fmtDate(k + '-01').replace(/^\d+ /, ''), short = g === 'week' ? k.slice(8, 10) + '/' + k.slice(5, 7) : label.split(' ')[0];
    return { key: k, label: g === 'week' ? 'สัปดาห์ ' + label : label, short, am, pm, diff: am != null && pm != null ? pm - am : null, lost: hasL ? l.reduce((s, r) => s + (r.lost || 0), 0) : null, days: l.filter(r => r.has).length, by: '', d: k };
  });
}
function ctLine(pts) {   // แนวโน้มจำนวนรถที่จอดอยู่ เช้า / บ่าย (เส้นขาดเมื่อไม่มีข้อมูล)
  const W = 920, H = 260, L = 40, B = 34, T = 14, Rr = 12, n = Math.max(1, pts.length), vals = pts.flatMap(p => [p.am, p.pm]).filter(v => v != null), mx = Math.max(10, ...vals), top = Math.ceil(mx / 10) * 10, lo = vals.length ? Math.max(0, Math.floor((Math.min(...vals) - 5) / 10) * 10) : 0;
  const x = i => n === 1 ? (L + W - Rr) / 2 : L + (W - L - Rr) * i / (n - 1), y = v => H - B - (H - B - T) * (v - lo) / (top - lo), every = Math.ceil(n / 14);
  const grid = [0, .25, .5, .75, 1].map(f => { const v = Math.round(lo + (top - lo) * f), yy = y(v); return `<line x1="${L}" x2="${W - Rr}" y1="${yy}" y2="${yy}" style="stroke:var(--line)"/><text x="${L - 6}" y="${yy + 4}" text-anchor="end" font-size="11" style="fill:var(--muted)">${v}</text>`; }).join('');
  const path = (k, col) => { let d = '', open = false; pts.forEach((p, i) => { if (p[k] == null) { open = false; return; } d += `${open ? 'L' : 'M'}${x(i).toFixed(1)},${y(p[k]).toFixed(1)} `; open = true; }); return `<path d="${d}" fill="none" stroke-width="2.4" stroke-linejoin="round" stroke-linecap="round" style="stroke:${col}"/>`; };
  const dots = (k, col) => pts.map((p, i) => p[k] == null ? '' : `<circle cx="${x(i).toFixed(1)}" cy="${y(p[k]).toFixed(1)}" r="3.6" style="fill:${col};stroke:#fff;stroke-width:1.2"><title>${esc(p.label)} ${CT_SH[k]} ${f1(p[k])} คัน</title></circle>`).join('');
  const xl = pts.map((p, i) => i % every === 0 ? `<text x="${x(i).toFixed(1)}" y="${H - 12}" text-anchor="middle" font-size="10.5" style="fill:var(--muted)">${esc(p.short)}</text>` : '').join('');
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="แนวโน้มจำนวนรถที่จอดอยู่ในลาน Loft ช่วงเช้าและบ่าย" style="width:100%;height:auto;display:block">${grid}${path('am', 'var(--sign)')}${path('pm', 'var(--mark)')}${dots('am', 'var(--sign)')}${dots('pm', 'var(--mark)')}${xl}</svg>`;
}
function ctBars(pts, key, col, unit, aria) {   // แท่งเดี่ยว เช่น บัตรสูญหาย
  const W = 920, H = 200, L = 40, B = 30, T = 12, Rr = 8, n = Math.max(1, pts.length), mx = Math.max(4, ...pts.map(p => p[key] || 0)), top = Math.ceil(mx / 4) * 4, pw = (W - L - Rr) / n, bw = Math.max(4, Math.min(40, pw * .66)), y = v => H - B - (H - B - T) * v / top, every = Math.ceil(n / 14);
  const grid = [0, .5, 1].map(f => { const v = Math.round(top * f), yy = y(v); return `<line x1="${L}" x2="${W - Rr}" y1="${yy}" y2="${yy}" style="stroke:var(--line)"/><text x="${L - 6}" y="${yy + 4}" text-anchor="end" font-size="11" style="fill:var(--muted)">${v}</text>`; }).join('');
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${aria}" style="width:100%;height:auto;display:block">${grid}${pts.map((p, i) => { const v = p[key] || 0, x = L + pw * i + (pw - bw) / 2; return `<rect x="${x.toFixed(1)}" y="${y(v).toFixed(1)}" width="${bw.toFixed(1)}" height="${(H - B - y(v)).toFixed(1)}" rx="2" style="fill:${col}"><title>${esc(p.label)} ${v} ${unit}</title></rect>${i % every === 0 ? `<text x="${(x + bw / 2).toFixed(1)}" y="${H - 11}" text-anchor="middle" font-size="10.5" style="fill:var(--muted)">${esc(p.short)}</text>` : ''}`; }).join('')}</svg>`;
}
function ctSvgDow(rows) {   // ค่าเฉลี่ยตามวันในสัปดาห์ จ.–ส.
  const W = 460, H = 220, L = 34, B = 30, T = 12, avg = (d, k) => { const v = rows.filter(r => dow(r.d) === d && r[k] != null).map(r => r[k]); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : 0; };
  const data = [1, 2, 3, 4, 5, 6].map(d => ({ l: DOW_TH[d], am: avg(d, 'am'), pm: avg(d, 'pm') })), mx = Math.max(5, ...data.flatMap(x => [x.am, x.pm])), top = Math.ceil(mx / 5) * 5, pw = (W - L - 6) / 6, bw = Math.min(26, pw * .34), y = v => H - B - (H - B - T) * v / top;
  const grid = [0, .5, 1].map(f => { const v = Math.round(top * f), yy = y(v); return `<line x1="${L}" x2="${W - 6}" y1="${yy}" y2="${yy}" style="stroke:var(--line)"/><text x="${L - 6}" y="${yy + 4}" text-anchor="end" font-size="11" style="fill:var(--muted)">${v}</text>`; }).join('');
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="ค่าเฉลี่ยจำนวนรถที่จอดอยู่ตามวัน" style="width:100%;height:auto;display:block">${grid}${data.map((x, i) => { const cx = L + pw * i + pw / 2; return `<rect x="${(cx - bw - 1).toFixed(1)}" y="${y(x.am).toFixed(1)}" width="${bw.toFixed(1)}" height="${(H - B - y(x.am)).toFixed(1)}" style="fill:var(--sign)"><title>${x.l} เช้า เฉลี่ย ${x.am.toFixed(1)}</title></rect><rect x="${(cx + 1).toFixed(1)}" y="${y(x.pm).toFixed(1)}" width="${bw.toFixed(1)}" height="${(H - B - y(x.pm)).toFixed(1)}" style="fill:var(--mark)"><title>${x.l} บ่าย เฉลี่ย ${x.pm.toFixed(1)}</title></rect><text x="${cx.toFixed(1)}" y="${H - 12}" text-anchor="middle" font-size="12" style="fill:var(--ink)">${x.l}</text>`; }).join('')}</svg>`;
}
const ctLegend = extra => `<div class="ct-legend"><span><i style="background:var(--sign)"></i>เช้า</span><span><i style="background:var(--mark)"></i>บ่าย</span>${extra || ''}</div>`;
function renderLoft() {
  const box = $('loftBody'); if (!box || S.cZone !== LOFT_OPT) return;
  const ae = document.activeElement; if (ae && /^(INPUT|TEXTAREA)$/.test(ae.tagName) && ae.closest('#ctForm')) return;   // กำลังกรอกอยู่ ไม่รีเฟรชทับ
  const z = loftZone(), R = S.ctRange || 30, G = ['day', 'week', 'month'].includes(S.ctGroup) ? S.ctGroup : 'day', td = today(), rows = ctRows(R), grp = ctGroup(rows, G), canDo = can('count.do');
  const ds = S.ctDate && S.ctDate <= td && !isSun(S.ctDate) ? S.ctDate : (isSun(td) ? addDays(td, -1) : td), sh = S.ctShift || (nowHM() < '12:00' ? 'am' : 'pm');
  const cur = (ctMap(z.id, ds, ds).get(ds) || {})[sh];
  const aAm = avgOf(rows.map(r => r.am)), aPm = avgOf(rows.map(r => r.pm)), dAvg = aAm != null && aPm != null ? aPm - aAm : null, recd = rows.filter(r => r.has);
  let peak = null; rows.forEach(r => ['am', 'pm'].forEach(k => { if (r[k] != null && (!peak || r[k] > peak.n)) peak = { n: r[k], d: r.d, k }; }));
  const lostR = rows.reduce((s, r) => s + (r.lost || 0), 0), all = ctMap(z.id), allLost = db.counts.filter(c => !z.id || c.zone === z.id).reduce((s, c) => s + (+c.lost || 0), 0), ym = td.slice(0, 7), yy = td.slice(0, 4);
  const lostM = db.counts.filter(c => (!z.id || c.zone === z.id) && c.date.slice(0, 7) === ym).reduce((s, c) => s + (+c.lost || 0), 0), lostY = db.counts.filter(c => (!z.id || c.zone === z.id) && c.date.slice(0, 4) === yy).reduce((s, c) => s + (+c.lost || 0), 0);
  const card = (num, unit, title, sub, ico, cls) => `<div class="rcard ${cls}" style="cursor:default"><span class="rc-t">${title}</span><span class="rc-i">${ico}</span><b class="rc-n">${num}<small> ${unit}</small></b><span class="rc-s">${sub}</span></div>`;
  const myBy = (() => { try { return localStorage.getItem('ct_by') || ''; } catch (e) { return ''; } })();
  const minD = isGuard ? addDays(td, -2) : '';   // รปภ. ย้อนหลังได้ 2 วัน · แอดมิน/สมาชิกไม่จำกัด
  const pct = v => v == null ? '' : ` · ${Math.round(v / LOFT_CAP * 100)}% ของ ${LOFT_CAP} คัน`;
  const seg = (items, act, val) => `<div class="seg">${items.map(([v, t]) => `<button type="button" data-act="${act}" data-id="${v}" aria-selected="${v === val}">${t}</button>`).join('')}</div>`;
  const gName = { day: 'รายวัน', week: 'รายสัปดาห์', month: 'รายเดือน' }[G], dec = G !== 'day';
  const monthsAll = (() => { const l = ctGroup(ctRows(366), 'month').slice(-12), i = l.findIndex(m => m.days); return i < 0 ? [] : l.slice(i); })();
  box.innerHTML = `<div class="rcards">${card(f1(aAm), 'คัน', 'เฉลี่ยช่วงเช้า', `จอดอยู่ ณ ช่วงเช้า${pct(aAm)}`, '☀', 'c-soon')
      + card(f1(aPm), 'คัน', 'เฉลี่ยช่วงบ่าย', `จอดอยู่ ณ ช่วงบ่าย${pct(aPm)}`, '◐', 'c-ok')
      + card(dAvg == null ? '—' : (dAvg > 0 ? '+' : '') + f1(dAvg), 'คัน', 'ส่วนต่างบ่าย − เช้า', dAvg == null ? 'ยังไม่มีข้อมูลทั้งสองช่วง' : dAvg > 0 ? 'ช่วงบ่ายมีรถจอดมากกว่าเช้า' : dAvg < 0 ? 'ช่วงเช้ามีรถจอดมากกว่าบ่าย' : 'เท่ากัน', '⇅', 'c-all')
      + card(peak ? peak.n : '—', 'คัน', 'จอดมากที่สุด', peak ? `${fmtDate(peak.d)} ช่วง${CT_SH[peak.k]}` : 'ยังไม่มีข้อมูล', '▲', 'c-all')
      + card(lostR, 'ใบ', `บัตรสูญหาย ${R} วัน`, `เดือนนี้ ${lostM} · ปีนี้ ${lostY} · สะสม ${allLost}`, '🎫', lostR ? 'c-exp' : 'c-ok')}</div>
    ${canDo ? `<div class="card" id="ctForm" style="margin-bottom:14px"><h3>บันทึกการนับรถ ${esc(z.name)} <small class="muted" style="font-weight:500">(ที่จอด ${LOFT_CAP} คัน)</small></h3>
      <div class="grid2" style="grid-template-columns:repeat(auto-fit,minmax(170px,1fr))">
        <label class="f"><span>วันที่ <small class="muted">(จันทร์–เสาร์)</small></span><input id="ctDate" type="date"${minD ? ` min="${minD}"` : ''} max="${td}" value="${ds}"></label>
        <label class="f"><span>ช่วง</span><select id="ctShift"><option value="am"${sh === 'am' ? ' selected' : ''}>เช้า</option><option value="pm"${sh === 'pm' ? ' selected' : ''}>บ่าย</option></select></label>
        <label class="f"><span>รถที่จอดอยู่ ณ ตอนนี้ (คัน)</span><input id="ctN" type="number" inputmode="numeric" min="0" max="200" step="1" value="${cur ? esc(cur.n) : ''}" placeholder="เช่น 45"></label>
        <label class="f"><span>บัตรสูญหาย (ใบ)</span><input id="ctLost" type="number" inputmode="numeric" min="0" max="${LOFT_CAP}" step="1" value="${cur && +cur.lost ? esc(cur.lost) : ''}" placeholder="ไม่มี = เว้นว่าง"></label>
        ${isGuard ? `<label class="f"><span>ชื่อผู้บันทึก</span><input id="ctBy" maxlength="40" value="${esc(myBy)}" placeholder="ชื่อ-สกุล รปภ."></label>` : ''}
        <label class="f"><span>หมายเหตุ <small class="muted">(ไม่ใส่ก็ได้)</small></span><input id="ctNote" maxlength="100" value="${esc(cur && cur.note || '')}"></label>
      </div>
      <div class="row-gap" style="margin-top:12px"><button class="btn pri" type="button" data-act="ct-save">${cur ? 'บันทึกการแก้ไข' : 'บันทึก'}</button>${cur ? `<span class="muted">มีข้อมูลช่วงนี้อยู่แล้ว (${esc(cur.n)} คัน) การบันทึกจะแทนค่าเดิม</span>` : '<span class="muted">นับรถที่ยังจอดอยู่ ณ เวลานั้น · วันอาทิตย์ไม่นับ · ย้อนหลัง: รปภ. ไม่เกิน 2 วัน</span>'}</div></div>` : ''}
    <div class="card" style="margin-bottom:14px"><div class="per-th"><h3>แนวโน้มจำนวนรถที่จอดอยู่ <small class="muted" style="font-weight:500">${gName}${dec ? ' (ค่าเฉลี่ย)' : ''}</small></h3><div class="row-gap">${seg([['day', 'วัน'], ['week', 'สัปดาห์'], ['month', 'เดือน']], 'ct-group', G)}${seg([[14, '14 วัน'], [30, '30 วัน'], [90, '90 วัน'], [365, '1 ปี']], 'ct-range', R)}${can('data.export') ? '<button class="btn ghost sm" type="button" data-act="ct-csv">ส่งออก CSV</button><button class="btn ghost sm" type="button" data-act="ct-xlsx">ส่งออก Excel</button>' : ''}</div></div>
      ${ctLegend('<span class="muted">· ตัวเลขคือจำนวนรถที่จอดอยู่ ณ ช่วงนั้น ไม่นำเช้า+บ่ายมารวมกัน</span>')}
      ${recd.length ? ctLine(grp) : '<p class="muted" style="padding:20px 0">ยังไม่มีข้อมูลในช่วงนี้ เริ่มบันทึกจากฟอร์มด้านบน</p>'}</div>
    <div class="ct-grid"><div class="card"><h3>ค่าเฉลี่ยตามวัน (จ.–ส.)</h3>${ctLegend()}${recd.length ? ctSvgDow(rows) : '<p class="muted">ยังไม่มีข้อมูล</p>'}</div>
    <div class="card"><h3>${gName}</h3><div class="table-wrap" style="max-height:420px;overflow:auto"><table class="tbl"><thead><tr><th>${G === 'day' ? 'วันที่' : G === 'week' ? 'สัปดาห์' : 'เดือน'}</th><th>เช้า</th><th>บ่าย</th><th>บ่าย−เช้า</th><th>บัตรสูญหาย</th>${G === 'day' ? '<th>ผู้บันทึก</th>' : '<th>วันที่บันทึก</th>'}${isAdmin && G === 'day' ? '<th></th>' : ''}</tr></thead><tbody>${grp.slice().reverse().map(r => {
        const cell = k => r[k] == null ? '<span class="muted">—</span>' : `<b>${dec ? f1(r[k]) : r[k]}</b>`, edit = k => canDo && G === 'day' ? `<button class="link" type="button" data-act="ct-edit" data-id="${r.d}|${k}" aria-label="แก้ไข${CT_SH[k]} ${r.d}">${cell(k)}</button>` : cell(k);
        const ds2 = r.diff == null ? '<span class="muted">—</span>' : `<b style="color:${r.diff > 0 ? 'var(--mark-ink)' : r.diff < 0 ? 'var(--sign)' : 'inherit'}">${r.diff > 0 ? '+' : ''}${dec ? f1(r.diff) : r.diff}</b>`;
        return `<tr><td class="nw">${esc(r.label)}</td><td>${edit('am')}</td><td>${edit('pm')}</td><td>${ds2}</td><td>${r.lost == null ? '<span class="muted">—</span>' : r.lost ? `<span class="status st-expired">${r.lost} ใบ</span>` : '0'}</td><td class="sub">${G === 'day' ? esc(r.by) : r.days + ' วัน'}</td>${isAdmin && G === 'day' ? `<td class="keep nw">${r.am != null || r.pm != null || r.lost != null ? `<button class="link danger" type="button" data-act="ct-del" data-id="${r.d}">ลบ</button>` : ''}</td>` : ''}</tr>`; }).join('') || '<tr><td colspan="7" class="muted">ไม่มีข้อมูล</td></tr>'}</tbody></table></div></div></div>
    <div class="card" style="margin-top:14px"><div class="per-th"><h3>สรุปจำนวนบัตรที่สูญหาย <small class="muted" style="font-weight:500">${gName}</small></h3><div class="row-gap"><span class="status ${allLost ? 'st-expired' : 'st-free'}">สะสมทั้งหมด ${allLost} ใบ</span></div></div>
      <div class="ct-lost">
        <div>${recd.length ? ctBars(grp, 'lost', 'var(--stop)', 'ใบ', 'จำนวนบัตรสูญหายตามช่วงเวลา') : '<p class="muted">ยังไม่มีข้อมูล</p>'}</div>
        <div class="table-wrap"><table class="tbl"><thead><tr><th>เดือน</th><th>บัตรสูญหาย</th><th>วันที่บันทึก</th></tr></thead><tbody>${monthsAll.slice().reverse().map(m => `<tr><td class="nw">${esc(m.label)}</td><td>${m.lost ? `<span class="status st-expired">${m.lost} ใบ</span>` : m.lost == null ? '<span class="muted">—</span>' : '0'}</td><td class="sub">${m.days} วัน</td></tr>`).join('') || '<tr><td colspan="3" class="muted">ไม่มีข้อมูล</td></tr>'}</tbody></table></div>
      </div></div>`;
}
async function saveCount() {
  const z = loftZone(), date = $('ctDate').value, shift = $('ctShift').value, n = $('ctN').value.trim(), lostS = $('ctLost').value.trim(), td = today();
  const byName = $('ctBy') ? $('ctBy').value.trim().replace(/\s+/g, ' ') : '';
  const err = !date ? 'เลือกวันที่' : date > td ? 'บันทึกล่วงหน้าไม่ได้' : isSun(date) ? 'นับเฉพาะวันจันทร์–เสาร์' : (isGuard && date < addDays(td, -2)) ? 'รปภ. บันทึกย้อนหลังได้ไม่เกิน 2 วัน' : !/^\d{1,3}$/.test(n) ? 'ใส่จำนวนรถที่จอดอยู่เป็นตัวเลข' : +n > 200 ? 'จำนวนรถมากเกินไป ตรวจตัวเลขอีกครั้ง' : lostS && (!/^\d{1,2}$/.test(lostS) || +lostS > LOFT_CAP) ? `บัตรสูญหายใส่เป็นตัวเลข 0–${LOFT_CAP}` : isGuard && !byName ? 'ใส่ชื่อผู้บันทึก' : '';
  if (err) return toast(err);
  if (isGuard) { try { localStorage.setItem('ct_by', byName); } catch (e) {} }
  const lost = lostS ? +lostS : 0, id = `ct_${z.id}_${date}_${shift}`, old = db.counts.find(x => x.id === id), rec = { ...(old || { id, zone: z.id, date, shift }), n: +n, lost, note: $('ctNote').value.trim() };
  if (!rec.note) delete rec.note;
  if (!rec.lost) delete rec.lost;
  const who = isGuard ? `${byName} (${by()})` : whoNow(), t = Date.now(), tx = `${n} คัน${lost ? ` · บัตรสูญหาย ${lost} ใบ` : ''}`;
  if (old) { rec.updatedAt = t; rec.updatedBy = who; rec.log = (old.log || []).concat({ at: t, a: `แก้จาก ${old.n} คัน${+old.lost ? ` (บัตรสูญหาย ${old.lost})` : ''} เป็น ${tx}`, by: who }).slice(-20); }
  else { rec.createdAt = t; rec.updatedAt = t; rec.createdBy = who; rec.updatedBy = who; rec.createdAcct = myAcct(); rec.log = [{ at: t, a: `บันทึก ${tx}`, by: who }]; }
  S.ctDate = date; S.ctShift = shift;
  try { await put('count', rec); toast(`บันทึกแล้ว ${DOW_TH[dow(date)]} ${fmtDate(date)} ${CT_SH[shift]} ${tx}`); } catch (e) { return; }
  if (document.activeElement) document.activeElement.blur();
  renderLoft();
}
function ctExportSets() {
  const rows = ctRows(S.ctRange || 30), G = ['day', 'week', 'month'].includes(S.ctGroup) ? S.ctGroup : 'day';
  return { rows, G, day: ctGroup(rows, 'day'), week: ctGroup(rows, 'week'), month: ctGroup(rows, 'month') };
}
function exportCountCsv() {
  const z = loftZone(), E = ctExportSets(), g = E[E.G], dec = E.G !== 'day', n1 = v => v == null ? '' : dec ? Math.round(v * 10) / 10 : v;
  const rows = [[E.G === 'day' ? 'วันที่' : E.G === 'week' ? 'สัปดาห์' : 'เดือน', 'เช้า (คัน)', 'บ่าย (คัน)', 'บ่าย−เช้า', 'บัตรสูญหาย (ใบ)', E.G === 'day' ? 'ผู้บันทึก' : 'จำนวนวันที่บันทึก', 'หมายเหตุ']];
  g.forEach(r => rows.push([E.G === 'day' ? dmy(r.d) : r.label, n1(r.am), n1(r.pm), n1(r.diff), r.lost ?? '', E.G === 'day' ? r.by : r.days, E.G === 'day' ? [(E.rows.find(x => x.d === r.d) || { rec: {} }).rec.am, (E.rows.find(x => x.d === r.d) || { rec: {} }).rec.pm].filter(Boolean).map(c => c.note).filter(Boolean).join(' / ') : '']));
  download(`นับรถ-${z.name}-${{ day: 'รายวัน', week: 'รายสัปดาห์', month: 'รายเดือน' }[E.G]}-${today()}.csv`, toCSV(rows), 'text/csv;charset=utf-8');
}
function exportCountXlsx() {
  const z = loftZone(), E = ctExportSets(), R = S.ctRange || 30, H = a => a.map(v => ({ v, s: 2 })), rs = E.rows, N = v => ({ v: v == null ? '' : Math.round(v * 10) / 10, s: 4 });
  const aAm = avgOf(rs.map(r => r.am)), aPm = avgOf(rs.map(r => r.pm)), lostR = rs.reduce((s, r) => s + (r.lost || 0), 0);
  const wd = [1, 2, 3, 4, 5, 6].map(d => [{ v: DOW_TH[d], s: 3 }, N(avgOf(rs.filter(r => dow(r.d) === d).map(r => r.am))), N(avgOf(rs.filter(r => dow(r.d) === d).map(r => r.pm)))]);
  const s1 = [[{ v: `จำนวนรถที่จอดอยู่ ${z.name} (ย้อนหลัง ${R} วัน)`, s: 1 }], [{ v: `ช่วงวันที่ ${dmy(rs[0] ? rs[0].d : today())} ถึง ${dmy(today())} · วันจันทร์–เสาร์ · ตัวเลขคือรถที่จอดอยู่ ณ ช่วงนั้น (ไม่รวมเช้า+บ่าย) · ที่จอด ${LOFT_CAP} คัน`, s: 3 }], [],
    H(['รายการ', 'เช้า', 'บ่าย', 'บ่าย−เช้า']), [{ v: 'ค่าเฉลี่ย (คัน)', s: 3 }, N(aAm), N(aPm), N(aAm != null && aPm != null ? aPm - aAm : null)], [], H(['เฉลี่ยตามวัน', 'เช้า', 'บ่าย']), ...wd, [], H(['บัตรสูญหายในช่วงนี้ (ใบ)']), [{ v: lostR, s: 4 }]];
  const sheet = (name, g, dec) => ({ name, xml: xSheet([[{ v: name, s: 1 }], H([name === 'รายวัน' ? 'วันที่' : name === 'รายสัปดาห์' ? 'สัปดาห์' : 'เดือน', 'เช้า (คัน)', 'บ่าย (คัน)', 'บ่าย−เช้า', 'บัตรสูญหาย (ใบ)', name === 'รายวัน' ? 'ผู้บันทึก' : 'จำนวนวันที่บันทึก']), ...g.map(r => [{ v: name === 'รายวัน' ? dmy(r.d) : r.label, s: 3 }, N(r.am), N(r.pm), N(r.diff), { v: r.lost ?? '', s: 4 }, name === 'รายวัน' ? { v: r.by, s: 3 } : { v: r.days, s: 4 }])], { widths: [26, 12, 12, 12, 16, 22], merges: ['A1:F1'], freeze: [0, 2] }) });
  const blob = xBook([{ name: 'สรุป', xml: xSheet(s1, { widths: [30, 12, 12, 12], merges: ['A1:D1', 'A2:D2'] }) }, sheet('รายวัน', E.day), sheet('รายสัปดาห์', E.week), sheet('รายเดือน', E.month)]);
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `นับรถ-${z.name}-${today()}.xlsx`; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000); toast('ดาวน์โหลด Excel แล้ว');
}

/* ================= แจ้งเตือนในแอป =================
   รถชั่วคราวที่จะเข้าจอดภายใน 15 นาที  และรถที่หมดเวลาจอดแล้ว (ภายใน 4 ชั่วโมง) — คิดจากรายการจองของวันนี้ทุกนาที ไม่ต้องมีข้อมูลเพิ่ม */
const NF_LEAD = 15;
let nfSeen = new Set(), nfAlert = null, nfOpen = false;
try { nfSeen = new Set(JSON.parse(localStorage.getItem('nf_seen') || '[]')); } catch (e) {}
function nfList() {
  if (!user || !db.temp) return [];
  const td = today(), now = hm2m(nowHM()), out = [];
  db.temp.forEach(t => {
    if (t.cancelled || !onDay(t, td)) return;
    const f = hm2m(t.from), e = hm2m(t.to), where = `${zoneName(t.zone)}${t.slot ? ' ช่อง ' + t.slot : ''}`;
    if (now < f && f - now <= NF_LEAD) out.push({ key: `${t.id}|${td}|soon`, k: 'soon', id: t.id, at: f, title: `อีก ${f - now} นาที จะเข้าจอด`, text: `ทะเบียน ${t.plate} · ${t.name} · ${t.from} น. · ${where}` });
    else if (now >= e && now - e <= 240 && e > f) out.push({ key: `${t.id}|${td}|end`, k: 'end', id: t.id, at: e, title: 'หมดเวลาจอดแล้ว', text: `ทะเบียน ${t.plate} · ${t.name} · หมดเวลา ${t.to} น. · ${where}` });
  });
  return out.sort((a, b) => (a.k === b.k ? a.at - b.at : a.k === 'soon' ? -1 : 1));
}
function nfSave() { try { const td = today(); localStorage.setItem('nf_seen', JSON.stringify([...nfSeen].filter(k => k.split('|')[1] === td))); } catch (e) {} }
function renderNotifs() {
  const bell = $('bell'); if (!bell || !user) return;
  const list = nfList(), unseen = list.filter(x => !nfSeen.has(x.key)), n = $('bellN');
  n.hidden = !unseen.length; n.textContent = unseen.length > 9 ? '9+' : unseen.length;
  bell.setAttribute('aria-label', unseen.length ? `การแจ้งเตือน ${unseen.length} รายการใหม่` : 'การแจ้งเตือน');
  if (nfAlert === null) nfAlert = new Set(list.map(x => x.key));   // เปิดแอปครั้งแรก: ไม่เด้งรายการที่มีอยู่แล้ว (ยังเห็นที่กระดิ่ง)
  else { const fresh = list.filter(x => !nfAlert.has(x.key)); fresh.forEach(x => nfAlert.add(x.key)); if (fresh.length && !nfOpen) toast(`🔔 ${fresh[0].title}: ${fresh[0].text}${fresh.length > 1 ? ` (และอีก ${fresh.length - 1} รายการ)` : ''}`); }
  const P = $('nfPanel'); P.hidden = !nfOpen; if (!nfOpen) return;
  P.style.top = window.innerWidth <= 760 ? Math.round($('bell').getBoundingClientRect().bottom + 8) + 'px' : '';
  P.innerHTML = `<div class="nf-h"><b>การแจ้งเตือน</b><span class="muted">แจ้งก่อนเข้าจอด ${NF_LEAD} นาที และเมื่อหมดเวลาจอด</span></div>` + (list.length ? list.map(x => `<button type="button" class="nf-i nf-${x.k}" data-act="nf-go" data-id="${esc(x.id)}"><b>${esc(x.title)}</b><span>${esc(x.text)}</span></button>`).join('') : '<p class="muted" style="padding:14px 4px">ยังไม่มีการแจ้งเตือนในขณะนี้</p>');
  list.forEach(x => nfSeen.add(x.key)); nfSave(); n.hidden = true;
}
function dataRowsChk(q, fz, f) {
  return db.checks.filter(c => (!fz || c.zone === fz) && (!f || f === 'issue')).map(c => {
    const its = Object.values(c.items || {}).filter(i => i && i.r), z = getZone(c.zone);
    const none = its.filter(i => i.r === 'none' && i.exp).length, wrong = its.filter(i => i.r === 'wrong').length;
    const who = [...new Set(its.map(i => i.by).filter(Boolean))].join(', ');
    return { c, n: its.length, tot: z ? z.slots.length : its.length, none, wrong, who, text: (who + ' ' + its.map(i => [i.slot, i.seen, i.note, i.exp && i.exp.name, i.exp && i.exp.plate].join(' ')).join(' ')).toLowerCase() };
  }).filter(r => (f !== 'issue' || r.none + r.wrong > 0) && (!q || r.text.includes(q))).sort((a, b) => b.c.date.localeCompare(a.c.date) || ckShiftOf(b.c).localeCompare(ckShiftOf(a.c)) || zoneName(a.c.zone).localeCompare(zoneName(b.c.zone)));
}
function dataRowsPerm(q, fz, f) {
  return db.permanent.filter(p => (!fz || p.zone === fz) && (!f || (f === 'on') === !!p.active) && (!q || [p.name, p.empId, p.plate, p.slot, p.dept, p.division].join(' ').toLowerCase().includes(q)))
    .sort((a, b) => zoneName(a.zone).localeCompare(zoneName(b.zone)) || String(a.slot).localeCompare(String(b.slot), undefined, { numeric: true }));
}
function dataRowsTemp(q, fz, f) {
  return db.temp.filter(t => { const st = tStatus(t); return (!fz || t.zone === fz) && (!f || (f === 'live' ? isLive(t) : f === 'upcoming' ? st === 'upcoming' || st === 'today' : st === f)) && (!q || [t.name, t.plate, t.note, t.kind, t.createdBy].join(' ').toLowerCase().includes(q)); })
    .sort((a, b) => (b.date + b.from).localeCompare(a.date + a.from));
}

/* ---------- ทะเบียนรถมีสิทธิ์เข้าลาน (ฐานข้อมูลทะเบียน PILOT) ---------- */
const REG_ST = { ok: ['ใช้งานปกติ', 'st-perm'], soon: ['ใกล้หมดอายุ', 'st-soon'], exp: ['หมดอายุแล้ว', 'st-cancelled'], wait: ['ยังไม่เริ่ม', 'st-upcoming'] };
const regSt = r => { const d = today(); if (r.dIn && r.dIn > d) return 'wait'; if (r.dOut && r.dOut < d) return 'exp'; if (r.dOut && r.dOut <= addDays(d, 30)) return 'soon'; return 'ok'; };
const regZone = () => (db.zones.find(z => /pilot/i.test(z.name)) || db.zones.find(isPermZone) || db.zones[0] || {}).id || '';
const regLeft = r => r.dOut ? Math.round((toD(r.dOut) - toD(today())) / 864e5) : null;
function regRows(q, f) {
  return db.reg.filter(r => (!f || regSt(r) === f) && (!q || [r.name, r.plate, r.note, r.role === 'exec' ? 'ผู้บริหาร' : r.role === 'vip' ? 'ลูกค้า VIP' : ''].join(' ').toLowerCase().includes(q) || normPlate(r.plate).toLowerCase().includes(normPlate(q).toLowerCase())))
    .sort((a, b) => (a.no || 9e9) - (b.no || 9e9) || String(a.name).localeCompare(String(b.name), 'th', { numeric: true }));
}
function renderReg() {
  $('dZone').hidden = true;
  const sv = $('dStatus').value, so = [['', 'ทุกสถานะ'], ['ok', 'ใช้งานปกติ'], ['soon', 'ใกล้หมดอายุ (≤30 วัน)'], ['exp', 'หมดอายุแล้ว'], ['wait', 'ยังไม่เริ่ม']];
  $('dStatus').innerHTML = so.map(([v, l]) => `<option value="${v}">${l}</option>`).join(''); $('dStatus').value = so.some(o => o[0] === sv) ? sv : '';
  $('dNew').textContent = '+ เพิ่มทะเบียนรถ'; $('dImport').hidden = false;
  const q = $('dQ').value.trim().toLowerCase(), f = $('dStatus').value, rows = regRows(q, f);
  const n = { ok: 0, soon: 0, exp: 0, wait: 0 }; db.reg.forEach(r => n[regSt(r)]++);
  const tot = db.reg.length, pct = tot ? Math.round((n.ok + n.soon) / tot * 100) : 0;
  const card = (k, num, title, sub, ico, cls) => `<button type="button" class="rcard ${cls} ${f === k ? 'on' : ''}" data-act="reg-filter" data-f="${k}"><span class="rc-t">${title}</span><span class="rc-i">${ico}</span><b class="rc-n">${num}<small> คัน</small>${k === 'ok' && tot ? `<em>${pct}%</em>` : ''}</b><span class="rc-s">${sub}</span></button>`;
  $('dCards').hidden = false;
  $('dCards').innerHTML = card('', tot, 'รถทั้งหมดในระบบ', `ลาน ${esc(zoneName(regZone()) || 'PILOT')} · กดเพื่อดูทั้งหมด`, '🚗', 'c-all')
    + card('ok', n.ok + n.soon, 'ใช้งานปกติ (ACTIVE)', 'ยังไม่หมดอายุ เข้าลานได้', '✓', 'c-ok')
    + card('soon', n.soon, 'ใกล้หมดอายุ (≤30 วัน)', 'ควรแจ้งเตือนต่ออายุสิทธิ์', '⏱', 'c-soon')
    + card('exp', n.exp, 'หมดอายุแล้ว (EXPIRED)', 'ระงับสิทธิ์เข้าลาน', '✕', 'c-exp');
  $('dCount').textContent = `${rows.length} รายการ${n.wait ? ` · ยังไม่เริ่ม ${n.wait}` : ''}`;
  $('dTable').innerHTML = `<thead><tr><th>ลำดับ</th><th>ชื่อ / สมาชิก</th><th>ประเภท</th><th>ทะเบียนรถ</th><th>วันที่เริ่ม (IN)</th><th>วันหมดอายุ (OUT)</th><th>สถานะ</th><th>หมายเหตุ</th><th></th></tr></thead><tbody>` +
    (rows.map((r, i) => { const st = regSt(r), left = regLeft(r); return `<tr class="${st === 'exp' ? 'rg-exp' : ''}"><td class="nw">${r.no || i + 1}</td><td><b>${esc(r.name)}</b></td><td class="nw">${r.role === 'exec' ? '<span class="status st-exec2">ผู้บริหาร</span>' : r.role === 'vip' ? '<span class="status st-vip2">ลูกค้า VIP</span>' : '<span class="muted">พนักงาน</span>'}</td><td class="nw"><span class="plate-pill">${esc(r.plate)}</span></td>
      <td class="nw">${r.dIn ? fmtDate(r.dIn) : '—'}</td><td class="nw">${r.dOut ? fmtDate(r.dOut) : 'ไม่กำหนด'}${st === 'soon' ? `<div class="sub" style="color:#B4471A">อีก ${left} วัน</div>` : st === 'exp' ? `<div class="sub">เลยมา ${-left} วัน</div>` : ''}</td>
      <td class="keep nw"><span class="status ${REG_ST[st][1]}">${REG_ST[st][0]}</span></td><td class="sub">${esc(r.note || '')}</td>
      <td class="keep nw"><button class="link" data-act="reg-edit" data-id="${esc(r.id)}">แก้ไข</button><button class="link danger" data-act="reg-del" data-id="${esc(r.id)}">ลบ</button></td></tr>`; }).join('')
    || `<tr><td colspan="9" class="muted" style="text-align:center;padding:28px">${tot ? 'ไม่มีรายการตามตัวกรองนี้' : 'ยังไม่มีทะเบียนรถ กด "+ เพิ่มทะเบียนรถ" หรือ "นำเข้า Excel / CSV" (คอลัมน์ ชื่อ, ทะเบียน, IN, OUT)'}</td></tr>`) + '</tbody>';
}
async function editReg(id) {
  const r = id ? db.reg.find(x => x.id === id) : null; if (id && !r) return;
  let cur = r ? { ...r } : { name: '', plate: '', dIn: today(), dOut: '', note: '', role: 'staff' };
  const mk = c => `<div class="grid2 regf"><label class="f span2"><span>ชื่อ / สมาชิก</span><input id="rgName" maxlength="80" value="${esc(c.name || '')}"></label>
    <label class="f"><span>ทะเบียนรถ</span><input id="rgPlate" maxlength="20" value="${esc(c.plate || '')}" placeholder="เช่น 3กญ3532"></label>
    <label class="f"><span>ประเภท</span><select id="rgRole"><option value="staff"${c.role !== 'exec' ? ' selected' : ''}>พนักงาน</option><option value="exec"${c.role === 'exec' ? ' selected' : ''}>ผู้บริหาร</option><option value="vip"${c.role === 'vip' ? ' selected' : ''}>ลูกค้า VIP</option></select></label>
    <label class="f"><span>วันที่เริ่ม (IN)</span><input id="rgIn" type="date" value="${esc(c.dIn || '')}"></label>
    <label class="f"><span>วันหมดอายุ (OUT)</span><input id="rgOut" type="date" value="${esc(c.dOut || '')}"></label>
    <label class="f span2"><span>หมายเหตุ <small class="muted">(ไม่ใส่ก็ได้)</small></span><input id="rgNote" maxlength="120" value="${esc(c.note || '')}"></label>
    <p class="muted span2" style="margin:0;font-size:.85rem">สถานะคิดให้อัตโนมัติจากวันหมดอายุ: เหลือ ≤30 วัน = ใกล้หมดอายุ, เลยวันแล้ว = หมดอายุ</p><p class="err span2" id="rgErr" hidden></p></div>`;
  for (;;) {
    if (!await openDialog({ title: r ? 'แก้ไขทะเบียนรถ' : 'เพิ่มทะเบียนรถ', body: mk(cur), buttons: [{ label: 'ยกเลิก', value: false }, { label: 'บันทึก', value: true, cls: 'pri' }] })) return;
    const v = { name: $('rgName').value.trim(), plate: $('rgPlate').value.trim(), role: $('rgRole').value, dIn: $('rgIn').value, dOut: $('rgOut').value, note: $('rgNote').value.trim() };
    const dup = db.reg.find(x => x.id !== (r && r.id) && normPlate(x.plate) === normPlate(v.plate));
    const err = !v.name ? 'ใส่ชื่อ' : !v.plate ? 'ใส่ทะเบียนรถ' : dup ? `ทะเบียน ${v.plate} มีอยู่แล้ว (${dup.name})` : v.dIn && v.dOut && v.dOut < v.dIn ? 'วันหมดอายุต้องไม่ก่อนวันที่เริ่ม' : '';
    if (err) { cur = v; await info('บันทึกไม่ได้', err); continue; }
    const rec = { ...(r || { id: uid(), zone: regZone(), no: Math.max(0, ...db.reg.map(x => +x.no || 0)) + 1 }), ...v };
    if (r) touch(rec, 'แก้ไขทะเบียนรถ'); else stamp(rec, 'เพิ่มทะเบียนรถ');
    await put('reg', rec).catch(() => {}); return toast(r ? 'บันทึกแล้ว' : 'เพิ่มทะเบียนรถแล้ว');
  }
}
const xDate = v => {   // วันที่จาก Excel: Date / เลขวันที่ / 31/12/2026 / 31/12/2569 / 2026-12-31
  if (v == null || v === '') return '';
  if (v instanceof Date && !isNaN(v)) return `${v.getFullYear()}-${String(v.getMonth() + 1).padStart(2, '0')}-${String(v.getDate()).padStart(2, '0')}`;
  if (typeof v === 'number' && v > 20000 && v < 80000) return addDays('1899-12-30', Math.floor(v));
  const t = String(v).trim(); let m;
  if ((m = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/))) { const y = +m[1] > 2400 ? +m[1] - 543 : +m[1]; return `${y}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`; }
  if ((m = t.match(/^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{2,4})$/))) { let y = +m[3]; if (y < 100) y += y > 60 ? 2500 : 2000; if (y > 2400) y -= 543; return `${y}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`; }
  return '';
};
function importReg(sheets) {
  const st = { ops: [], added: 0, updated: 0, skipped: [], sheets: [] }, list = db.reg.map(r => ({ ...r })), zid = regZone();
  const RE = [['plate', /ทะเบียน|plate/i], ['dIn', /^in\b|เริ่ม|start|วันเข้า/i], ['dOut', /^out\b|หมด|end|expire|วันออก/i], ['no', /ลำดับ|^no\.?$|^#$/i], ['note', /หมายเหตุ|note|remark/i], ['name', /ชื่อ|name|สมาชิก|member/i]];
  sheets.forEach(sh => {
    let hi = -1, map = null;
    for (let i = 0; i < Math.min(sh.rows.length, 15); i++) { const m = {}; (sh.rows[i] || []).forEach((h, k) => { const t = String(h ?? '').trim(); if (!t) return; for (const [f, re] of RE) if (m[f] == null && re.test(t)) { m[f] = k; break; } }); if (m.plate != null && (m.name != null || m.dOut != null)) { hi = i; map = m; break; } }
    if (hi < 0) { st.sheets.push(`${sh.name}: ไม่พบหัวตาราง (ต้องมีคอลัมน์ ทะเบียน และ ชื่อ หรือ OUT)`); return; }
    let cnt = 0;
    for (let i = hi + 1; i < sh.rows.length; i++) {
      const row = sh.rows[i] || [], g = f => map[f] != null ? row[map[f]] : '', plate = String(g('plate') ?? '').trim(), name = String(g('name') ?? '').trim();
      if (!plate && !name) continue;
      const where = `${sh.name} แถว ${i + 1}`;
      if (!plate) { st.skipped.push(`${where}: ไม่มีทะเบียน`); continue; }
      const dIn = xDate(g('dIn')), dOut = xDate(g('dOut'));
      if (map.dOut != null && String(g('dOut') ?? '').trim() && !dOut) { st.skipped.push(`${where}: อ่านวันหมดอายุไม่ได้ (${g('dOut')})`); continue; }
      const ex = list.find(x => normPlate(x.plate) === normPlate(plate));
      const rec = { ...(ex || { id: uid(), zone: zid }), name: name || (ex && ex.name) || plate, plate, dIn: dIn || (ex && ex.dIn) || '', dOut: dOut || (ex && ex.dOut) || '' };
      const no = parseInt(g('no'), 10); if (no > 0) rec.no = no;
      const note = String(g('note') ?? '').trim(); if (note) rec.note = note;
      if (ex) { touch(rec, 'อัปเดตจากไฟล์นำเข้า'); list[list.indexOf(ex)] = rec; st.updated++; } else { stamp(rec, 'นำเข้าจากไฟล์'); list.push(rec); st.added++; }
      st.ops.push({ kind: 'reg', rec }); cnt++;
    }
    st.sheets.push(`${sh.name}: อ่านได้ ${cnt} คัน`);
  });
  const seen = new Map(); st.ops.forEach(o => seen.set(o.rec.id, o)); st.ops = [...seen.values()];
  return st;
}

/* ---------- CSV / Excel ---------- */
const csvCell = v => { v = String(v ?? ''); if (/^[=+\-@\t\r]/.test(v)) v = "'" + v; return /[",\n\r]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };   // กันสูตร Excel แฝง
const toCSV = lines => '﻿' + lines.map(r => r.map(csvCell).join(',')).join('\r\n');
function download(name, content, type) {
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([content], { type })); a.download = name;
  document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 800);
}
function exportFormXlsx() {   // ส่งออกช่องประจำล่าสุด หน้าตาเหมือนไฟล์ "รวมข้อมูลการจองที่จอดรถพนักงาน ITC2"
  const td = today(), P = permAt(td).filter(p => permOn(p, td)), rows = [[null, { v: 'ข้อมูลการจองที่จอดรถ ITC2', s: 1 }], []];
  rows.push(['ลำดับที่', 'วันที่เข้าจอด', 'เวลา', 'หมายเลขช่องจอดรถ', 'ชื่อผู้เข้าจอด', 'รหัส', 'ทะเบียนรถ', 'แผนก', 'ฝ่าย', 'สถานที่', 'หมายเหตุ', 'capasity', 'โรงไฟฟ้า'].map(v => ({ v, s: 2 })));
  const SW = 'SWITCH(J{r}, "PILOT PLANT", 45, "บ่อบำบัดน้ำเสีย", 13, "โรงไฟฟ้า", 8, "หน้าตึก 2.2", 10, "")';
  const cap = z => ({ f: '_xlfn.' + SW.replace('{r}', rows.length + 1), v: capOf(z) });
  let n = 0;
  db.zones.filter(isPermZone).forEach(z => {
    const by = new Map(P.filter(p => zoneOn(p, td) === z.id).map(p => [normSlot(slotOn(p, td)), p])); let i = 0;
    sortSlots(z.slots).forEach(sl => {
      const p = by.get(normSlot(sl)); if (!p && !tagOf(z, sl)) return;
      if (p) i++;
      const num = isNaN(+sl) ? sl : +sl, plate = String(p ? p.plate : '').split(/\s*,\s*/).filter(Boolean).join(' / ');
      rows.push([p ? { v: i, s: 4 } : { v: '', s: 4 }, { v: p && p.since ? dmy(p.since) : '', s: 4 }, { v: '', s: 4 }, { v: num, s: 4 }, { v: p ? p.name : '', s: 3 }, { v: p ? p.empId || '' : '', s: 3 }, { v: plate, s: 3 }, { v: p ? p.dept || '' : '', s: 3 }, { v: p ? p.division || '' : '', s: 3 }, { v: z.name, s: 3 }, { v: p && p.pnote ? p.pnote : '', s: 3 }, { ...cap(z), s: 4 }, { v: '', s: 3 }]); n++;
    });
  });
  rows.push([], [null, { v: `ข้อมูล ณ วันที่ ${dmy(td)} · ${P.length} ช่องประจำ`, s: 9 }]);
  const blob = xBook([{ name: 'ข้อมูลการจองที่จอดรถ ITC2', xml: xSheet(rows, { widths: [10.5, 14.6, 9.4, 11.8, 28, 17.5, 26, 32, 16, 18, 20, 13.5, 11.1], merges: ['B1:H1'], freeze: [0, 3] }) }]);
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `รวมข้อมูลการจองที่จอดรถพนักงาน_ITC2-${td}.xlsx`; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 800);
  toast('ดาวน์โหลด Excel แล้ว');
}
function exportData() {
  const q = $('dQ').value.trim().toLowerCase(), fz = $('dZone').value, f = $('dStatus').value;
  if (S.dtab === 'chk') {
    const rows = [['วันที่', 'กะ', 'สถานที่', 'ช่อง', 'ผู้มีสิทธิ์จอด', 'ทะเบียนที่ลงไว้', 'ผลตรวจ', 'ทะเบียนที่พบ', 'หมายเหตุ', 'ผู้ตรวจ', 'บัญชีที่ใช้', 'เวลา']];
    dataRowsChk(q, fz, f).forEach(({ c }) => sortSlots(Object.values(c.items || {}).filter(i => i && i.r).map(i => i.slot)).forEach(sl => { const it = c.items[ckKey(sl)]; rows.push([dmy(c.date), SHIFTS[ckShiftOf(c)].name, zoneName(c.zone), sl, it.exp ? it.exp.name : '', it.exp ? it.exp.plate : '', ckLabel(it.r, !!it.exp), it.seen || '', it.note || '', it.by || '', it.acct || '', fmtTs(it.at)]); }));
    return download(`ประวัติตรวจเช็ค-${today()}.csv`, toCSV(rows), 'text/csv;charset=utf-8');
  }
  if (S.dtab === 'queue') return download(`รอคิวที่จอด-${today()}.csv`, toCSV([['อันดับ', 'ชื่อ-นามสกุล', 'รหัสพนักงาน', 'ทะเบียนรถ', 'ฝ่าย', 'แผนก', 'ระดับ', 'ประเภท', 'สถานที่ที่ต้องการ', 'ช่องปัจจุบัน', 'สถานะ']].concat(qList().map(e => [e.assign ? '' : qRank(e), e.name, e.empId || 'รอข้อมูล', e.plate || 'รอข้อมูล', e.division, e.dept, e.level === 'exec' ? 'ผู้บริหาร' : 'ปกติ', Q_KIND[e.kind], qWant(e), e.kind === 'new' ? '' : `${zoneName(e.curZone)} ช่อง ${e.curSlot}`, e.assign ? `จอง ${zoneName(e.assign.zone)} ช่อง ${e.assign.slot} ตั้งแต่ ${dmy(e.assign.date)}` : 'รอคิว']))), 'text/csv;charset=utf-8');
  if (S.dtab === 'reg') return download(`ทะเบียนรถ-${today()}.csv`, toCSV([['ลำดับ', 'ชื่อ', 'ประเภท', 'ทะเบียน', 'IN', 'OUT', 'สถานะ', 'หมายเหตุ']].concat(regRows(q, f).map((r, i) => [r.no || i + 1, r.name, r.role === 'exec' ? 'ผู้บริหาร' : r.role === 'vip' ? 'ลูกค้า VIP' : 'พนักงาน', r.plate, r.dIn ? dmy(r.dIn) : '', r.dOut ? dmy(r.dOut) : '', REG_ST[regSt(r)][0], r.note || '']))), 'text/csv;charset=utf-8');
  if (S.dtab === 'perm') download(`ช่องประจำ-${today()}.csv`, toCSV([['ชื่อ-นามสกุล', 'รหัสพนักงาน', 'ทะเบียนรถ', 'ฝ่าย', 'แผนก', 'สถานที่', 'หมายเลขช่อง', 'สถานะ', 'แก้ไขล่าสุด', 'แก้ไขโดย']]
    .concat(dataRowsPerm(q, fz, f).map(p => [p.name, p.empId, p.plate, p.division, p.dept, zoneName(p.zone), p.slot, p.active ? 'ใช้งานอยู่' : 'คืนช่องแล้ว', fmtTs(p.updatedAt), p.updatedBy || '']))), 'text/csv;charset=utf-8');
  else download(`จองชั่วคราว-${today()}.csv`, toCSV([['วันที่เริ่ม', 'ถึงวันที่', 'เวลาเข้า', 'เวลาออก', 'ชื่อ/บริษัท', 'ทะเบียนรถ', 'สถานที่', 'ช่อง', 'ประเภท', 'หมายเหตุ', 'สถานะ', 'บันทึกโดย', 'บันทึกเมื่อ']]
    .concat(dataRowsTemp(q, fz, f).map(t => [dmy(t.date), isOpen(t) ? 'ไม่กำหนด' : dmy(dEnd(t)), t.from, t.to, t.name, t.plate, zoneName(t.zone), t.slot, t.kind, [isRep(t) ? wdTxt(t) : '', t.note].filter(Boolean).join(' / '), ST_TXT[tStatus(t)], t.createdBy || '', fmtTs(t.createdAt)]))), 'text/csv;charset=utf-8');
}
function exportSum() {
  const R = +$('sRange').value || 30, d0 = addDays(today(), -(R - 1)), tl = rangeTemps(R), rows = [['วันที่', 'สถานที่', 'ประเภทผู้จอด', 'จำนวนคำขอ']], m = new Map();
  tl.forEach(t => daysOf(t, d0).filter(d => d <= today()).forEach(d => { const k = [d, zoneName(t.zone), t.kind || ''].join('\u0001'); m.set(k, (m.get(k) || 0) + 1); }));
  [...m.entries()].sort().forEach(([k, v]) => { const a = k.split('\u0001'); a[0] = dmy(a[0]); rows.push([...a, v]); });
  download(`สรุปที่จอด-${d0}-ถึง-${today()}.csv`, toCSV(rows), 'text/csv;charset=utf-8');
}
function parseCSV(text) {
  const rows = []; let row = [], cur = '', q = false; text = text.replace(/^﻿/, '');
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
    else if (c === '"') q = true; else if (c === ',') { row.push(cur); cur = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cur); cur = ''; if (row.some(x => x.trim())) rows.push(row); row = []; }
    else cur += c;
  }
  row.push(cur); if (row.some(x => x.trim())) rows.push(row); return rows;
}
let xlsxP = null;
function loadXLSX() {   // โหลดเมื่อจำเป็นเท่านั้น และใช้รุ่นที่แก้ช่องโหว่แล้ว (0.20.3)
  if (window.XLSX) return Promise.resolve(window.XLSX);
  return xlsxP = xlsxP || new Promise((res, rej) => { const s = document.createElement('script'); s.src = 'https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js'; s.onload = () => res(window.XLSX); s.onerror = () => { xlsxP = null; rej(new Error('load')); }; document.head.appendChild(s); });
}
const FIELD_RE = [['plate', /ทะเบียน|plate/i], ['emp', /รหัส|emp/i], ['dept', /แผนก|dept/i], ['div', /ฝ่าย|div/i], ['zone', /สถานที่|โซน|zone|location/i], ['slot', /ช่อง|slot|หมายเลข/i], ['name', /ชื่อ|name/i]];
function mapHeader(row) { const map = {}; row.forEach((h, i) => { const t = String(h ?? '').trim(); if (!t) return; for (const [f, re] of FIELD_RE) if (map[f] == null && re.test(t)) { map[f] = i; break; } }); return map; }
function importRows(sheets) {
  const st = { ops: [], added: 0, updated: 0, newSlots: 0, skipped: [], sheets: [] };
  const perms = db.permanent.map(p => ({ ...p })), zones = new Map(db.zones.map(z => [z.id, { ...z, slots: [...z.slots] }])), changedZ = new Set();
  const wZone = txt => { const t = String(txt || '').trim().toLowerCase(); if (!t) return null; const zs = [...zones.values()]; return zs.find(z => z.name.toLowerCase() === t) || zs.find(z => t.includes(z.name.toLowerCase()) || z.name.toLowerCase().includes(t)) || null; };
  sheets.forEach(sh => {
    let hi = -1, map = null;
    for (let i = 0; i < Math.min(sh.rows.length, 15); i++) { const m = mapHeader(sh.rows[i] || []); if (m.name != null && m.plate != null && Object.keys(m).length >= 3) { hi = i; map = m; break; } }
    if (hi < 0) { st.sheets.push(`${sh.name}: ไม่พบแถวหัวตาราง (ต้องมีอย่างน้อย ชื่อ และ ทะเบียน)`); return; }
    let cnt = 0;
    for (let i = hi + 1; i < sh.rows.length; i++) {
      const r = sh.rows[i] || [], g = f => map[f] != null ? String(r[map[f]] ?? '').trim() : '';
      const name = g('name'), plate = g('plate'), emp = g('emp'), slot = g('slot'); if (!name && !plate && !slot) continue;
      const where = `${sh.name} แถว ${i + 1}`, z = (map.zone != null ? wZone(g('zone')) : null) || wZone(sh.name);
      if (!name || !plate) { st.skipped.push(`${where}: ไม่มีชื่อหรือทะเบียน`); continue; }
      if (!z) { st.skipped.push(`${where}: ไม่พบสถานที่ (${g('zone') || sh.name})`); continue; }
      if (!isPermZone(z)) { st.skipped.push(`${where}: ${z.name} ไม่รับช่องประจำ`); continue; }
      if (!slot) { st.skipped.push(`${where}: ไม่มีหมายเลขช่อง`); continue; }
      const ex = perms.find(p => emp ? normSlot(p.empId) === normSlot(emp) : normPlate(p.plate) === normPlate(plate));
      const clash = perms.find(p => p !== ex && p.active && p.zone === z.id && normSlot(p.slot) === normSlot(slot));
      if (clash) { st.skipped.push(`${where}: ช่อง ${slot} เป็นของ ${clash.name}`); continue; }
      if (!z.slots.some(x => normSlot(x) === normSlot(slot))) { z.slots.push(slot); st.newSlots++; changedZ.add(z.id); }
      const rec = { ...(ex || {}), id: ex ? ex.id : uid(), name, empId: emp, plate: fmtPlates(plate), dept: g('dept'), division: g('div'), zone: z.id, slot, active: ex ? ex.active : true };
      if (ex) { touch(rec, 'อัปเดตจากไฟล์นำเข้า'); perms[perms.indexOf(ex)] = rec; st.updated++; } else { stamp(rec, 'นำเข้าจากไฟล์'); perms.push(rec); st.added++; }
      st.ops.push({ kind: 'perm', rec }); cnt++;
    }
    st.sheets.push(`${sh.name}: อ่านได้ ${cnt} รายการ`);
  });
  changedZ.forEach(id => { const z = zones.get(id); z.capacity = z.slots.length; touch(z, 'เพิ่มหมายเลขช่องจากไฟล์นำเข้า'); st.ops.push({ kind: 'zone', rec: z }); });
  const seen = new Map(); st.ops.forEach(o => seen.set(o.rec.id, o)); st.ops = [...seen.values()];
  return st;
}
async function importFile(f) {
  try {
    let sheets; const ext = f.name.toLowerCase().split('.').pop();
    if (ext === 'csv') sheets = [{ name: f.name.replace(/\.csv$/i, ''), rows: parseCSV(await f.text()) }];
    else {
      let X; try { X = await loadXLSX(); } catch (e) { return info('อ่านไฟล์ Excel ไม่ได้', 'โหลดตัวอ่าน Excel ไม่สำเร็จ ตรวจอินเทอร์เน็ตแล้วลองใหม่ หรือบันทึกเป็น CSV UTF-8 แล้วนำเข้าแทน'); }
      const reg = S.dtab === 'reg', wb = X.read(await f.arrayBuffer(), { type: 'array' });   // วันที่เป็นเลขวันที่ของ Excel (ไม่เพี้ยนตามเขตเวลา)
      sheets = wb.SheetNames.map(n => ({ name: n, rows: X.utils.sheet_to_json(wb.Sheets[n], { header: 1, raw: reg, defval: '' }) }));
    }
    const st = S.dtab === 'reg' ? importReg(sheets) : importRows(sheets);
    const skip = st.skipped.length ? `<p style="margin-top:10px"><b>ข้าม ${st.skipped.length} แถว</b></p><ul class="muted" style="max-height:160px;overflow:auto">${st.skipped.slice(0, 40).map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : '';
    const body = `<ul class="muted">${st.sheets.map(x => `<li>${esc(x)}</li>`).join('')}</ul><p style="margin-top:10px">เพิ่มใหม่ <b>${st.added}</b> อัปเดต <b>${st.updated}</b>${st.newSlots ? ` เพิ่มหมายเลขช่องใหม่ <b>${st.newSlots}</b>` : ''}</p>${skip}`;
    if (!st.added && !st.updated) return openDialog({ title: 'ไม่มีข้อมูลที่นำเข้าได้', body, buttons: [{ label: 'ปิด', value: true, cls: 'pri' }] });
    if (!await openDialog({ title: 'ตรวจสอบก่อนนำเข้า', body, buttons: [{ label: 'ยกเลิก', value: false }, { label: 'นำเข้าข้อมูล', value: true, cls: 'pri' }] })) return;
    try { await writeOps(st.ops); } catch (e) { if (e && typeof e === 'object') e.stage = 'save'; throw e; }
    if (S.dtab !== 'reg') await rebuildLocks().catch(console.error);
    toast(`นำเข้าแล้ว เพิ่ม ${st.added} อัปเดต ${st.updated}`);
  } catch (err) {
    console.error(err);
    if (err && (err.code === 'permission-denied' || /permission|insufficient/i.test(err.message || ''))) return info('บันทึกไม่ได้', 'ไฟล์อ่านได้ปกติ แต่ระบบไม่อนุญาตให้บันทึก<br>ตรวจว่าเข้าด้วยบัญชีผู้ดูแลหรือสมาชิก และเผยแพร่ firestore.rules รุ่นล่าสุดใน Firebase แล้ว');
    if (err && err.stage === 'save') return info('บันทึกไม่ได้', 'ไฟล์อ่านได้ปกติ แต่บันทึกขึ้นระบบไม่สำเร็จ ตรวจอินเทอร์เน็ตแล้วลองใหม่');
    toast('อ่านไฟล์ไม่สำเร็จ ตรวจว่าเป็นไฟล์ .xlsx หรือ .csv');
  }
}

/* ---------- ตั้งค่า ---------- */
let userFilterFn = null;
function renderSet() {
  if (document.activeElement && $('setBody').contains(document.activeElement) && document.activeElement.matches('input')) return;   // ไม่ทับช่องที่กำลังพิมพ์
  const role = roleOf(user.email) || (isAdmin ? 'admin' : 'member');
  const me = `<div class="card"><h3>บัญชีของฉัน</h3><div class="me"><span class="mark sm">P</span><div><b>${esc(by())}</b><div class="muted">ชื่อผู้ใช้ ${esc(shortId(user.email))} <span class="pill">${ROLE_TXT[role]}</span></div></div></div>
    <form id="pwForm" class="grid2" style="margin-top:14px" autocomplete="off"><label class="f span2"><span>รหัสผ่านปัจจุบัน</span><input name="cur" type="password" autocomplete="current-password" required></label>
    <label class="f"><span>รหัสผ่านใหม่ (อย่างน้อย 8 ตัว)</span><input name="nw" type="password" minlength="8" autocomplete="new-password" required></label><label class="f"><span>ยืนยันรหัสผ่านใหม่</span><input name="nw2" type="password" minlength="8" autocomplete="new-password" required></label>
    <div class="span2 row-gap"><button class="btn sm" type="submit">เปลี่ยนรหัสผ่าน</button></div></form>
    <div class="row-gap" style="margin-top:14px">${fs ? '<button class="btn ghost" data-act="signout">ออกจากระบบ</button>' : '<button class="btn ghost" data-act="demo-reset">ล้างข้อมูลสาธิต</button>'}</div></div>`;
  if (isGuard) { $('setBody').innerHTML = `<div class="page-head"><h2>ตั้งค่า</h2></div><div class="set-grid">${me}</div>`; return; }
  const dis = isAdmin ? '' : 'disabled', tagTxt = (z, t) => slotsText(z.slots.filter(x => tagOf(z, x) === t));
  const zones = `<div class="card wide"><h3>สถานที่และผังช่องจอด</h3><p class="muted">หมายเลขช่องเขียนได้ เช่น 1-45 หรือ 1-10, 15, A1-A8 ช่อง VIP รับเฉพาะรถลูกค้า VIP แบบจองตามเวลา ช่องผู้บริหารเป็นช่องประจำ สถานที่ที่จอดอิสระรับรถชั่วคราวทั่วไป${isAdmin ? '' : ' (แก้ไขได้เฉพาะผู้ดูแลระบบ)'}</p>
    ${db.zones.map((z, i) => `<div class="zedit" data-zone="${esc(z.id)}"><div class="zf">
      <label>ชื่อสถานที่<input data-f="name" value="${esc(z.name)}" maxlength="60" ${isAdmin ? '' : 'disabled'}></label>
      ${z.free ? `<label>ความจุ (คัน) จอดอิสระ ไม่มีเลขช่อง<input data-f="cap" type="number" min="0" max="9999" value="${z.capacity}" ${isAdmin ? '' : 'disabled'}></label>` : `<label>หมายเลขช่อง<input data-f="slots" value="${esc(slotsText(z.slots))}" ${isAdmin ? '' : 'disabled'}></label>`}
      ${validLayout(z) ? `<label>ผัง<input value="ตามแบบฟอร์มตรวจเช็ค" disabled></label>` : `<label>ช่องต่อแถว<input data-f="per" type="number" min="2" max="40" value="${z.perRow}" ${dis}></label>`}</div>
      <div class="zf" style="margin-top:8px">${z.free ? '' : `<label>ช่องลูกค้า VIP<input data-f="vip" value="${esc(tagTxt(z, 'vip'))}" placeholder="เช่น 1-4" ${dis}></label><label>ช่องผู้บริหาร<input data-f="exec" value="${esc(tagTxt(z, 'exec'))}" placeholder="เช่น 5-6" ${dis}></label><label class="lblf">ช่องเฉพาะแผนก (ป้ายบอกว่าเป็นของแผนกไหน)<input data-f="lbl" value="${esc(labelsText(z))}" placeholder="เช่น 14-15=Survey ปลา; 16-17=PD" ${dis}></label>`}
      <label>คำอธิบายตำแหน่ง<input data-f="note" value="${esc(z.note || '')}" maxlength="80" placeholder="เช่น หลังอาคาร Pilot Plant" ${dis}></label>
      <label>ลิงก์ Google Maps<input data-f="map" value="${esc(z.mapUrl || '')}" placeholder="https://maps.app.goo.gl/..." ${dis}></label></div>
      <div class="zfoot"><span>${capOf(z)} ${z.free ? 'คัน จอดอิสระ รับรถชั่วคราว' : 'ช่อง'}${isPermZone(z) ? ' รับช่องประจำ' : ''} แก้ไขล่าสุด ${fmtTs(z.updatedAt)}</span>
      ${isAdmin && presetKey(z) ? `<button class="btn sm ${validLayout(z) ? 'ghost' : 'pri'}" data-act="apply-preset" data-id="${esc(z.id)}">${validLayout(z) ? 'ตั้งผังตามแบบฟอร์มใหม่' : 'ใช้ผังจริงตามแบบฟอร์มตรวจเช็ค'}</button>` : ''}
      ${isAdmin ? `<span class="row-gap"><button class="btn ghost sm" data-act="zone-up" data-id="${esc(z.id)}" ${i ? '' : 'disabled'} aria-label="เลื่อนขึ้น">▲</button><button class="btn ghost sm" data-act="hist" data-kind="zone" data-id="${esc(z.id)}">ประวัติ</button><button class="btn sm" data-act="save-zone" data-id="${esc(z.id)}">บันทึก</button><button class="btn ghost sm" data-act="del-zone" data-id="${esc(z.id)}" style="color:var(--stop)">ลบ</button></span>` : ''}</div></div>`).join('')}
    ${isAdmin ? `<form id="zoneAdd" class="zedit"><div class="zf"><label>ชื่อสถานที่ใหม่<input name="name" maxlength="60" required></label><label>หมายเลขช่อง (เว้นว่าง = จอดอิสระ)<input name="slots" placeholder="1-10"></label><label>ความจุถ้าจอดอิสระ<input name="cap" type="number" min="1" value="10"></label></div><div class="zfoot"><span></span><button class="btn pri sm">เพิ่มสถานที่</button></div></form>` : ''}</div>`;
  const own = isOwner(), uf = S.uf || { q: '', role: '', st: '' };
  const allIds = [...new Set([...access.admins, ...access.members, ...access.guards])].sort((x, y) => (['admins', 'members', 'guards'].indexOf(rawRole(x)) - ['admins', 'members', 'guards'].indexOf(rawRole(y))) || x.localeCompare(y));
  const RK = [['admins', 'ผู้ดูแลระบบ'], ['members', 'สมาชิก'], ['guards', 'ผู้ตรวจ (รปภ.)']];
  const urows = allIds.map(em => {
    const rk = rawRole(em), off = access.disabled.includes(em), lk = em === OWNER;
    const roleCell = own && !lk ? `<select data-role-for="${esc(em)}" aria-label="บทบาทของ ${esc(niceName(em))}">${RK.map(([k, t]) => `<option value="${k}" ${k === rk ? 'selected' : ''}>${t}</option>`).join('')}</select>` : `<span class="pill">${esc((RK.find(r => r[0] === rk) || [, '—'])[1])}${lk ? ' (หลัก)' : ''}</span>`;
    const stCell = own && !lk ? `<label class="sw" title="เปิด/ปิดการใช้งาน"><input type="checkbox" data-status-for="${esc(em)}" ${off ? '' : 'checked'}><span></span></label>` : `<span class="muted">${off ? 'ปิดใช้งาน' : 'ใช้งานอยู่'}</span>`;
    const acts = own && !lk ? `<span class="row-gap"><button class="link" data-act="force-pw" data-email="${esc(em)}">ให้ตั้งรหัสใหม่</button><button class="link danger" data-act="rm-member" data-email="${esc(em)}">นำออก</button></span>` : '';
    return `<tr data-q="${esc((niceName(em) + ' ' + em).toLowerCase())}" data-r="${rk}" data-s="${off ? 'off' : 'on'}"><td>${roleCell}</td><td><b>${esc(niceName(em))}</b></td><td class="sub" style="font-size:.9rem;color:var(--muted)">${esc(em.endsWith('@' + USER_DOMAIN) ? shortId(em) + ' (บัญชีในระบบ)' : em)}</td><td>${stCell}</td><td class="nw">${acts}</td></tr>`;
  }).join('');
  const members = `<div class="card wide members"><h3>จัดการผู้ใช้งาน (${allIds.length})</h3><p class="muted">ชื่อที่แสดงในระบบใช้ชื่อหน้าสุดของอีเมล เช่น paphatsara.srirawan@… แสดงเป็น Paphatsara${own ? '' : ' · การเพิ่ม/ลบ/เปลี่ยนบทบาทและกำหนดสิทธิ์ ทำได้เฉพาะผู้ดูแลหลัก'}</p>
    <div class="utools"><input id="uQ" type="search" placeholder="ค้นหา ชื่อ / อีเมล" value="${esc(uf.q)}" style="flex:1;min-width:160px"><select id="uRole"><option value="">ทุกบทบาท</option>${RK.map(([k, t]) => `<option value="${k}" ${uf.role === k ? 'selected' : ''}>${t}</option>`).join('')}</select><select id="uSt"><option value="">ทุกสถานะ</option><option value="on" ${uf.st === 'on' ? 'selected' : ''}>ใช้งานอยู่</option><option value="off" ${uf.st === 'off' ? 'selected' : ''}>ปิดใช้งาน</option></select>${own ? '<button class="btn pri sm" data-act="toggle-add-user">+ เพิ่มผู้ใช้งาน</button>' : ''}</div>
    ${own ? `<form id="memberAdd" class="grid2" ${S.uAdd ? '' : 'hidden'} style="margin-bottom:14px"><label class="f"><span>ชื่อผู้ใช้หรืออีเมล</span><input name="uid" required maxlength="80" pattern="[A-Za-z0-9._@\\-]+" placeholder="เช่น somchai.s@thaiunion.com หรือ guard" autocapitalize="none"></label>
      <label class="f"><span>บทบาท</span><select name="role"><option value="members">สมาชิก (คนในแผนก)</option><option value="guards">ผู้ตรวจ (รปภ.) — ใช้กับบัญชี รปภ. กลาง</option><option value="admins">ผู้ดูแลระบบ</option></select></label>
      <label class="f span2"><span>รหัสผ่านเริ่มต้น (ผู้ใช้ต้องเปลี่ยนเองตอนเข้าครั้งแรก) เว้นว่างถ้าจะสร้างบัญชีเองใน Firebase</span><input name="pw" type="text" minlength="8" maxlength="128" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="อย่างน้อย 8 ตัว"></label>
      <p class="muted span2" style="margin:0">บัญชี รปภ. กลาง: ใส่ชื่อผู้ใช้สั้นๆ เช่น <b>guard</b> (ไม่ต้องใช้อีเมลบริษัท) เลือกบทบาท "ผู้ตรวจ" รปภ. ทุกคนใช้บัญชีนี้ร่วมกัน แต่ต้องใส่ชื่อตัวเองทุกครั้งที่จองหรือตรวจเช็ค</p>
      <div class="f span2" style="justify-content:flex-end"><button class="btn pri">เพิ่มผู้ใช้</button></div></form>` : ''}
    <div class="table-wrap" style="overflow-x:auto"><table class="tbl" id="uTbl"><thead><tr><th>บทบาท</th><th>ชื่อที่แสดง</th><th>อีเมล / ชื่อผู้ใช้</th><th>สถานะ</th><th></th></tr></thead><tbody>${urows || '<tr><td colspan="5" class="muted">ยังไม่มีผู้ใช้</td></tr>'}</tbody></table></div><p class="muted" id="uNone" hidden style="margin-top:8px">ไม่พบผู้ใช้ตามตัวกรอง</p></div>`;
  const grp = [...new Set(FEATURES.map(f => f.g))];
  const permCard = own ? `<div class="card wide"><h3>กำหนดสิทธิ์การใช้งาน</h3><p class="muted">เฉพาะผู้ดูแลหลักแก้ได้ ผู้ดูแลระบบมีสิทธิ์ครบทุกข้อ ช่องสีเทาคือสิทธิ์ที่ รปภ. ใช้ไม่ได้ตามการออกแบบ สิทธิ์นี้ควบคุมที่หน้าเว็บของระบบ</p>
    <div class="table-wrap" style="overflow-x:auto"><table class="tbl" id="permTbl"><thead><tr><th>ฟีเจอร์</th><th style="text-align:center">ผู้ดูแลระบบ</th><th style="text-align:center">สมาชิก</th><th style="text-align:center">ผู้ตรวจ (รปภ.)</th></tr></thead><tbody>
    ${grp.map(g => `<tr><td colspan="4" style="background:var(--paper2);font-weight:600;color:var(--muted)">${esc(g)}</td></tr>` + FEATURES.filter(f => f.g === g).map(f => {
      const mv = (perms.member || {})[f.k], gv = (perms.guard || {})[f.k];
      return `<tr><td>${esc(f.t)}</td><td style="text-align:center"><input type="checkbox" checked disabled aria-label="ผู้ดูแลระบบ"></td><td style="text-align:center"><input type="checkbox" data-perm="member" data-k="${f.k}" ${(mv === undefined ? f.m : mv) ? 'checked' : ''}></td><td style="text-align:center"><input type="checkbox" data-perm="guard" data-k="${f.k}" ${f.gOK ? ((gv === undefined ? f.gd : gv) ? 'checked' : '') : 'disabled'}></td></tr>`;
    }).join('')).join('')}
    <tr><td colspan="4" style="background:var(--paper2);font-weight:600;color:var(--muted)">ผู้ใช้และสิทธิ์</td></tr>
    <tr><td>เพิ่ม/ลบผู้ใช้ เปลี่ยนบทบาท เปิด-ปิดบัญชี กำหนดสิทธิ์</td><td colspan="3" style="text-align:center" class="muted">เฉพาะผู้ดูแลหลัก (${esc(niceName(OWNER))})</td></tr>
    </tbody></table></div><div class="row-gap" style="margin-top:12px"><button class="btn pri" data-act="save-perms">บันทึกสิทธิ์</button><button class="btn ghost" data-act="reset-perms">คืนค่าเริ่มต้น</button></div></div>` : '';
  const backup = `<div class="card"><h3>สำรองข้อมูล</h3><p class="muted">ดาวน์โหลดไฟล์สำรองเก็บไว้เป็นระยะ ไฟล์มีข้อมูลส่วนบุคคลของพนักงาน เก็บในที่ปลอดภัย</p>
    <div class="row-gap"><button class="btn" data-act="backup">ดาวน์โหลดไฟล์สำรอง</button>${isAdmin ? '<button class="btn ghost" data-act="restore">กู้คืนจากไฟล์สำรอง</button><button class="btn ghost" data-act="relock">ตรวจดัชนีกันจองชน</button>' : ''}</div></div>`;
  const trash = db.trash.slice().sort((a, b) => b.deletedAt - a.deletedAt);
  const TT = { perm: 'ช่องประจำ', temp: 'จองชั่วคราว', zone: 'สถานที่', reg: 'ทะเบียนรถ' };
  const tr = `<div class="card wide"><h3>ถังขยะ (${trash.length})</h3><p class="muted">รายการที่ลบเก็บไว้ 30 วัน กู้คืนได้ตลอด ครบกำหนดแล้วระบบลบถาวรเอง</p>
    ${trash.length ? `<div class="table-wrap"><table class="tbl"><thead><tr><th>ประเภท</th><th>รายการ</th><th>ลบเมื่อ</th><th>ลบถาวรใน</th><th></th></tr></thead><tbody>${trash.map(x => {
      const it = x.item || {}, left = Math.max(0, Math.ceil((x.deletedAt + TRASH_MS - Date.now()) / 864e5));
      return `<tr><td>${TT[x.type] || x.type}</td><td><b>${esc(it.name)}</b><div class="sub">${esc(it.plate || '')} ${esc(x.zoneName || '')} ${it.slot ? 'ช่อง ' + esc(it.slot) : ''} ${it.date ? fmtRange(it) : ''}</div></td><td class="nw sub">${fmtTs(x.deletedAt)}<br>${esc(x.deletedBy || '')}</td><td class="nw">${left} วัน</td>
        <td class="nw"><button class="link" data-act="restore-trash" data-id="${esc(x.id)}">กู้คืน</button>${isAdmin ? `<button class="link danger" data-act="purge" data-id="${esc(x.id)}">ลบถาวร</button>` : ''}</td></tr>`;
    }).join('')}</tbody></table></div>` : '<p class="muted">ถังขยะว่าง</p>'}</div>`;
  $('setBody').innerHTML = `<div class="page-head"><h2>ตั้งค่า</h2></div><div class="set-grid">${me}${members}${permCard}${zones}${backup}${tr}</div>`;
  if (userFilterFn) userFilterFn();
}

/* ================= การกระทำ ================= */
const GUARD_DENY = new Set(['rate-xlsx', 'per-xlsx', 'perm-here', 'new-perm-or-temp', 'edit-perm', 'del-temp', 'del-perm', 'toggle-perm', 'import', 'restore', 'restore-trash', 'purge', 'save-zone', 'del-zone', 'zone-up', 'apply-preset', 'seed-zones', 'relock', 'rm-member', 'force-pw', 'backup', 'export-data', 'export-sum', 'hist', 'ct-csv', 'ct-xlsx', 'ct-del']);
async function act(b) {
  const a = b.dataset.act, id = b.dataset.id;
  if (['rm-member', 'force-pw', 'toggle-add-user', 'save-perms', 'reset-perms'].includes(a) && !isOwner()) return toast('เฉพาะผู้ดูแลหลักเท่านั้น');
  if (!isAdmin) {
    if (isGuard && GUARD_DENY.has(a) && !ACT_NEED[a]) return toast('บัญชีผู้ตรวจทำรายการนี้ไม่ได้');
    if (ACT_NEED[a] && !can(ACT_NEED[a])) return toast('ไม่มีสิทธิ์ทำรายการนี้ ติดต่อผู้ดูแลหลัก');
    if (a === 'new-perm-or-temp' && !can('temp.add') && !can('perm.manage')) return toast('ไม่มีสิทธิ์ทำรายการนี้ ติดต่อผู้ดูแลหลัก');
    if (a === 'del-temp' && !isGuard && !canEditTemp(db.temp.find(x => x.id === id))) return toast('ไม่มีสิทธิ์ลบรายการนี้');
  }
  if ((a === 'edit-temp' || a === 'cancel-temp') && !isAdmin && !canEditTemp(db.temp.find(x => x.id === id))) return toast('แก้หรือยกเลิกได้เฉพาะรายการที่คุณเพิ่มเอง');
  if (a.startsWith('q-') && !isAdmin) return toast('เฉพาะผู้ดูแลระบบเท่านั้น');
  const z = getZone(S.zone);
  switch (a) {
    case 'bell': nfOpen = !nfOpen; return renderNotifs();
    case 'nf-go': nfOpen = false; renderNotifs(); return gotoRec('temp', id);
    case 'ct-save': return saveCount();
    case 'ct-range': S.ctRange = +id || 30; return renderLoft();
    case 'ct-group': S.ctGroup = id; return renderLoft();
    case 'ct-edit': { const [d, k] = String(id).split('|'); S.ctDate = d; S.ctShift = k; renderLoft(); const nx = $('ctN'); if (nx) { nx.focus(); nx.select(); } return; }
    case 'ct-del': { if (!isAdmin) return toast('เฉพาะผู้ดูแลระบบเท่านั้น'); const z0 = loftZone(), l = db.counts.filter(c => c.date === id && (!z0 || c.zone === z0.id)); if (!l.length || !await askConfirm(`ลบจำนวนรถของวันที่ <b>${esc(fmtDate(id))}</b> (เช้า/บ่าย)?`, 'ลบ', true)) return; await writeOps(l.map(c => ({ del: c.id }))).catch(() => {}); return toast('ลบแล้ว'); }
    case 'ct-csv': return exportCountCsv();
    case 'ct-xlsx': return exportCountXlsx();
    case 'q-open': S.tab = 'data'; S.dtab = 'queue'; saveUi(); renderAll(); return window.scrollTo({ top: 0 });
    case 'q-drill': { const t = b.dataset.t, v = b.dataset.v, slotT = t === 'vac' || t === 'zvac', cur = slotT ? S.qDrill : S.qF, same = cur && cur.t === t && String(cur.v) === v; S.qDrill = null; S.qF = null; if (!same) { if (slotT) S.qDrill = { t, v }; else S.qF = { t, v }; } renderData(); const el = $(slotT ? 'qDrill' : 'dTable'); if (!same && el) el.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); return; }
    case 'q-drill-x': S.qDrill = null; return renderData();
    case 'q-f-x': S.qF = null; return renderData();
    case 'q-card': { const f = b.dataset.f; S.qDrill = null; if (f === 'vac') { S.qF = null; S.qView = 'list'; return renderData(); } S.qF = S.qF && S.qF.t === 'card' && S.qF.v === f ? null : { t: 'card', v: f }; $('dStatus').value = ''; renderData(); return; }
    case 'q-view': S.qView = id === 'dash' ? 'dash' : 'list'; S.qDrill = null; return renderData();
    case 'q-add': return editQueue();
    case 'q-edit': return editQueue(id);
    case 'q-up': case 'q-down': { const w = qWait(), i = w.findIndex(x => x.id === id); if (i < 0) return; return qMoveTo(id, a === 'q-up' ? i - 1 : i + 1); }
    case 'q-confirm': return confirmQueue(id);
    case 'q-notify': try { localStorage.setItem('q_notify', String(+id)); } catch (e) {} return renderAll();
    case 'q-unreserve': { const e = db.queue.find(x => x.id === id); if (!e || !await askConfirm(`ยกเลิกการจองช่องของ <b>${esc(e.name)}</b>? จะกลับไปรอคิวตามลำดับเดิม`, 'ยกเลิกการจอง', true)) return; const r = { ...e }; delete r.assign; touch(r, 'ยกเลิกการจองช่อง กลับเข้าคิว'); await put('queue', r).catch(() => {}); return toast('กลับเข้าคิวแล้ว'); }
    case 'stage-bg': if (!S.sel) return; S.sel = null; return keepScroll(renderMap);
    case 'p-close': S.sel = null; return keepScroll(renderMap);
    case 'sel-slot': return selPick({ zone: S.zone, slot: b.dataset.slot });
    case 'sel-open': return selPick({ zone: S.zone, idx: +b.dataset.idx });
    case 'sel-perm': return selPick({ perm: id });
    case 'sel-temp': { const t = db.temp.find(x => x.id === id); if (t && (t.zone !== S.zone || !onDay(t, S.vDate) || !overlap(t.from, t.to, S.vFrom, S.vTo))) { S.zone = t.zone; S.vDate = focusDate(t); S.vFrom = t.from; S.vTo = t.to; S.follow = false; } S.sel = { temp: id }; if (S.tab !== 'map') return showTab('map'); renderMap(); return peekPanel(); }
    case 'goto-perm': return gotoRec('perm', id);
    case 'goto-temp': return gotoRec('temp', id);
    case 'book-here': if (S.vTo <= S.vFrom) return toast('ตั้งเวลาออกให้หลังเวลาเข้าก่อน'); return openSheet({ type: 'temp', zone: S.zone, slot: z && !z.free ? S.sel.slot : '', date: S.vDate, from: S.vFrom, to: S.vTo });
    case 'apply-preset': return applyPreset(id);
    case 'ck-sel': S.cSlot = b.dataset.slot; renderCheck(); if (window.innerWidth <= 1100) $('cPanel').scrollIntoView({ block: 'nearest', behavior: 'smooth' }); return;
    case 'ck-img': ckImage(); return;
    case 'ck-next': { const z2 = getZone(S.cZone); S.cSlot = z2 && nextUnchecked(z2, S.cSlot); renderCheck(); if (S.cSlot && window.innerWidth <= 1100) $('cPanel').scrollIntoView({ block: 'nearest', behavior: 'smooth' }); return; }
    case 'ck-set': {
      const sl = b.dataset.slot, r = b.dataset.r, z2 = getZone(S.cZone);
      if (!await saveCheck(sl, { r })) return renderCheck();
      if (r === 'wrong') { S.cSlot = sl; renderCheck(); const f = document.querySelector('#ckForm [name=seen]'); if (f) f.focus(); return; }
      if (b.dataset.adv) { S.cSlot = nextUnchecked(z2, sl); if (!S.cSlot) toast('ตรวจครบทุกช่องแล้ว'); }
      return renderCheck();
    }
    case 'ck-clear': await saveCheck(b.dataset.slot, null); return renderCheck();
    case 'ck-export': return exportCheck();
    case 'ck-who': { await askInspector(true); return renderCheck(); }
    case 'ck-print': return window.print();
    case 'ck-open': { const c = db.checks.find(x => x.id === id); if (c) { S.cZone = c.zone; S.cDate = c.date; S.cShift = ckShiftOf(c); S.cSlot = null; showTab('chk'); } return; }
    case 'perm-here': return openSheet({ type: 'perm', zone: S.zone, slot: S.sel.slot });
    case 'new-temp': return openSheet({ type: 'temp', zone: S.tab === 'today' && S.tZone ? S.tZone : undefined, date: S.tab === 'today' ? S.tDate : S.vDate, from: S.tab === 'today' ? '08:00' : S.vFrom, to: S.tab === 'today' ? '17:00' : S.vTo });
    case 'new-perm-or-temp': if (S.dtab === 'queue') return editQueue(); if (S.dtab === 'reg') return editReg(); if (S.dtab === 'chk') { S.cDate = today(); S.cSlot = null; return showTab('chk'); } return S.dtab === 'perm' ? openSheet({ type: 'perm' }) : openSheet({ type: 'temp', date: today(), from: '08:00', to: '17:00' });
    case 'close-sheet': return closeSheet();
    case 'dpick': { const d0 = $('bDate').value || today(); $('bDateTo').value = b.dataset.d === '0' ? '' : dpickTo(b, d0); if (b.dataset.d === '0') { sheetWd = []; sheetNth = 0; } return refreshSheetSlots(); }
    case 'wpick': { const w = +b.dataset.w; sheetWd = sheetWd.includes(w) ? sheetWd.filter(x => x !== w) : sheetWd.concat(w); return refreshSheetSlots(); }
    case 'bmode': { sheetMode = b.dataset.m; if (sheetMode === 'pick' && !sheetDates.length) calMonth = ($('bDate').value || today()).slice(0, 7); return refreshSheetSlots(); }
    case 'cal-nav': { const [y, m] = calMonth.split('-').map(Number), dt = new Date(Date.UTC(y, m - 1 + (+b.dataset.n), 1)); calMonth = dt.toISOString().slice(0, 7); return renderCal(); }
    case 'cal-day': { const d = b.dataset.d; sheetDates = sheetDates.includes(d) ? sheetDates.filter(x => x !== d) : sheetDates.concat(d); return refreshSheetSlots(); }
    case 'wclear': { sheetWd = []; sheetNth = 0; return refreshSheetSlots(); }
    case 'copy-today': { const txt = todayText(); try { await navigator.clipboard.writeText(txt); toast('คัดลอกแล้ว วางใน LINE ส่ง รปภ. ได้เลย'); } catch (e) { openDialog({ title: 'คัดลอกข้อความ', body: `<textarea readonly style="width:100%;min-height:240px;font:inherit">${esc(txt)}</textarea>`, buttons: [{ label: 'ปิด', value: true, cls: 'pri' }] }); } return; }
    case 'tpick': {   // เลือกช่วงเวลาที่ขอใช้แบบเร็ว
      let f = b.dataset.f, t = b.dataset.t;
      if (f === 'now') { const n = Math.ceil(hm2m(nowHM()) / 15) * 15; f = m2hm(n); t = m2hm(Math.min(1439, n + 120)); if ($('bDate').value !== today()) $('bDate').value = today(); }
      $('bFrom').value = f; $('bTo').value = t; refreshSheetSlots(); return;
    }
    case 'edit-perm': { const r = db.permanent.find(x => x.id === id); if (r) openSheet({ type: 'perm', edit: r }); return; }
    case 'edit-temp': { const r = db.temp.find(x => x.id === id); if (r) openSheet({ type: 'temp', edit: r }); return; }
    case 'cancel-temp': {
      const t = db.temp.find(x => x.id === id); if (!t) return;
      if (!await askConfirm(`ยกเลิกการจองของ <b>${esc(t.name)}</b> ทะเบียน ${esc(t.plate)} วันที่ ${fmtRange(t)}?`, 'ยกเลิกการจอง', true)) return;
      const r = { ...db.temp.find(x => x.id === id), cancelled: true }; touch(r, 'ยกเลิกการจอง');
      await put('temp', r).catch(() => {}); dropLock(lockOf(r), r.id); if (S.sel && S.sel.temp === id) S.sel = null; return toast('ยกเลิกการจองแล้ว');
    }
    case 'del-temp': case 'del-perm': {
      const perm = a === 'del-perm', r = (perm ? db.permanent : db.temp).find(x => x.id === id); if (!r) return;
      if (!await askConfirm(`ย้าย <b>${esc(r.name)}</b> (${esc(r.plate)}) ไปถังขยะ? กู้คืนได้ภายใน 30 วัน`, 'ย้ายไปถังขยะ', true, 'ลบรายการ')) return;
      const tr = { id: uid(), type: perm ? 'perm' : 'temp', item: JSON.parse(JSON.stringify(r)), deletedAt: Date.now(), deletedBy: by(), zoneName: zoneName(r.zone) };
      await writeOps([{ kind: 'trash', rec: tr }, { del: r.id }]).catch(() => {});
      dropLock(perm ? lockP(r.zone) : lockOf(r), r.id); S.sel = null; return toast('ย้ายไปถังขยะแล้ว');
    }
    case 'toggle-perm': {
      const p = db.permanent.find(x => x.id === id); if (!p) return;
      if (p.active && !await askConfirm(`คืนช่อง ${esc(p.slot)} ของ <b>${esc(p.name)}</b> (ลาออก ย้าย หรือเกษียณ)? ข้อมูลยังเก็บไว้ ใช้งานอีกครั้งได้ภายหลัง`, 'คืนช่อง', false)) return;
      const r = { ...p, active: !p.active }; if (r.active && r.endDate && r.endDate < today()) delete r.endDate; if (!r.active) delete r.move; touch(r, r.active ? 'กลับมาใช้ช่องประจำ' : 'คืนช่องประจำ');
      try { await savePerm(r, p); toast(r.active ? 'ใช้งานช่องประจำอีกครั้งแล้ว' : 'คืนช่องแล้ว'); } catch (e) { toast(e.message || 'บันทึกไม่สำเร็จ'); }
      return;
    }
    case 'hist': {
      const list = b.dataset.kind === 'perm' ? db.permanent : b.dataset.kind === 'temp' ? db.temp : db.zones, r = list.find(x => x.id === id); if (!r) return;
      const rows = (r.log || []).slice().reverse().map(l => `<li style="display:flex;justify-content:space-between;gap:12px;padding:6px 0;border-bottom:1px solid var(--line)"><span>${esc(l.a)}${l.by ? `<br><span class="muted" style="font-size:.85em">${esc(l.by)}</span>` : ''}</span><span class="muted" style="white-space:nowrap">${fmtTs(l.at)}</span></li>`).join('') || '<li class="muted">ยังไม่มีประวัติ</li>';
      return openDialog({ title: 'ประวัติ: ' + r.name, body: `<ul style="list-style:none;padding:0;margin:0">${rows}</ul>`, buttons: [{ label: 'ปิด', value: true, cls: 'pri' }] });
    }
    case 'seed-zones': return seedZones();
    case 'export-data': return exportData();
    case 'export-form': return exportFormXlsx();
    case 'export-notice': return exportNotices();
    case 'notice': { const r = b.dataset.kind === 'queue' ? db.queue.find(x => x.id === id) : db.permanent.find(x => x.id === id); return r && (b.dataset.kind === 'queue' ? r.assign : true) ? showNotice(b.dataset.kind === 'queue' ? noticeOfQueue(r) : noticeOfPerm(r)) : undefined; }
    case 'reg-edit': return editReg(id);
    case 'reg-filter': $('dStatus').value = b.dataset.f; return renderData();
    case 'reg-del': {
      const r = db.reg.find(x => x.id === id); if (!r) return;
      if (!await askConfirm(`ย้ายทะเบียน <b>${esc(r.plate)}</b> (${esc(r.name)}) ไปถังขยะ? กู้คืนได้ภายใน 30 วัน`, 'ย้ายไปถังขยะ', true, 'ลบทะเบียนรถ')) return;
      await writeOps([{ kind: 'trash', rec: { id: uid(), type: 'reg', item: JSON.parse(JSON.stringify(r)), deletedAt: Date.now(), deletedBy: by(), zoneName: zoneName(r.zone) } }, { del: r.id }]).catch(() => {});
      return toast('ย้ายไปถังขยะแล้ว');
    }
    case 'export-sum': return exportSum();
    case 'rate-xlsx': return exportRateXlsx();
    case 'stab': S.stab = b.dataset.s; return renderSum();
    case 'per-mode': perState().mode = b.dataset.m; return renderPeriod();
    case 'per-nav': { const P = perState(); P.a = perShift(P.mode, perRange(P.mode, P.a)[0], +b.dataset.n); return renderPeriod(); }
    case 'per-now': perState().a = today(); return renderPeriod();
    case 'per-view': perState().view = b.dataset.v; return renderPeriod();
    case 'per-xlsx': return exportPeriodXlsx();
    case 'import': return $('importFile').click();
    case 'backup': return download(`ที่จอดรถ-สำรอง-${today()}.json`, JSON.stringify({ app: 'parking', at: Date.now(), zones: db.zones, permanent: db.permanent, temp: db.temp, trash: db.trash, reg: db.reg, checks: db.checks, queue: db.queue, counts: db.counts }, null, 2), 'application/json');
    case 'restore': return $('restoreFile').click();
    case 'relock': try { await rebuildLocks(); toast('ตรวจและสร้างดัชนีใหม่แล้ว'); } catch (e) { writeErr(e); } return;
    case 'restore-trash': return restoreTrash(id);
    case 'purge': { if (await askConfirm('ลบรายการนี้ถาวร? กู้คืนไม่ได้อีก', 'ลบถาวร', true)) writeOps([{ del: id }]).catch(() => {}); return; }
    case 'save-zone': return saveZone(b);
    case 'del-zone': return delZone(id);
    case 'zone-up': { const i = db.zones.findIndex(x => x.id === id); if (i < 1) return; const zs = db.zones.slice(); [zs[i - 1], zs[i]] = [zs[i], zs[i - 1]]; return writeOps(zs.map((x, k) => ({ kind: 'zone', rec: { ...x, ord: k } }))).catch(() => {}); }
    case 'toggle-add-user': S.uAdd = !S.uAdd; return renderSet();
    case 'save-perms': return savePerms(false);
    case 'reset-perms': if (await askConfirm('คืนค่าสิทธิ์ทุกข้อเป็นค่าเริ่มต้น?', 'คืนค่า')) savePerms(true); return;
    case 'export-moves': return exportMoves();
    case 'rm-member': return setMember(b.dataset.email, null);
    case 'force-pw': return forcePw(toLogin(b.dataset.email));
    case 'signout': return auth.signOut();
    case 'demo-reset': if (await askConfirm('ล้างข้อมูลสาธิตและเริ่มใหม่?', 'ล้างข้อมูล', true)) { localStorage.removeItem(DEMO_KEY); location.reload(); } return;
    case 'signin': return;
    case 'reload': return location.reload();
  }
}
function defaultZones() {
  const Z = (id, key, ord) => { const P = PRESETS[key](); return stamp({ id, name: P.name, slots: P.slots, capacity: P.slots.length, tags: P.tags, layout: P.layout, note: P.note, allowPerm: true, perRow: 12, ord }, 'สร้างสถานที่'); };
  const F = (id, name, cap, ord, note) => stamp({ id, name, slots: [], free: true, capacity: cap, perRow: 8, ord, note }, 'สร้างสถานที่');
  return [Z('z-pilot-plant', 'pilot', 0), Z('z-wastewater', 'waste', 1), F('z-front-2-2', 'หน้าตึก 2.2', 15, 2, 'หน้าอาคารผลิต 2.2'), F('z-power-plant', 'โรงไฟฟ้า', 20, 3, 'นอกรั้วโรงงาน ฝั่งตรงข้ามถนนสาธารณประโยชน์')];
}
async function seedZones() {
  await writeOps(defaultZones().map(rec => ({ kind: 'zone', rec }))).catch(() => {});
  toast('สร้างสถานที่เริ่มต้นแล้ว แก้ความจุและรายละเอียดได้ที่ตั้งค่า');
}
/* ใช้ผังจริงตามแบบฟอร์มตรวจเช็ค (PILOT PLANT 45 ช่อง / บ่อบำบัด 17 ช่อง) เลขช่องตรงกับฟอร์มเดิม */
async function applyPreset(zid) {
  const z = getZone(zid), key = z && presetKey(z); if (!key) return;
  const P = PRESETS[key](), num = s => /^\d+$/.test(String(s)) ? +s : NaN;
  const recs = db.permanent.filter(p => p.zone === zid).concat(db.temp.filter(t => t.zone === zid && t.slot && isLive(t)));
  const canShift = false;   // เลขช่องตรงกับฟอร์มเดิม ไม่ต้องเลื่อน
  const shifted = (r, sh) => sh && num(r.slot) >= 27 ? String(num(r.slot) + 1) : String(r.slot || '');
  const problems = sh => {
    const keep = new Set(P.slots.map(normSlot)), out = [];
    db.permanent.filter(p => p.zone === zid && p.active).forEach(p => { const n = normSlot(shifted(p, sh)); if (!keep.has(n)) out.push(`${p.name}: ช่อง ${shifted(p, sh)} ไม่มีในผังใหม่`); else if (P.tags[n] === 'vip') out.push(`${p.name}: ช่อง ${shifted(p, sh)} จะเป็นช่องลูกค้า VIP`); });
    return out;
  };
  const tagLine = Object.keys(P.tags).length ? `<li>ช่อง ${slotsText(P.slots.filter(x => P.tags[x] === 'vip'))} เป็นช่องลูกค้า VIP (จองตามเวลา) ช่อง ${slotsText(P.slots.filter(x => P.tags[x] === 'exec'))} เป็นช่องผู้บริหาร</li>` : '';
  const body = `<p>ตั้งผัง <b>${esc(z.name)}</b> ตามแบบฟอร์มตรวจเช็ครถประจำวัน</p><ul><li>${P.slots.length} ช่อง (${slotsText(P.slots)}) วางตำแหน่งตามแบบฟอร์ม</li>${tagLine}</ul>
    ${canShift ? `<p style="margin-top:8px">แบบฟอร์มเดิมพิมพ์เลข 26 ซ้ำ เลขช่องจริงตั้งแต่ 27 จึงเลื่อนขึ้น 1 (เดิม 45 ช่อง เป็น 46 ช่อง) ต้องการเลื่อนเลขช่องของรายการเดิมที่ใช้ช่อง 27–45 ไปด้วยไหม</p>` : ''}`;
  const buttons = canShift ? [{ label: 'ยกเลิก', value: false }, { label: 'ใช้ผัง ไม่เลื่อนเลขเดิม', value: 'keep' }, { label: 'ใช้ผังและเลื่อนเลข 27–45 เป็น 28–46', value: 'shift', cls: 'pri' }]
    : [{ label: 'ยกเลิก', value: false }, { label: 'ใช้ผังนี้', value: 'keep', cls: 'pri' }];
  const ans = await openDialog({ title: 'ใช้ผังจริง', body, buttons }); if (!ans) return;
  const sh = ans === 'shift', bad = problems(sh);
  if (bad.length) return openDialog({ title: 'ยังใช้ผังนี้ไม่ได้', body: `<p>ย้ายหรือคืนช่องของรายการเหล่านี้ก่อน</p><ul>${bad.slice(0, 20).map(x => `<li>${esc(x)}</li>`).join('')}</ul>`, buttons: [{ label: 'ปิด', value: true, cls: 'pri' }] });
  const zr = { ...z, slots: P.slots, capacity: P.slots.length, tags: P.tags, layout: P.layout, note: z.note || P.note, allowPerm: true, ord: db.zones.indexOf(z) };
  touch(zr, 'ใช้ผังจริงตามแบบฟอร์มตรวจเช็ค');
  const ops = [{ kind: 'zone', rec: zr }];
  if (sh) {
    db.permanent.filter(p => p.zone === zid && num(p.slot) >= 27).forEach(p => { const r = { ...p, slot: shifted(p, true) }; touch(r, `เลื่อนเลขช่อง ${p.slot} เป็น ${r.slot} ตามผังใหม่`); ops.push({ kind: 'perm', rec: r }); });
    db.temp.filter(t => t.zone === zid && num(t.slot) >= 27).forEach(t => { const r = { ...t, slot: shifted(t, true) }; touch(r, `เลื่อนเลขช่อง ${t.slot} เป็น ${r.slot} ตามผังใหม่`); ops.push({ kind: 'temp', rec: r }); });
  }
  await writeOps(ops).catch(() => {}); await rebuildLocks().catch(console.error);
  toast(`ใช้ผังจริงของ ${z.name} แล้ว${sh ? ` เลื่อนเลขช่อง ${ops.length - 1} รายการ` : ''}`);
}
async function saveZone(b) {
  const row = b.closest('[data-zone]'), z = getZone(b.dataset.id); if (!z) return;
  const name = row.querySelector('[data-f=name]').value.trim(), per = Math.max(2, Math.min(40, parseInt((row.querySelector('[data-f=per]') || {}).value, 10) || z.perRow));
  if (!name) return toast('ชื่อสถานที่ต้องไม่ว่าง');
  if (db.zones.some(o => o.id !== z.id && o.name.toLowerCase() === name.toLowerCase())) return toast('มีสถานที่ชื่อนี้อยู่แล้ว');
  const r = { ...z, name, perRow: per, allowPerm: isPermZone(z) };
  const mapV = row.querySelector('[data-f=map]').value.trim(); if (mapV && !safeUrl(mapV)) return toast('ลิงก์ต้องเป็นลิงก์ Google Maps (https://maps.app.goo.gl/... หรือ https://www.google.com/maps/...)');
  r.mapUrl = mapV; r.note = row.querySelector('[data-f=note]').value.trim();
  if (z.free) { const n = parseInt(row.querySelector('[data-f=cap]').value, 10); if (!(n >= 0 && n <= 9999)) return toast('ความจุต้องเป็นตัวเลข 0-9999'); r.capacity = n; }
  else {
    const slots = parseSlots(row.querySelector('[data-f=slots]').value); if (!slots.length) return toast('ใส่หมายเลขช่องอย่างน้อย 1 ช่อง');
    const keep = new Set(slots.map(normSlot));
    const hp = db.permanent.find(p => p.active && p.zone === z.id && !keep.has(normSlot(p.slot))); if (hp) return toast(`เอาช่อง ${hp.slot} ออกไม่ได้ เป็นช่องประจำของ ${hp.name}`);
    const ht = db.temp.find(t => t.zone === z.id && t.slot && isLive(t) && !keep.has(normSlot(t.slot))); if (ht) return toast(`เอาช่อง ${ht.slot} ออกไม่ได้ มีจองของ ${ht.name}`);
    const tags = {}, has = new Set(slots.map(normSlot));
    parseSlots(row.querySelector('[data-f=vip]').value).forEach(x => { if (has.has(normSlot(x))) tags[normSlot(x)] = 'vip'; });
    parseSlots(row.querySelector('[data-f=exec]').value).forEach(x => { if (has.has(normSlot(x)) && !tags[normSlot(x)]) tags[normSlot(x)] = 'exec'; });
    const pv = db.permanent.find(p => p.active && p.zone === z.id && tags[normSlot(p.slot)] === 'vip'); if (pv) return toast(`ตั้งช่อง ${pv.slot} เป็น VIP ไม่ได้ เป็นช่องประจำของ ${pv.name} ย้ายก่อน`);
    const labels = {};
    (row.querySelector('[data-f=lbl]').value || '').split(/[;\n]+/).forEach(part => { const m = part.match(/^\s*([^=]+?)\s*=\s*(.+?)\s*$/); if (!m) return; parseSlots(m[1]).forEach(x => { if (has.has(normSlot(x))) labels[normSlot(x)] = m[2].slice(0, 24); }); });
    r.slots = slots; r.capacity = slots.length; r.tags = tags; r.labels = labels;
  }
  r.ord = db.zones.indexOf(z); touch(r, 'แก้ไขสถานที่/ผัง');
  await put('zone', r).catch(() => {}); toast('บันทึกสถานที่แล้ว');
}
async function delZone(id) {
  const z = getZone(id); if (!z) return;
  if (db.permanent.some(p => p.zone === id && p.active) || db.temp.some(t => t.zone === id && isLive(t))) return toast('ลบไม่ได้ ยังมีช่องประจำหรือการจองที่ใช้งานอยู่ในสถานที่นี้');
  if (!await askConfirm(`ย้ายสถานที่ <b>${esc(z.name)}</b> ไปถังขยะ? ประวัติการจองเดิมยังเก็บไว้`, 'ย้ายไปถังขยะ', true)) return;
  await writeOps([{ kind: 'trash', rec: { id: uid(), type: 'zone', item: JSON.parse(JSON.stringify(z)), deletedAt: Date.now(), deletedBy: by(), zoneName: z.name } }, { del: id }]).catch(() => {});
  toast('ย้ายไปถังขยะแล้ว');
}
async function restoreTrash(id) {
  const x = db.trash.find(t => t.id === id); if (!x) return;
  const it = JSON.parse(JSON.stringify(x.item));
  try {
    if (x.type === 'reg') {
      if (db.reg.some(r => normPlate(r.plate) === normPlate(it.plate))) return toast('มีทะเบียนนี้อยู่แล้ว');
      touch(it, 'กู้คืนจากถังขยะ'); await writeOps([{ kind: 'reg', rec: it }, { del: id }]); return toast('กู้คืนแล้ว');
    }
    if (x.type === 'zone') {
      if (db.zones.some(z => z.name.toLowerCase() === it.name.toLowerCase())) return toast('มีสถานที่ชื่อนี้อยู่แล้ว เปลี่ยนชื่อสถานที่เดิมก่อน');
      touch(it, 'กู้คืนจากถังขยะ'); it.ord = db.zones.length; await writeOps([{ kind: 'zone', rec: it }, { del: id }]);
    } else {
      const z = getZone(it.zone); if (!z) return toast('ไม่พบสถานที่เดิมของรายการนี้ กู้คืนสถานที่ก่อน');
      touch(it, 'กู้คืนจากถังขยะ');
      if (x.type === 'perm') { if (!hasSlot(z, it.slot)) it.active = false; await savePerm(it); }
      else { if (it.slot && !freeSlotsFor(z, it.date, it.from, it.to, it.id).some(s => normSlot(s) === normSlot(it.slot))) it.slot = ''; try { await saveTemp(it); } catch (e) { it.cancelled = true; touch(it, 'กู้คืนเป็นสถานะยกเลิก (ช่วงเวลานั้นเต็ม)'); await put('temp', it); } }
      await writeOps([{ del: id }]);
    }
    toast('กู้คืนแล้ว');
  } catch (e) { toast(e.message || 'กู้คืนไม่สำเร็จ'); }
}
async function restoreBackup(f) {
  try {
    const d = JSON.parse(await f.text());
    if (!Array.isArray(d.zones) || !Array.isArray(d.permanent) || !Array.isArray(d.temp)) throw 0;
    if (!await askConfirm(`กู้คืนจากไฟล์ ${esc(f.name)}? ข้อมูลปัจจุบันทั้งหมดจะถูกแทนที่ และทุกคนจะเห็นทันที (สถานที่ ${d.zones.length} ช่องประจำ ${d.permanent.length} จองชั่วคราว ${d.temp.length})`, 'กู้คืน', true, 'กู้คืนข้อมูลทั้งหมด')) return;
    const clean = (r, i) => { r = { ...r }; r.id = String(r.id || uid()).replace(/[\/.#$\[\]]/g, '_').slice(0, 120); if (i != null) r.ord = i; return r; };
    const keepChk = !Array.isArray(d.checks), ops = [...docs.entries()].filter(([, v]) => !(keepChk && v.docKind === 'check') && !(!Array.isArray(d.reg) && v.docKind === 'reg') && !(!Array.isArray(d.queue) && v.docKind === 'queue') && !(!Array.isArray(d.counts) && v.docKind === 'count')).map(([id]) => ({ del: id }));   // ไฟล์สำรองรุ่นเก่าไม่มีผลตรวจ/ทะเบียน: เก็บของเดิมไว้
    d.zones.forEach((z, i) => ops.push({ kind: 'zone', rec: clean(z, i) })); d.permanent.forEach(p => ops.push({ kind: 'perm', rec: clean(p) }));
    d.temp.forEach(t => ops.push({ kind: 'temp', rec: clean(t) })); (d.trash || []).forEach(t => ops.push({ kind: 'trash', rec: clean(t) })); (d.reg || []).forEach(t => ops.push({ kind: 'reg', rec: clean(t) })); (d.checks || []).forEach(t => ops.push({ kind: 'check', rec: clean(t) })); (d.queue || []).forEach(t => ops.push({ kind: 'queue', rec: clean(t) })); (d.counts || []).forEach(t => ops.push({ kind: 'count', rec: clean(t) }));
    const last = new Map(); ops.forEach(o => last.set(o.del || o.rec.id, o));   // ลบก่อนแล้วเขียนทับด้วยรายการในไฟล์
    await writeOps([...last.values()]); await rebuildLocks().catch(console.error);
    toast('กู้คืนข้อมูลแล้ว');
  } catch (e) { toast(e === 0 ? 'ไฟล์สำรองไม่ถูกต้อง' : 'กู้คืนไม่สำเร็จ'); }
}
async function setMember(raw, role, name, made, pw) {
  const em = toLogin(raw); if (em === OWNER) return toast('นำผู้ดูแลหลักออกไม่ได้'); if (!raw || !/^[a-z0-9._%+\-]+@[a-z0-9.\-]+$/.test(em)) return toast('ชื่อผู้ใช้ใช้ได้เฉพาะ a-z 0-9 . _ -');
  if (!role && !await askConfirm(`นำ <b>${esc(shortId(em))}</b> ออก? จะเข้าระบบไม่ได้อีก (ลบหรือปิดบัญชีใน Firebase ด้วย)`, 'นำออก', true)) return;
  const LISTS = ['admins', 'members', 'guards'];
  if (!fs) {
    LISTS.forEach(k => { access[k] = access[k].filter(e => e !== em); }); access.disabled = access.disabled.filter(e => e !== em); if (role) access[role].push(em);
    renderSet(); return toast(role ? 'เพิ่มผู้ใช้แล้ว (โหมดสาธิต)' : 'นำออกแล้ว');
  }
  const F = firebase.firestore.FieldValue, ref = fs.doc('config/access');
  try {
    const patch = { disabled: F.arrayRemove(em) };
    LISTS.forEach(k => { patch[k] = k === role ? F.arrayUnion(em) : F.arrayRemove(em); });
    await ref.set(patch, { merge: true });   // set+merge: ใช้ได้แม้ยังไม่เคยสร้างเอกสารรายชื่อ
    if (!role) return toast('นำออกแล้ว');
    if (made === 'created') return void openDialog({ title: 'สร้างบัญชีแล้ว', body: `<p>เพิ่ม <b>${esc(shortId(em))}</b> และสร้างบัญชีให้แล้ว แจ้งผู้ใช้:</p><ul style="padding-left:20px;margin-top:8px"><li>ชื่อผู้ใช้: <b style="user-select:all">${esc(em)}</b></li><li>รหัสผ่านเริ่มต้น: <b style="user-select:all">${esc(pw)}</b></li></ul><p class="muted" style="margin-top:8px">เข้าครั้งแรกระบบจะให้ผู้ใช้ตั้งรหัสผ่านของตัวเองก่อนใช้งาน</p>`, buttons: [{ label: 'ปิด', value: true, cls: 'pri' }] });
    if (made === 'auth/email-already-in-use') return toast('เพิ่มสิทธิ์แล้ว บัญชีนี้มีอยู่เดิม จึงไม่เปลี่ยนรหัสผ่าน (ใช้ปุ่ม "ให้ตั้งรหัสใหม่" ถ้าต้องการบังคับเปลี่ยน)');
    const why = made && made !== 'created' ? `<p class="err">สร้างบัญชีจากหน้านี้ไม่สำเร็จ (${esc(made)})${made === 'auth/admin-restricted-operation' || made === 'auth/operation-not-allowed' ? ' ใน Firebase Authentication ปิดการสมัครใหม่ไว้ จึงต้องสร้างด้วยมือ' : ''}</p>` : '';
    openDialog({ title: 'ขั้นต่อไป: สร้างบัญชีใน Firebase', body: `${why}<p>เพิ่ม <b>${esc(shortId(em))}</b> ในรายชื่อแล้ว ต้องสร้างบัญชีให้ด้วย ถึงจะล็อกอินได้</p>
      <ol style="padding-left:20px;margin-top:8px"><li>เปิด Firebase Console > Authentication > Users</li><li>กด <b>Add user</b></li><li>Email ใส่ <b style="user-select:all">${esc(em)}</b></li><li>Password ตั้งรหัสผ่านเริ่มต้นอย่างน้อย 8 ตัว แล้วกด Add user</li><li>แจ้งผู้ใช้ชื่อผู้ใช้และรหัสผ่านนั้น ระบบจะให้ผู้ใช้ตั้งรหัสเองตอนเข้าครั้งแรก</li></ol>`,
      buttons: [{ label: 'ปิด', value: false }, { label: 'เปิด Firebase Console', value: true, cls: 'pri' }] }).then(v => { if (v) window.open(`https://console.firebase.google.com/project/${firebaseConfig.projectId}/authentication/users`, '_blank', 'noopener'); });
  } catch (e) { writeErr(e); }
}
async function changePassword(f) {
  const cur = f.get('cur'), nw = f.get('nw'), nw2 = f.get('nw2');
  const bad = pwProblem(nw, nw2, cur); if (bad) return toast(bad);
  if (!fs) return toast('โหมดสาธิต: เปลี่ยนรหัสผ่านจริงไม่ได้');
  try {
    const u = auth.currentUser;
    await u.reauthenticateWithCredential(firebase.auth.EmailAuthProvider.credential(u.email, cur));
    await u.updatePassword(nw);
    toast('เปลี่ยนรหัสผ่านแล้ว'); $('pwForm') && $('pwForm').reset();
  } catch (e) { toast(['auth/wrong-password', 'auth/invalid-credential', 'auth/invalid-login-credentials'].includes(e.code) ? 'รหัสผ่านปัจจุบันไม่ถูกต้อง' : e.code === 'auth/too-many-requests' ? 'ลองผิดหลายครั้ง รอสักครู่แล้วลองใหม่' : 'เปลี่ยนรหัสผ่านไม่สำเร็จ (' + (e.code || '') + ')'); }
}

/* แตะลานจอดในผังโรงงานแล้วเลื่อนลงไปที่ผังลานนั้นให้เอง */
function scrollToLot() {
  const w = document.querySelector('#tab-map .map-tools') || document.querySelector('#tab-map .map-wrap'); if (!w) return;
  const smooth = !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  requestAnimationFrame(() => w.scrollIntoView({ behavior: smooth ? 'smooth' : 'auto', block: 'start' }));
}

/* ================= กล่องยืนยัน / แจ้งเตือน ================= */
let dlgRes = null, dlgBtns = [];
function openDialog({ title, body, buttons }) {
  return new Promise(res => {
    if (dlgRes) dlgRes(false); dlgRes = res; dlgBtns = buttons;
    $('dlgTitle').textContent = title; $('dlgBody').innerHTML = body;
    $('dlgBtns').innerHTML = buttons.map((b, i) => `<button type="button" class="btn ${b.cls || 'ghost'}" data-dlg="${i}">${esc(b.label)}</button>`).join('');
    $('dlg').hidden = false; const l = $('dlgBtns').lastElementChild; if (l) l.focus();
  });
}
function closeDlg(v) { $('dlg').hidden = true; const r = dlgRes; dlgRes = null; if (r) r(v); }
const askConfirm = (msg, ok = 'ยืนยัน', danger = false, title = 'โปรดยืนยัน') => openDialog({ title, body: `<p>${msg}</p>`, buttons: [{ label: 'ไม่ใช่', value: false }, { label: ok, value: true, cls: danger ? 'warn' : 'pri' }] });
const info = (title, msg) => openDialog({ title, body: `<p>${esc(msg)}</p>`, buttons: [{ label: 'ปิด', value: true, cls: 'pri' }] });
let toastT;
function toast(m) { const t = $('toast'); t.textContent = m; t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => { t.hidden = true; }, 4200); }
function setNet(st) {
  netState = st; const M = { live: ['ซิงก์สด', ''], wait: ['กำลังเชื่อมต่อ', 'wait'], offline: ['ออฟไลน์ รอซิงก์', 'wait'], error: ['เชื่อมต่อไม่ได้', 'off'], demo: ['โหมดสาธิต', 'wait'] };
  const [t, c] = M[st] || M.wait; $('netTxt').textContent = t; $('net').className = 'net ' + c;
}

/* ================= อีเวนต์ ================= */
function bindEvents() {
  document.addEventListener('click', e => {
    if (nfOpen && !e.target.closest('#bell, #nfPanel')) { nfOpen = false; renderNotifs(); }
    const d = e.target.closest('[data-dlg]'); if (d) return closeDlg(dlgBtns[+d.dataset.dlg].value);
    const ins = e.target.closest('[data-ins]'); if (ins) { $('insName').value = ins.dataset.ins; return closeDlg(true); }
    if (e.target.closest('[data-dlg-close]')) return closeDlg(false);
    const t = e.target.closest('[data-tab]'); if (t) return showTab(t.dataset.tab);
    const zc = e.target.closest('[data-zone].zchip, .mk[data-zone]'); if (zc) { S.zone = zc.dataset.zone; S.sel = null; saveUi(); renderMap(); scrollToLot(); return; }
    const dt = e.target.closest('[data-dtab]'); if (dt) { S.dtab = dt.dataset.dtab; saveUi(); return renderData(); }
    const ty = e.target.closest('#bType button'); if (ty && !ty.disabled) return setSheetType(ty.dataset.type);
    const b = e.target.closest('[data-act]'); if (b) { e.preventDefault(); act(b); }
    else if (S.sel && S.tab === 'map' && e.target.closest('#stage') && !e.target.closest('.slot,#panel')) act({ dataset: { act: 'stage-bg' } });   // แตะที่ว่างในผัง = ปิดการ์ด
    if (!e.target.closest('#findForm')) $('findList').hidden = true;
  });
  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape') return;
    if (!$('dlg').hidden) return closeDlg(false);
    if (!$('sheet').hidden) return closeSheet();
    if (!$('findList').hidden) { $('findList').hidden = true; return; }
    if (S.sel) { S.sel = null; renderMap(); }
  });
  document.addEventListener('keydown', e => { const g = e.target.closest && e.target.closest('.mk[data-zone]'); if (g && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); S.zone = g.dataset.zone; S.sel = null; saveUi(); renderMap(); scrollToLot(); } });
  const win = () => { S.vDate = $('vDate').value || today(); if (S.vDate < today()) S.vDate = today(); S.vFrom = $('vFrom').value || '00:00'; S.vTo = $('vTo').value || '23:59'; S.follow = false; S.sel = S.sel && (S.sel.perm || S.sel.temp) ? S.sel : null; renderMap(); };
  ['vDate', 'vFrom', 'vTo'].forEach(i => $(i).addEventListener('change', win));
  ['bName', 'bPlate'].forEach(id => { const el = $(id);
    el.addEventListener('input', () => showSug(id)); el.addEventListener('focus', () => showSug(id)); el.addEventListener('click', () => { if (!sugList.length) showSug(id); }); el.addEventListener('blur', () => setTimeout(() => { if (document.activeElement !== $('bName') && document.activeElement !== $('bPlate')) hideSug(); }, 160));
    el.addEventListener('keydown', e => { if (!sugList.length) return; const box = $(id === 'bName' ? 'bSugN' : 'bSugP'); if (box.hidden) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); sugIdx = (sugIdx + (e.key === 'ArrowDown' ? 1 : -1) + sugList.length) % sugList.length; box.querySelectorAll('.sug-i').forEach((x, k) => x.classList.toggle('on', k === sugIdx)); }
      else if (e.key === 'Enter' && sugIdx >= 0) { e.preventDefault(); pickSug(sugIdx); } else if (e.key === 'Escape') hideSug(); }); });
  ['bSugN', 'bSugP'].forEach(id => $(id).addEventListener('mousedown', e => { const b = e.target.closest('.sug-i'); if (b) { e.preventDefault(); pickSug(+b.dataset.i); } }));
  $('vNow').addEventListener('click', () => { setWindowNow(); renderMap(); });
  $('viewToggle').addEventListener('click', () => { S.view3d = !S.view3d; saveUi(); renderMap(); });
  $('zoomIn').addEventListener('click', () => { S.zoom = Math.min(2.5, S.zoom * 1.25); layoutStage(); });
  $('zoomOut').addEventListener('click', () => { S.zoom = Math.max(0.5, S.zoom / 1.25); layoutStage(); });
  $('findQ').addEventListener('input', renderFind);
  $('findQ').addEventListener('focus', renderFind);
  $('findForm').addEventListener('submit', e => { e.preventDefault(); const m = findMatches($('findQ').value); if (m[0]) gotoRec(m[0].k, m[0].r.id); });
  $('cZone').addEventListener('change', () => { S.cZone = $('cZone').value; S.cSlot = null; saveUi(); renderCheck(); });
  $('cDate').addEventListener('change', () => { const v = $('cDate').value; S.cDate = v && v <= today() ? v : today(); S.cSlot = null; renderCheck(); });
  $('cShift').addEventListener('change', () => { S.cShift = $('cShift').value === 'n' ? 'n' : 'd'; S.cSlot = null; renderCheck(); });
  $('tDate').addEventListener('change', () => { S.tDate = $('tDate').value || today(); renderToday(); });
  $('tZone').addEventListener('change', () => { S.tZone = $('tZone').value; saveUi(); renderToday(); });
  $('bDateTo').addEventListener('change', refreshSheetSlots);
  $('sRange').addEventListener('change', renderSum);
  rateBind(); thaiDates();
  ['dQ', 'dZone', 'dStatus'].forEach(i => $(i).addEventListener('input', renderData));
  $('bForm').addEventListener('submit', submitSheet);
  $('bZone').addEventListener('change', () => { sheetZone = $('bZone').value; sheetSlot = ''; refreshSheetSlots(); });
  $('bSlot').addEventListener('change', () => { sheetSlot = $('bSlot').value; refreshSheetSlots(); });
  $('bMoveSlot').addEventListener('change', () => { sheetMove = $('bMoveSlot').value; refreshSheetSlots(); });
  $('bMoveZone').addEventListener('change', () => { sheetMoveZone = $('bMoveZone').value; sheetMove = ''; refreshSheetSlots(); });
  ['bEnd', 'bMoveDate'].forEach(i => $(i).addEventListener('change', refreshSheetSlots));
  ['bDate', 'bFrom', 'bTo'].forEach(i => $(i).addEventListener('change', refreshSheetSlots));
  $('importFile').addEventListener('change', e => { const f = e.target.files[0]; e.target.value = ''; if (f) importFile(f); });
  $('restoreFile').addEventListener('change', e => { const f = e.target.files[0]; e.target.value = ''; if (f) restoreBackup(f); });
  function userFilter() {
    const q = ($('uQ') || {}).value || '', ro = ($('uRole') || {}).value || '', st = ($('uSt') || {}).value || ''; S.uf = { q, role: ro, st };
    const rows = [...document.querySelectorAll('#uTbl tbody tr[data-q]')]; let n = 0;
    rows.forEach(r => { const ok = (!q || r.dataset.q.includes(q.trim().toLowerCase())) && (!ro || r.dataset.r === ro) && (!st || r.dataset.s === st); r.hidden = !ok; if (ok) n++; });
    const none = $('uNone'); if (none) none.hidden = n > 0 || !rows.length;
  }
  userFilterFn = userFilter;
  document.addEventListener('input', e => { if (['uQ', 'uRole', 'uSt'].includes(e.target.id)) userFilter(); });
  document.addEventListener('change', e => {
    const t = e.target;
    if (t.id === 'bKind') { syncExecPick(); return; }
    if (t.id === 'bNth') { sheetNth = +t.value || 0; refreshSheetSlots(); return; }
    if (t.id === 'bPlateW') { syncPlateW(); if (!t.checked) $('bPlate').focus(); return; }
    if (t.id === 'ctDate' || t.id === 'ctShift') { if (t.id === 'ctDate') { if (t.value && isSun(t.value)) { toast('นับเฉพาะวันจันทร์–เสาร์'); t.value = S.ctDate || today(); } S.ctDate = t.value; } else S.ctShift = t.value; const ae = document.activeElement; if (ae) ae.blur(); return renderLoft(); }
    if (t.dataset && t.dataset.qrank) return qMoveTo(t.dataset.qrank, (+t.value || 1) - 1);
    if (t.id === 'qHolder') { const h = db.permanent.find(p => p.id === t.value); if (h) { $('qName').value = h.name || ''; $('qEmp').value = h.empId || ''; $('qPlate').value = h.plate || ''; $('qDept').value = h.dept || ''; $('qDiv').value = h.division || ''; if ($('qZone').value === 'any') $('qZone').value = h.zone; } return; }
    if (['uRole', 'uSt'].includes(t.id)) return userFilter();
    if (t.id === 'mvRange') { S.mvRange = +t.value || 90; return renderSum(); }
    if (t.dataset && t.dataset.roleFor) return setRole(t.dataset.roleFor, t.value);
    if (t.dataset && t.dataset.statusFor) return setStatus(t.dataset.statusFor, t.checked);
  });
  document.addEventListener('submit', e => {
    if (e.target.id === 'zoneAdd') {
      e.preventDefault(); const f = new FormData(e.target), name = String(f.get('name')).trim(), slots = parseSlots(f.get('slots'));
      if (!name) return; if (db.zones.some(z => z.name.toLowerCase() === name.toLowerCase())) return toast('มีสถานที่ชื่อนี้อยู่แล้ว');
      const rec = slots.length ? { id: uid(), name, slots, capacity: slots.length, perRow: slots.length > 30 ? 12 : 10, ord: db.zones.length } : { id: uid(), name, slots: [], free: true, capacity: Math.max(1, +f.get('cap') || 10), perRow: 10, ord: db.zones.length };
      stamp(rec, 'สร้างสถานที่'); put('zone', rec).then(() => toast('เพิ่มสถานที่แล้ว')).catch(() => {}); e.target.reset();
    }
    if (e.target.id === 'ckForm') { e.preventDefault(); const f = new FormData(e.target); if (S.cSlot) saveCheck(S.cSlot, { seen: String(f.get('seen') || '').trim(), note: String(f.get('note') || '').trim() }).then(ok => { if (ok) toast('บันทึกแล้ว'); renderCheck(); }); return; }
    if (e.target.id === 'insForm') { e.preventDefault(); closeDlg(true); return; }
    if (e.target.id === 'memberAdd') { e.preventDefault(); const f = new FormData(e.target); addMember(f); e.target.reset(); }
    if (e.target.id === 'pwFirst') { e.preventDefault(); firstChange(new FormData(e.target)); }
    if (e.target.id === 'pwForm') { e.preventDefault(); changePassword(new FormData(e.target)); }
    if (e.target.id === 'loginForm') { e.preventDefault(); signIn(new FormData(e.target)); }
  });
  let rt; window.addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(() => { if (S.tab === 'map') layoutStage(); }, 120); });
  window.addEventListener('online', () => setNet(fs ? 'wait' : 'demo')); window.addEventListener('offline', () => setNet(fs ? 'offline' : 'demo'));
  document.addEventListener('visibilitychange', () => { if (!document.hidden) tick(true); });
}
let lastMin = '';
function tick(force) {
  const n = new Date();
  $('clock').textContent = fDL.format(n).replace(/^วัน/, '') + ' ' + nowHM() + ' น.';
  const m = today() + nowHM();
  if (m === lastMin && !force) return; lastMin = m;
  renderNotifs();
  if (S.follow) { const sel = S.sel; setWindowNow(); S.sel = sel; }
  if (S.vDate < today()) S.vDate = today();
  if ($('sheet').hidden && $('dlg').hidden) scheduleRender();
}

/* ================= ล็อกอินและเชื่อมต่อ ================= */
function gate(kind, extra) {
  $('app').hidden = true; $('gate').hidden = false;
  const B = $('gateBody');
  if (kind === 'loading') B.innerHTML = '<p class="muted">กำลังตรวจสอบบัญชี…</p>';
  else if (kind === 'signin') {
    B.innerHTML = `<form id="loginForm" class="login" autocomplete="on">
      <label class="f"><span>ชื่อผู้ใช้</span><input name="u" id="lgUser" required autocomplete="username" autocapitalize="none" spellcheck="false" maxlength="80"></label>
      <label class="f"><span>รหัสผ่าน</span><input name="p" type="password" required autocomplete="current-password" maxlength="128"></label>
      <button class="btn pri" id="lgBtn">เข้าสู่ระบบ</button></form>
      <p class="gate-msg">ใช้ชื่อผู้ใช้และรหัสผ่านที่ผู้ดูแลระบบของแผนกออกให้ ลืมรหัสผ่าน ติดต่อผู้ดูแลระบบ</p>${extra ? `<p class="err" role="alert">${esc(extra)}</p>` : ''}`;
    setTimeout(() => { const i = $('lgUser'); if (i) i.focus(); }, 30);
  }
  else if (kind === 'changepw') {
    B.innerHTML = `<form id="pwFirst" class="login" autocomplete="off">
      <p class="gate-msg" style="margin:0">เข้าสู่ระบบครั้งแรกด้วย <b>${esc(shortId(user && user.email))}</b> กรุณาตั้งรหัสผ่านของตัวเองก่อนใช้งาน</p>
      <label class="f"><span>รหัสผ่านเริ่มต้น (ที่ผู้ดูแลให้)</span><input name="cur" type="password" required autocomplete="current-password" maxlength="128"></label>
      <label class="f"><span>รหัสผ่านใหม่ (8 ตัวขึ้นไป มีตัวอักษรและตัวเลข)</span><input name="nw" type="password" minlength="8" required autocomplete="new-password" maxlength="128"></label>
      <label class="f"><span>ยืนยันรหัสผ่านใหม่</span><input name="nw2" type="password" minlength="8" required autocomplete="new-password" maxlength="128"></label>
      <button class="btn pri" id="pwFirstBtn">บันทึกและเข้าใช้งาน</button></form>
      <button class="btn ghost" style="margin-top:10px" data-act="signout">ออกจากระบบ</button>${extra ? `<p class="err" role="alert">${esc(extra)}</p>` : ''}`;
    setTimeout(() => { const i = document.querySelector('#pwFirst input'); if (i) i.focus(); }, 30);
  }
  else if (kind === 'denied') B.innerHTML = `<p class="gate-msg">บัญชี <b>${esc(shortId(extra))}</b> ${access.disabled.includes(String(extra || '').toLowerCase()) ? 'ถูกปิดการใช้งาน' : 'ยังไม่มีสิทธิ์เข้าใช้ระบบนี้'} แจ้งผู้ดูแลหลักเพื่อ${access.disabled.includes(String(extra || '').toLowerCase()) ? 'เปิดใช้งานอีกครั้ง' : 'เพิ่มชื่อผู้ใช้นี้ในหน้าตั้งค่า'} แล้วลองเข้าใหม่</p><button class="btn ghost" style="margin-top:14px" data-act="signout">ใช้บัญชีอื่น</button>`;
  else if (kind === 'error') B.innerHTML = `<p class="gate-msg">เชื่อมต่อระบบไม่ได้ ${esc(extra || '')}<br>ตรวจอินเทอร์เน็ตแล้วโหลดหน้าใหม่</p><button class="btn pri" style="margin-top:14px" data-act="reload">โหลดใหม่</button>`;
}
async function signIn(f) {
  const u = String(f.get('u') || '').trim(), pw = String(f.get('p') || '');
  if (!u || !pw) return;
  const btn = $('lgBtn'); if (btn) { btn.disabled = true; btn.textContent = 'กำลังเข้าสู่ระบบ…'; }
  try { await auth.signInWithEmailAndPassword(toLogin(u), pw); }
  catch (e) {
    const M = { 'auth/invalid-credential': 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง', 'auth/invalid-login-credentials': 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง', 'auth/wrong-password': 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง', 'auth/user-not-found': 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง',
      'auth/invalid-email': 'ชื่อผู้ใช้ใช้ได้เฉพาะ a-z 0-9 . _ -', 'auth/user-disabled': 'บัญชีนี้ถูกปิดการใช้งาน ติดต่อผู้ดูแลระบบ', 'auth/too-many-requests': 'ลองผิดหลายครั้ง ระบบพักการเข้าสู่ระบบชั่วคราว รอสักครู่แล้วลองใหม่',
      'auth/network-request-failed': 'เชื่อมต่ออินเทอร์เน็ตไม่ได้', 'auth/operation-not-allowed': 'ระบบยังไม่เปิดการล็อกอินด้วยรหัสผ่าน (ผู้ดูแล: เปิด Email/Password ใน Firebase Authentication)' };
    console.error('login failed', e.code, e.message);
    // แสดงรหัสข้อผิดพลาดและโปรเจกต์ที่เว็บเชื่อมอยู่ เพื่อไล่หาสาเหตุ (ไม่แสดงรหัสผ่าน)
    gate('signin', (M[e.code] || 'เข้าสู่ระบบไม่สำเร็จ') + ` [รหัส: ${e.code || e.message || '-'} | โปรเจกต์: ${firebaseConfig.projectId} | บัญชี: ${toLogin(u)}]`);
    const i = $('lgUser'); if (i) i.value = u;
  }
}
function enterApp() {
  $('gate').hidden = true; $('app').hidden = false;
  if (S.follow) setWindowNow();
  renderAll();
}
let retry = 0;
function listen() {
  unsub.forEach(f => f()); unsub = [];
  unsub.push(col.onSnapshot({ includeMetadataChanges: true }, snap => {
    retry = 0; setNet(snap.metadata.fromCache ? (navigator.onLine ? 'wait' : 'offline') : 'live');
    if (!snap.docChanges().length && docs.size) return;
    const m = new Map(); snap.forEach(d => m.set(d.id, d.data())); docs = m; rebuild();
  }, err => {
    console.error(err); setNet('error');
    if (err.code === 'permission-denied') return gate('denied', user && user.email);
    const wait = Math.min(60, 5 * 2 ** retry++); toast(`ขาดการเชื่อมต่อระบบกลาง จะลองใหม่ใน ${wait} วินาที`);
    setTimeout(listen, wait * 1000);   // เชื่อมต่อใหม่อัตโนมัติ
  }));
  unsub.push(fs.doc('config/perms').onSnapshot(s => { const d = s.exists ? s.data() : {}; perms = { member: d.member || {}, guard: d.guard || {} }; renderAll(); }, () => {}));
  if (!OPEN) unsub.push(fs.doc('config/access').onSnapshot(s => {
    access = readAccess(s.exists ? s.data() : null);
    if (!applyRole()) return gate('denied', user.email);
    renderAll();
  }, () => {}));
}
async function startOpen() {
  const bar = $('demoBar');
  user = { email: 'admin@' + USER_DOMAIN, name: 'ผู้ใช้งาน', photo: '' };
  access = readAccess({ admins: [user.email], names: { [user.email]: 'ผู้ใช้งาน (ไม่ต้องล็อกอิน)' } }); applyRole();
  gate('loading');
  let ok = false, cacheDocs = null;
  if (window.firebase) {
    try {
      firebase.initializeApp(firebaseConfig);
      fs = firebase.firestore();
      let pers = Promise.resolve();
      try { pers = fs.enablePersistence({ synchronizeTabs: true }).catch(() => {}); } catch (e) {}
      col = fs.collection(COLL); locks = fs.collection(LOCKS); auth = firebase.auth();
      try { await Promise.race([auth.signInAnonymously(), new Promise((_, r) => setTimeout(r, 6000))]); } catch (e) {}   // ถ้าเปิด Anonymous ไว้จะช่วยให้ผ่านกฎได้ ไม่เปิดก็ข้าม
      try {
        const snap = await Promise.race([col.get(), new Promise((_, r) => setTimeout(() => r({ code: 'timeout' }), 9000))]);
        ok = !snap.metadata.fromCache;
      } catch (e) { console.warn('open mode: cloud read failed', e && e.code); }
      if (!ok) { await pers; try { const c = await col.get({ source: 'cache' }); if (c.size) { cacheDocs = new Map(); c.forEach(d => cacheDocs.set(d.id, d.data())); } } catch (e) {} }
    } catch (e) { console.warn('open mode: init failed', e); }
  }
  if (ok) {   // เชื่อมระบบกลางได้ (กฎอนุญาต) ใช้งานต่อโดยไม่ต้องล็อกอิน
    bar.textContent = 'โหมดไม่ต้องล็อกอิน (ชั่วคราว) — เชื่อมต่อระบบกลางอยู่'; bar.hidden = false;
    setNet('wait'); enterApp(); listen(); return;
  }
  // เชื่อมระบบกลางไม่ได้: ใช้งานแบบเก็บในเบราว์เซอร์นี้ (ข้อมูลเดิมกู้ได้จากไฟล์สำรอง/Excel หรือแคชเดิมในเครื่อง)
  fs = null; col = null; locks = null; auth = null;
  try { const raw = localStorage.getItem(DEMO_KEY); if (raw) docs = new Map(JSON.parse(raw)); } catch (e) {}
  let note = 'โหมดไม่ต้องล็อกอิน: เชื่อมระบบกลางไม่ได้ ข้อมูลเก็บในเบราว์เซอร์นี้เท่านั้น — กู้ข้อมูลเดิมได้ที่ ตั้งค่า > กู้คืนจากไฟล์สำรอง';
  if (!docs.size && cacheDocs) { docs = cacheDocs; demoSave(); note = 'กู้ข้อมูลเดิมจากแคชในเครื่องนี้แล้ว (' + docs.size + ' รายการ) — ควรดาวน์โหลดไฟล์สำรองเก็บไว้ที่ ตั้งค่า > สำรองข้อมูล'; }
  if (!docs.size) { defaultZones().forEach(rec => docs.set(rec.id, toDoc('zone', rec))); demoSave(); }
  bar.textContent = note; bar.hidden = false; setNet('demo');
  rebuild(); enterApp();
}
function startCloud() {
  if (OPEN) return startOpen();
  if (!window.firebase) return gate('error', '(โหลดระบบ Firebase ไม่ได้)');
  firebase.initializeApp(firebaseConfig);
  fs = firebase.firestore();
  try { fs.enablePersistence({ synchronizeTabs: true }).catch(() => {}); } catch (e) {}   // เก็บคิวการเขียนไว้ในเครื่องเมื่อออฟไลน์
  col = fs.collection(COLL); locks = fs.collection(LOCKS);
  auth = firebase.auth();
  gate('loading');
  auth.onAuthStateChanged(async u => {
    unsub.forEach(f => f()); unsub = []; docs = new Map();
    if (!u) { user = null; return gate('signin'); }
    user = { email: (u.email || '').toLowerCase(), name: u.displayName || '', photo: '' };
    gate('loading');
    try {
      const s = await fs.doc('config/access').get();
      access = readAccess(s.exists ? s.data() : null);
    } catch (e) { if (e.code === 'permission-denied') return gate('denied', user.email); if (!offlineErr(e)) return gate('error', '(' + (e.code || e.message) + ')'); }
    if (!applyRole()) return gate('denied', user.email);
    let must = false;   // ยังไม่เคยตั้งรหัสผ่านเอง (ไม่มีเอกสาร pwset/<อีเมล>) ต้องเปลี่ยนก่อนใช้งาน
    try { must = !(await fs.doc('pwset/' + user.email).get()).exists; } catch (e) { if (!offlineErr(e)) console.warn('pwset check failed', e && e.code); }
    if (must) return gate('changepw');
    goApp();
  });
}
function goApp() { setNet('wait'); enterApp(); listen(); }
function pwProblem(nw, nw2, cur) {
  if (nw.length < 8) return 'รหัสผ่านใหม่ต้องมีอย่างน้อย 8 ตัว';
  if (!/[A-Za-z\u0E00-\u0E7F]/.test(nw) || !/\d/.test(nw)) return 'รหัสผ่านใหม่ต้องมีทั้งตัวอักษรและตัวเลข';
  if (nw !== nw2) return 'รหัสผ่านใหม่ทั้งสองช่องไม่ตรงกัน';
  if (cur !== undefined && nw === cur) return 'รหัสผ่านใหม่ต้องไม่ซ้ำกับรหัสเริ่มต้น';
  return '';
}
async function firstChange(f) {
  const cur = String(f.get('cur') || ''), nw = String(f.get('nw') || ''), nw2 = String(f.get('nw2') || '');
  const bad = pwProblem(nw, nw2, cur); if (bad) return gate('changepw', bad);
  const btn = $('pwFirstBtn'); if (btn) { btn.disabled = true; btn.textContent = 'กำลังบันทึก…'; }
  try {
    const u = auth.currentUser;
    await u.reauthenticateWithCredential(firebase.auth.EmailAuthProvider.credential(u.email, cur));
    await u.updatePassword(nw);
  } catch (e) {
    return gate('changepw', ['auth/wrong-password', 'auth/invalid-credential', 'auth/invalid-login-credentials'].includes(e.code) ? 'รหัสผ่านเริ่มต้นไม่ถูกต้อง' : e.code === 'auth/weak-password' ? 'รหัสผ่านใหม่คาดเดาง่ายเกินไป' : e.code === 'auth/too-many-requests' ? 'ลองผิดหลายครั้ง รอสักครู่แล้วลองใหม่' : 'เปลี่ยนรหัสผ่านไม่สำเร็จ (' + (e.code || e.message) + ')');
  }
  try { await fs.doc('pwset/' + user.email).set({ at: Date.now(), by: user.email }); }
  catch (e) { console.error(e); toast('เปลี่ยนรหัสผ่านแล้ว แต่บันทึกสถานะไม่สำเร็จ (ตรวจว่าเผยแพร่ firestore.rules รุ่นล่าสุดแล้ว) ครั้งหน้าอาจถูกขอให้เปลี่ยนอีก'); }
  toast('ตั้งรหัสผ่านใหม่แล้ว'); goApp();
}
/* ผู้ดูแลสร้างบัญชีให้ผู้ใช้ด้วยรหัสผ่านเริ่มต้น ผ่านแอป Firebase ตัวที่สอง เพื่อไม่ให้ผู้ดูแลหลุดจากบัญชีตัวเอง */
async function createAccount(em, pw) {
  let sec;
  try {
    sec = firebase.apps.find(a => a.name === 'acct') || firebase.initializeApp(firebaseConfig, 'acct');
    await sec.auth().createUserWithEmailAndPassword(em, pw);
    await sec.auth().signOut();
    return 'created';
  } catch (e) { return e.code || 'error'; }
  finally { try { if (sec) await sec.delete(); } catch (x) {} }
}
async function setRole(em, key) {
  if (!isOwner() || em === OWNER || !['admins', 'members', 'guards'].includes(key)) return;
  const LISTS = ['admins', 'members', 'guards'];
  if (!fs) { LISTS.forEach(k => { access[k] = access[k].filter(e => e !== em); }); access[key].push(em); renderSet(); return toast('เปลี่ยนบทบาทแล้ว (โหมดในเครื่อง)'); }
  const F = firebase.firestore.FieldValue, patch = {}; LISTS.forEach(k => { patch[k] = k === key ? F.arrayUnion(em) : F.arrayRemove(em); });
  try { await fs.doc('config/access').set(patch, { merge: true }); toast('เปลี่ยนบทบาทของ ' + niceName(em) + ' แล้ว'); } catch (e) { writeErr(e); }
}
async function setStatus(em, on) {
  if (!isOwner() || em === OWNER) return;
  if (!fs) { access.disabled = access.disabled.filter(e => e !== em); if (!on) access.disabled.push(em); renderSet(); return toast(on ? 'เปิดใช้งานแล้ว' : 'ปิดใช้งานแล้ว'); }
  const F = firebase.firestore.FieldValue;
  try { await fs.doc('config/access').set({ disabled: on ? F.arrayRemove(em) : F.arrayUnion(em) }, { merge: true }); toast((on ? 'เปิดใช้งาน ' : 'ปิดใช้งาน ') + niceName(em) + ' แล้ว'); } catch (e) { writeErr(e); }
}
async function savePerms(reset) {
  if (!isOwner()) return;
  const next = { member: {}, guard: {} };
  if (!reset) document.querySelectorAll('#permTbl input[data-perm]').forEach(c => { if (!c.disabled) next[c.dataset.perm][c.dataset.k] = c.checked; });
  perms = next;
  if (!fs) { renderSet(); return toast(reset ? 'คืนค่าเริ่มต้นแล้ว (โหมดในเครื่อง)' : 'บันทึกสิทธิ์แล้ว (โหมดในเครื่อง)'); }
  try { await fs.doc('config/perms').set(next); toast(reset ? 'คืนค่าสิทธิ์เริ่มต้นแล้ว' : 'บันทึกสิทธิ์แล้ว'); renderAll(); } catch (e) { writeErr(e); }
}
function moveData() {   // สรุปการย้ายช่องของที่จอดระยะยาว: กำหนดล่วงหน้า (move) + ย้ายแล้ว (จากประวัติ)
  const sched = db.permanent.filter(p => p.active && hasMove(p)).map(p => ({ name: p.name, plate: p.plate, from: `${zoneName(p.zone)} ${p.slot}`.trim(), to: `${zoneName(moveZone(p))} ${p.move.slot}`.trim(), date: p.move.date, by: p.updatedBy || '' })).sort((a, b) => a.date.localeCompare(b.date));
  const done = [];
  db.permanent.forEach(p => (p.log || []).forEach(l => {
    let from, to, auto = false;
    if (l.mv) { from = `${l.mv.fz || ''} ${l.mv.fs || ''}`.trim(); to = `${l.mv.tz || ''} ${l.mv.ts || ''}`.trim(); auto = !!l.mv.auto; }
    else { const m = /^ย้ายช่องอัตโนมัติ (.+) → (.+)$/.exec(l.a || ''); if (!m) return; from = m[1]; to = m[2]; auto = true; }
    done.push({ at: l.at, name: p.name, plate: p.plate, from, to, by: l.by || '', auto });
  }));
  done.sort((a, b) => b.at - a.at);
  let waiting = [];
  if (isAdmin) {   // รวมรายชื่อจากคิวรอที่จอด: จองช่องแล้ว (ตามกำหนดวัน) และยังรอคิว
    db.queue.filter(e => e.assign).forEach(e => sched.push({ name: e.name, plate: e.plate || '', from: 'รอคิว', to: `${zoneName(e.assign.zone)} ${e.assign.slot}`, date: e.assign.date, by: e.updatedBy || e.createdBy || '', q: 1, miss: qMiss(e) }));
    sched.sort((a, b) => a.date.localeCompare(b.date));
    waiting = qWait().map((e, i) => ({ rank: i + 1, name: e.name, plate: e.plate || '', want: qWant(e), kind: Q_KIND[e.kind], level: e.level, cur: e.kind === 'new' ? '' : `${zoneName(e.curZone)} ${e.curSlot}`, miss: qMiss(e), at: e.createdAt }));
  }
  return { sched, done, waiting };
}
function exportMoves() {
  const { sched, done, waiting } = moveData(), rows = [['สถานะ', 'วันที่', 'ชื่อ-นามสกุล', 'ทะเบียนรถ', 'จาก', 'ไป', 'วิธี', 'ผู้บันทึก']];
  sched.forEach(x => rows.push(['กำหนดย้ายล่วงหน้า', dmy(x.date), x.name, x.plate || (x.q ? 'รอข้อมูล' : ''), x.from, x.to, x.q ? 'จองจากคิวรอ' : 'ตามกำหนดการ', x.by]));
  waiting.forEach(x => rows.push(['รอคิว', '', x.name, x.plate || 'รอข้อมูล', x.cur, x.want, `อันดับ ${x.rank} · ${x.kind}${x.level === 'exec' ? ' · ผู้บริหาร' : ''}`, '']));
  done.forEach(x => rows.push(['ย้ายแล้ว', fmtTs(x.at), x.name, x.plate, x.from, x.to, x.auto ? 'อัตโนมัติตามกำหนด' : 'แก้ไขโดยผู้ดูแล', x.by]));
  download(`สรุปย้ายช่องระยะยาว-${today()}.csv`, toCSV(rows), 'text/csv;charset=utf-8');
}
async function addMember(f) {
  if (!isOwner()) return toast('เฉพาะผู้ดูแลหลักเท่านั้น');
  const raw = String(f.get('uid') || '').trim(), role = f.get('role'), nm = '', pw = String(f.get('pw') || ''), em = toLogin(raw);
  if (!raw || !/^[a-z0-9._%+\-]+@[a-z0-9.\-]+$/.test(em)) return toast('ชื่อผู้ใช้/อีเมลใช้ได้เฉพาะ a-z 0-9 . _ - @');
  if (em === OWNER) return toast('บัญชีนี้เป็นผู้ดูแลหลักอยู่แล้ว');
  if (pw && pw.length < 8) return toast('รหัสผ่านเริ่มต้นต้องมีอย่างน้อย 8 ตัว');
  const made = fs && pw ? await createAccount(em, pw) : '';
  return setMember(raw, role, nm, made, pw);
}
async function forcePw(em) {
  if (!await askConfirm(`ให้ <b>${esc(shortId(em))}</b> ตั้งรหัสผ่านใหม่เองอีกครั้งตอนเข้าระบบครั้งถัดไป?<br><span class="muted">ใช้หลังรีเซ็ตรหัสผ่านให้ผู้ใช้ใน Firebase</span>`, 'ตกลง')) return;
  try { await fs.doc('pwset/' + em).delete(); toast('ตั้งค่าแล้ว ผู้ใช้จะถูกขอให้เปลี่ยนรหัสผ่านเมื่อเข้าครั้งถัดไป'); } catch (e) { writeErr(e); }
}
function startDemo() {
  $('demoBar').hidden = false; setNet('demo');
  const asGuard = new URLSearchParams(location.search).get('role') === 'guard';
  user = asGuard ? { email: 'guard01@' + USER_DOMAIN, name: '', photo: '' } : { email: 'admin@' + USER_DOMAIN, name: '', photo: '' };
  access = readAccess({ admins: ['admin@' + USER_DOMAIN], members: ['somchai@' + USER_DOMAIN], guards: ['guard01@' + USER_DOMAIN, 'guard02@' + USER_DOMAIN],
    names: { ['admin@' + USER_DOMAIN]: 'ผู้ดูแล (สาธิต)', ['somchai@' + USER_DOMAIN]: 'สมชาย ฝ่ายธุรการ', ['guard01@' + USER_DOMAIN]: 'รปภ. สมศักดิ์ กะกลางวัน', ['guard02@' + USER_DOMAIN]: 'รปภ. ประยุทธ กะกลางคืน' } });
  applyRole();
  try { const raw = localStorage.getItem(DEMO_KEY); if (raw) docs = new Map(JSON.parse(raw)); } catch (e) {}
  if (!docs.size) demoSeed();
  rebuild(); enterApp();
}
function demoSeed() {   // ข้อมูลตัวอย่างสำหรับโหมดสาธิตเท่านั้น (ชื่อและทะเบียนสมมติ)
  const ops = defaultZones().map(rec => ({ kind: 'zone', rec }));
  const names = ['สมชาย ใจดี', 'วิภาวรรณ แก้วมณี', 'ธนากร ศรีสุข', 'ปิยะนุช ทองคำ', 'อนุชา บุญมา', 'กมลชนก รัตนา', 'ประเสริฐ วงศ์ไทย', 'ศิริพร มีสุข', 'ณัฐวุฒิ พรหมมา', 'จันทร์เพ็ญ ดวงดี', 'วีระพงษ์ สายทอง', 'สุดารัตน์ ชัยมงคล', 'กิตติพัฒน์ อินทร์แก้ว', 'นภัสสร เพชรรัตน์', 'อภิชาติ นาคสุข', 'ชลธิชา ศรีวงศ์', 'พงศกร มั่นคง', 'รัตนาภรณ์ ใจงาม', 'ธีรวัฒน์ แสงทอง', 'อรอุมา บุญเกิด', 'สมศักดิ์ เจริญผล', 'มาลัย วงศ์ใหญ่', 'ปกรณ์ สุขสวัสดิ์', 'วรรณา ทองมา'];
  const depts = ['วิศวกรรม', 'ผลิต', 'ความปลอดภัย', 'คุณภาพ', 'ซ่อมบำรุง', 'วิจัยและพัฒนา'];
  const prov = ['กข', 'ฒต', 'ฆฬ', '1กท', '2ขม', '3กพ', '5กษ', '7กด', '8ขจ'];
  const pl = i => `${prov[i % prov.length]} ${1000 + (i * 797) % 9000}`;
  const pslots = [7, 8, 9, 10, 12, 13, 14, 16, 18, 21, 22, 24, 27, 28, 30, 31, 33, 36, 37, 39, 41, 44];
  pslots.forEach((sl, i) => ops.push({ kind: 'perm', rec: stamp({ id: 'p' + i, name: names[i], empId: 'EMP' + (1040 + i * 7), plate: pl(i), dept: depts[i % depts.length], division: 'ฝ่ายปฏิบัติการ', zone: 'z-pilot-plant', slot: String(sl), active: true }, 'ลงทะเบียนช่องประจำ') }));
  [['ดร.วิชัย ศักดิ์สกุล', '5'], ['คุณประภาพร เลิศวิไล', '6']].forEach(([n, sl], i) => ops.push({ kind: 'perm', rec: stamp({ id: 'px' + i, name: n, empId: 'EX' + (10 + i), plate: pl(60 + i), dept: 'ผู้บริหาร', division: 'สำนักกรรมการ', zone: 'z-pilot-plant', slot: sl, active: true }, 'ลงทะเบียนช่องประจำ') }));
  [1, 2, 3, 5, 6, 8, 9, 11, 13, 14, 16].forEach((sl, i) => ops.push({ kind: 'perm', rec: stamp({ id: 'pw' + i, name: names[23 - i], empId: 'EMP' + (2010 + i), plate: pl(30 + i), dept: 'สิ่งแวดล้อม', division: 'ฝ่ายสาธารณูปโภค', zone: 'z-wastewater', slot: String(sl), active: true }, 'ลงทะเบียนช่องประจำ') }));
  const comps = ['บจ. ไทยเคมีภัณฑ์', 'บจ. สยามวาล์ว', 'คุณมานพ (ผู้สมัครงาน)', 'บจ. อีสเทิร์นเทค', 'บมจ. พลังงานไทย', 'คุณอรุณี', 'บจ. แล็บอินสทรูเมนท์', 'บจ. เซฟตี้พลัส'];
  const kinds = ['Supplier', 'Supplier', 'ผู้สมัครงาน', 'Supplier', 'ผู้ติดต่อภายนอก', 'ลูกค้า', 'Supplier', 'ผู้ติดต่อภายนอก'];
  const vips = ['Mr. Tanaka (Kyokuyo)', 'Ms. Laurent (Distributor EU)', 'คุณสุรเชษฐ์ (ลูกค้าส่งออก)', 'Mr. Kim (Dongwon)'];
  let k = 0;
  for (let d = -40; d <= 3; d++) {
    const date = addDays(today(), d), n = d === 0 ? 8 : Math.abs((d * 7) % 5) + 2;
    for (let j = 0; j < n; j++) {
      const ci = (k * 3 + j) % comps.length, zid = ['z-front-2-2', 'z-power-plant'][(k + j) % 2];
      const from = ['08:00', '09:00', '10:30', '13:00', '08:30', '14:00', '07:30', '09:30'][j % 8], to = ['12:00', '16:00', '15:00', '17:00', '11:30', '16:30', '17:00', '12:30'][j % 8];
      const rec = stamp({ id: 't' + (k++), name: comps[ci], plate: pl(100 + k), zone: zid, slot: '', date, from, to, kind: kinds[ci], note: j % 3 === 0 ? 'มาพบคุณ' + names[(j + 2) % 10].split(' ')[0] : '', cancelled: d < 0 && j === 4 }, 'สร้างการจอง');
      rec.createdBy = names[(k + 1) % 5]; ops.push({ kind: 'temp', rec });
    }
    if (d % 3 === 0 || d === 1) {
      const rec = stamp({ id: 't' + (k++), name: vips[(d + 40) % 4], plate: pl(300 + k), zone: 'z-pilot-plant', slot: String(1 + ((d + 40) % 4)), date, from: '09:00', to: '15:00', kind: VIP_KIND, note: 'ประชุมกับผู้บริหาร', cancelled: false }, 'สร้างการจอง');
      rec.createdBy = names[2]; ops.push({ kind: 'temp', rec });
    }
  }
  // ผลตรวจเช็คย้อนหลัง
  const perms = ops.filter(o => o.kind === 'perm').map(o => o.rec);
  const insD = ['สมศักดิ์ ใจดี', 'วีระ แก้วมณี'], insN = ['ประยุทธ มั่นคง', 'บุญมี ศรีสุข'];
  for (let d = -14; d <= -1; d++) {
    const date = addDays(today(), d), day0 = new Date(date + 'T00:00:00+07:00').getTime();
    ['d', 'n'].forEach(sh => ['z-pilot-plant', 'z-wastewater'].forEach(zid => {
      const z = ops.find(o => o.kind === 'zone' && o.rec.id === zid).rec, items = {}, t0 = day0 + (sh === 'd' ? 7.3 : 19.4) * 36e5, who = (sh === 'd' ? insD : insN)[(-d) % 2];
      z.slots.forEach((sl, i) => {
        const p = perms.find(x => x.zone === zid && x.slot === sl), q = sh === 'n' ? 4 : 0;
        const r = p ? ((i % 9 === 4 && (d + i) % 3 !== 0) || (i * 7 + d * 3 + q) % 11 === 0 ? 'none' : (i * 5 + d + q) % 23 === 0 ? 'wrong' : 'ok') : ((i + d + q) % 17 === 0 ? 'wrong' : 'none');
        items[ckKey(sl)] = { slot: sl, r, at: t0 + i * 35e3, by: who, acct: sh === 'd' ? 'guard01' : 'guard02', exp: p ? { name: p.name, plate: p.plate } : null, seen: r === 'wrong' ? pl(500 + i) : '' };
      });
      const id = ckId(zid, date, sh);
      ops.push({ kind: 'check', rec: { id, zone: zid, date, shift: sh, items, by: who, createdAt: t0, updatedAt: t0 + z.slots.length * 35e3 } });
    }));
  }
  // ตัวอย่างจองต่อเนื่องหลายเดือน (เคสพิเศษ)
  ops.push({ kind: 'temp', rec: stamp({ id: 'tm1', name: 'บจ. ผู้รับเหมาก่อสร้าง (งานโรงไฟฟ้า)', plate: '9กพ 4521', zone: 'z-power-plant', slot: '', date: addDays(today(), -14), dateTo: addDays(today(), 76), from: '07:30', to: '17:30', kind: 'Supplier', note: 'งานปรับปรุงโรงไฟฟ้า 3 เดือน', cancelled: false }, 'สร้างการจอง') });
  ops.push({ kind: 'temp', rec: stamp({ id: 'tm2', name: 'บจ. ที่ปรึกษาระบบ', plate: '2ขม 7788', zone: 'z-front-2-2', slot: '', date: today(), dateTo: addDays(today(), 29), from: '08:00', to: '17:00', kind: 'ผู้ติดต่อภายนอก', note: 'โครงการ 1 เดือน', cancelled: false }, 'สร้างการจอง') });
  ops.forEach(o => { if ('createdAcct' in o.rec) o.rec.createdAcct = 'somchai@' + USER_DOMAIN; docs.set(o.rec.id, toDoc(o.kind, o.rec)); }); demoSave();
}

/* ================= เริ่ม ================= */
bindEvents();
setInterval(tick, 15000); tick(true);
if (DEMO) { startDemo(); window.__t = { checkTemp, checkPerm, occupancy, get db() { return db; }, today, nowHM, addDays, writeOps, expectedAt, autoPlan, slotPlan }; } else startCloud();
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
})();
