// 花藻句帳 v4：端末間の合流（3方向マージ）
// base   = 前回同期したときの内容（両端末に共通の出発点）
// local  = この端末の今の内容
// remote = クラウドの今の内容
// 句・投句先・投句記録を id ごとに比べ、
//   ・片方だけが変えた → その変更を採る
//   ・両方が同じに変えた → そのまま
//   ・両方が違うように変えた → この端末（local）を採る
//   ・片方が削除、もう片方が書き換え → 書き換えを残す（消えて困る方を守る）

const COLLECTIONS = ["haikus", "venues", "submissions"];

// キーの並び順に左右されない比較用の文字列
function stable(v) {
  if (v === null || typeof v !== "object") return JSON.stringify(v);
  if (Array.isArray(v)) return "[" + v.map(stable).join(",") + "]";
  return "{" + Object.keys(v).sort().map((k) => JSON.stringify(k) + ":" + stable(v[k])).join(",") + "}";
}

function indexById(arr) {
  const m = new Map();
  for (const x of arr || []) if (x && x.id != null) m.set(String(x.id), x);
  return m;
}

function mergeCollection(b, l, r, stats) {
  const B = indexById(b), L = indexById(l), R = indexById(r);
  // 並び順：クラウドの並びを基準に、この端末だけにあるものを後ろへ（この端末での並び順のまま）
  const order = [];
  const seen = new Set();
  for (const x of r || []) if (x && x.id != null && !seen.has(String(x.id))) { seen.add(String(x.id)); order.push(String(x.id)); }
  for (const x of l || []) if (x && x.id != null && !seen.has(String(x.id))) { seen.add(String(x.id)); order.push(String(x.id)); }
  for (const id of B.keys()) if (!seen.has(id)) { seen.add(id); order.push(id); }

  const out = [];
  for (const id of order) {
    const bv = B.get(id), lv = L.get(id), rv = R.get(id);
    const bs = bv === undefined ? null : stable(bv);
    const ls = lv === undefined ? null : stable(lv);
    const rs = rv === undefined ? null : stable(rv);
    let pick;
    if (ls === rs) pick = lv;                 // 同じ（両方無い場合も含む）
    else if (bs === ls) pick = rv;            // この端末は変えていない → クラウドを採る（削除も含む）
    else if (bs === rs) pick = lv;            // クラウドは変わっていない → この端末を採る（削除も含む）
    else if (lv === undefined) { pick = rv; stats.keptOverDelete++; }  // こちらで削除・向こうで書き換え → 残す
    else if (rv === undefined) { pick = lv; stats.keptOverDelete++; }  // 向こうで削除・こちらで書き換え → 残す
    else { pick = lv; stats.conflicts++; }     // 両方で別々に書き換え → この端末を採る
    if (pick !== undefined) out.push(pick);
  }
  return out;
}

// 設定（称号の非表示など）：この端末で変えていればこの端末、そうでなければクラウドを採る
// 知らない設定項目（新しい版で増えたもの）も消さずに残す。空の称号リストだけは「設定なし」と同じに扱う
function cleanSettings(st) {
  if (!st || typeof st !== "object" || Array.isArray(st)) return null;
  const out = {};
  for (const k of Object.keys(st)) {
    const v = st[k];
    if (v === undefined) continue;
    if (k === "hiddenOutcomes") { if (Array.isArray(v) && v.length) out.hiddenOutcomes = [...v]; continue; }
    out[k] = v;
  }
  return Object.keys(out).length ? out : null;
}

// この版が中身を知っている項目。それ以外の項目（新しい版で増えた「句材」など）は、
// 古い版でも消さずにそのまま保存・同期する（前方互換）
const KNOWN_KEYS = new Set(["version", "settings", ...COLLECTIONS]);
function extraKeys(...ds) {
  const ks = new Set();
  for (const d of ds) if (d && typeof d === "object") for (const k of Object.keys(d)) if (!KNOWN_KEYS.has(k) && d[k] !== undefined) ks.add(k);
  return [...ks].sort();
}
// id 付きの記録の並び（句・投句先と同じ形）か
function isIdList(v) {
  return Array.isArray(v) && v.every((x) => x && typeof x === "object" && x.id != null);
}

export function merge3(base, local, remote) {
  const b = base || {}, l = local || {}, r = remote || {};
  const stats = { conflicts: 0, keptOverDelete: 0 };
  const out = { version: l.version || r.version || 1 };
  const bs = stable(cleanSettings(b.settings)), ls = stable(cleanSettings(l.settings));
  const st = bs === ls ? cleanSettings(r.settings) : cleanSettings(l.settings);
  if (st) out.settings = st;
  for (const c of COLLECTIONS) out[c] = mergeCollection(b[c], l[c], r[c], stats);
  // 知らない項目：id 付きの並びなら句と同じく1件ずつ合流、それ以外は「変えた側」を採る
  for (const k of extraKeys(b, l, r)) {
    const bv = b[k], lv = l[k], rv = r[k];
    const present = [bv, lv, rv].filter((v) => v !== undefined);
    let v;
    if (present.length && present.every(isIdList)) v = mergeCollection(bv, lv, rv, stats);
    else v = stable(bv === undefined ? null : bv) === stable(lv === undefined ? null : lv) ? rv : lv;
    if (v !== undefined) out[k] = v;
  }
  return { data: out, stats };
}

// 保存用の文字列（アプリ本体の saveData と同じ並び：句を末尾に）
// settings は中身があるときだけ入れる（設定を使わない人のデータは以前と1文字も変わらない）
// 知らない項目は句の後ろ（末尾）に名前順で入れる（無ければ以前と1文字も変わらない）
export function payloadOf(d) {
  const o = { version: (d && d.version) || 1 };
  const st = cleanSettings(d && d.settings);
  if (st) o.settings = st;
  o.venues = (d && d.venues) || []; o.submissions = (d && d.submissions) || []; o.haikus = (d && d.haikus) || [];
  // 知らない項目（句材の種など）は句の後ろ＝末尾に置く。前に置くと、種を1語変えただけで後ろ全部の位置がずれ、
  // 端末内の保存（8,000字ずつのかたまり）もクラウドのかたまりも全部が書き直しになっていた（v4.15で変更）
  for (const k of extraKeys(d)) o[k] = d[k];
  return JSON.stringify(o);
}

export function isEmptyData(d) {
  if (!d) return true;
  if (!COLLECTIONS.every((c) => !d[c] || d[c].length === 0)) return false;
  // 句・投句先・投句記録が空でも、知らない項目（句材など）に中身があれば空ではない
  return extraKeys(d).every((k) => Array.isArray(d[k]) && d[k].length === 0);
}

// 欠けた項目を補う。v5.0 までの保存の不具合で、項目名の途中が失われた記録（text が無い句など）が残っていることがあり、
// そのままだと検索などで画面が止まる。知らない項目（崩れた名前の項目）は、直す手がかりなので消さない。
// 欠けの無いデータは同じものをそのまま返す（保存文字列は変わらない）。どの端末でも同じ結果になる
const SHAPES = {
  haikus: { text: "", kigo: "", season: "", date: "", memo: "" },
  venues: { name: "", kind: "", selector: "", linksText: "", memo: "" },
  submissions: { venueId: "", theme: "", deadline: "", submittedOn: "", broadcastOn: "", note: "", refs: [], haikuIds: [], results: {} },
  words: { text: "", tags: [], memo: "", created: "" },
};
function sameKind(v, d) {
  if (Array.isArray(d)) return Array.isArray(v);
  if (typeof d === "object") return !!v && typeof v === "object" && !Array.isArray(v);
  return typeof v === "string";
}
export function tidyData(d) {
  let out = d;
  for (const c of Object.keys(SHAPES)) {
    if (d[c] === undefined) continue;
    const src = Array.isArray(d[c]) ? d[c] : [];
    let changed = src !== d[c];
    const next = [];
    for (const x of src) {
      if (!x || typeof x !== "object" || Array.isArray(x)) { changed = true; continue; }
      let y = x;
      // id も中身も空の記録は、保存の不具合の残りかす（読める情報が何も無い）なので取り除く
      if (!x.id && Object.values(x).every((v) => v == null || v === "" || (typeof v === "object" && Object.keys(v).length === 0))) { changed = true; continue; }
      if (x.id == null || x.id === "") y = { ...y, id: "fix-" + hash(stable(x)) }; // id が無いと合流のときに消えるため補う
      for (const [k, def] of Object.entries(SHAPES[c])) {
        if (sameKind(y[k], def)) continue;
        if (y === x) y = { ...x };
        // 項目名の一部だけが失われた場合（"season" → "ason" など）は、その値を元の項目に戻す
        const u = y[k] === undefined && typeof def === "string" ? Object.keys(y).find((n) => !(n in SHAPES[c]) && n !== "id" && typeof y[n] === "string" && ((n.length >= 3 && k.endsWith(n)) || n.endsWith(k))) : null;
        if (u) { y[k] = y[u]; delete y[u]; }
        else y[k] = Array.isArray(def) ? [] : typeof def === "object" ? {} : def;
      }
      if (y !== x) changed = true;
      next.push(y);
    }
    if (changed) { if (out === d) out = { ...d }; out[c] = next; }
  }
  return out;
}
// 本文が欠けた句（画面で知らせて、直すか消すかを本人に任せる）
export function brokenHaikus(d) { return ((d && d.haikus) || []).filter((h) => !String(h.text || "").trim()); }

// かたまり分割と指紋（内容から計算する短いハッシュ）
export const REMOTE_CHUNK = 150000; // 1かたまり15万文字（日本語でも約450KB。Firestoreの1件上限1MBに余裕を持たせる）
export function splitChunks(payload) {
  const out = [];
  for (let i = 0; i < payload.length; i += REMOTE_CHUNK) out.push(payload.slice(i, i + REMOTE_CHUNK));
  if (out.length === 0) out.push("");
  return out;
}
export function hash(str) {
  // cyrb53（衝突しにくい53bitハッシュ）＋長さ
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36) + "." + str.length.toString(36);
}
