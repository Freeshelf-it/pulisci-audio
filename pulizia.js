/* Pulisci Audio – elaborazione in un Web Worker (FreeShelf, licenza MIT).
   Catena: ronzio elettrico → rimbombo (passa-alto) → rumore di fondo (RNNoise) → volume uniforme
   (compressore + loudness −16 LUFS + limitatore) → pause lunghe accorciate.
   Tutto lavora a 48 kHz, il formato di RNNoise. */
import { Rnnoise } from "./vendor/rnnoise.js";

const SR = 48000;
let rnnoise = null;

/* ---------- filtri biquad ---------- */
function biquad(tipo, f, q, sr = SR) {
  const w = 2 * Math.PI * f / sr, c = Math.cos(w), s = Math.sin(w), al = s / (2 * q);
  let b0, b1, b2, a0, a1, a2;
  if (tipo === "hp") { b0 = (1 + c) / 2; b1 = -(1 + c); b2 = (1 + c) / 2; a0 = 1 + al; a1 = -2 * c; a2 = 1 - al; }
  else if (tipo === "notch") { b0 = 1; b1 = -2 * c; b2 = 1; a0 = 1 + al; a1 = -2 * c; a2 = 1 - al; }
  return [b0 / a0, b1 / a0, b2 / a0, a1 / a0, a2 / a0];
}
function filtra(x, [b0, b1, b2, a1, a2]) {
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < x.length; i++) { const v = x[i], y = b0 * v + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2; x2 = x1; x1 = v; y2 = y1; y1 = y; x[i] = y; }
}

/* ---------- loudness ITU-R BS.1770 (LUFS integrati) ---------- */
const K1 = [1.53512485958697, -2.69169618940638, 1.19839281085285, -1.69065929318241, 0.73248077421585];
const K2 = [1.0, -2.0, 1.0, -1.99004745483398, 0.99007225036621];
export function lufs(canali) {
  const n = canali[0].length, blocco = SR * 0.4, passo = SR * 0.1;
  if (n < blocco) return -70;
  const pesati = canali.map(c => { const k = Float32Array.from(c); filtra(k, K1); filtra(k, K2); return k; });
  // somme cumulative dei quadrati
  const cum = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) { let s = 0; for (const k of pesati) s += k[i] * k[i]; cum[i + 1] = cum[i] + s; }
  const blocchi = [];
  for (let i = 0; i + blocco <= n; i += passo) blocchi.push((cum[i + blocco] - cum[i]) / blocco);
  const L = z => -0.691 + 10 * Math.log10(z + 1e-12);
  const sopra = blocchi.filter(z => L(z) > -70); if (!sopra.length) return -70;
  const media = sopra.reduce((a, b) => a + b, 0) / sopra.length, rel = L(media) - 10;
  const finali = sopra.filter(z => L(z) > rel);
  return L(finali.reduce((a, b) => a + b, 0) / finali.length);
}

/* ---------- livello del rumore di fondo (10° percentile, blocchi di 50 ms) ---------- */
function fondo(canali) {
  const n = canali[0].length, b = SR * 0.05, v = [];
  for (let i = 0; i + b <= n; i += b) { let s = 0; for (const c of canali) for (let k = i; k < i + b; k++) s += c[k] * c[k]; v.push(s / (b * canali.length)); }
  if (!v.length) return -90; v.sort((a, b) => a - b);
  return 10 * Math.log10(v[Math.floor(v.length * 0.1)] + 1e-12);
}
function picco(canali) { let m = 0; for (const c of canali) for (let i = 0; i < c.length; i++) { const a = Math.abs(c[i]); if (a > m) m = a; } return m; }

/* ---------- RNNoise ---------- */
async function preparaRnnoise() { if (!rnnoise) rnnoise = await Rnnoise.load(); return rnnoise; }
function denoise(x, { gate }, avanza) {
  const st = rnnoise.createDenoiseState(), F = rnnoise.frameSize, f = new Float32Array(F);
  const n = x.length, y = new Float32Array(n + F), vad = new Float32Array(Math.ceil(n / F) + 1);
  for (let i = 0, j = 0; i < n; i += F, j++) {
    for (let k = 0; k < F; k++) f[k] = (i + k < n ? x[i + k] : 0) * 32768;
    vad[j] = st.processFrame(f);
    for (let k = 0; k < F; k++) y[i + k] = f[k] / 32768;
    if (j % 2000 === 0) avanza(i / n);
  }
  st.destroy();
  return { y, vad };
}
/* ritardo introdotto da RNNoise: si misura sul file stesso, nel punto con più voce */
function misuraRitardo(x, y) {
  const n = x.length, fin = SR * 2;
  if (n < fin + 4000) return 480;
  let meglio = 0, e = 0, maxE = -1;
  for (let i = 0; i < fin; i++) e += x[i] * x[i];
  for (let i = fin, passo = 0; i < n; i++, passo++) { e += x[i] * x[i] - x[i - fin] * x[i - fin]; if (passo % 4800 === 0 && e > maxE) { maxE = e; meglio = i - fin; } }
  let best = -Infinity, bl = 480;
  for (let lag = 0; lag <= 1440; lag++) { let s = 0; for (let i = meglio; i < meglio + fin; i += 2) s += x[i] * (y[i + lag] || 0); if (s > best) { best = s; bl = lag; } }
  return bl;
}

/* ---------- volume uniforme ---------- */
function guadagno(canali, g) { for (const c of canali) for (let i = 0; i < c.length; i++) c[i] *= g; }
function comprimi(canali, { soglia = -24, rapporto = 3, ginocchio = 8, attacco = 0.008, rilascio = 0.2 } = {}) {
  const n = canali[0].length, aA = Math.exp(-1 / (attacco * SR)), aR = Math.exp(-1 / (rilascio * SR)), aRms = Math.exp(-1 / (0.012 * SR));
  let ms = 0, gr = 0;
  for (let i = 0; i < n; i++) {
    let s = 0; for (const c of canali) s += c[i] * c[i]; s /= canali.length;
    ms = aRms * ms + (1 - aRms) * s;
    const db = 10 * Math.log10(ms + 1e-12), sopra = db - soglia;
    let r = 0;
    if (sopra > ginocchio / 2) r = sopra * (1 - 1 / rapporto);
    else if (sopra > -ginocchio / 2) r = (1 - 1 / rapporto) * (sopra + ginocchio / 2) ** 2 / (2 * ginocchio);
    gr = r > gr ? aA * gr + (1 - aA) * r : aR * gr + (1 - aR) * r;
    const g = Math.pow(10, -gr / 20);
    for (const c of canali) c[i] *= g;
  }
}
function limita(canali, tetto = Math.pow(10, -1.2 / 20)) {
  const n = canali[0].length, la = Math.round(SR * 0.005), aR = Math.exp(-1 / (0.08 * SR));
  // massimo nella finestra futura (lookahead) con una coda monotona
  const amp = new Float32Array(n); for (let i = 0; i < n; i++) { let m = 0; for (const c of canali) { const a = Math.abs(c[i]); if (a > m) m = a; } amp[i] = m; }
  const dq = new Int32Array(n); let h = 0, t = 0, g = 1;
  const out = canali.map(c => new Float32Array(n));
  for (let i = 0; i < n + la; i++) {
    if (i < n) { while (t > h && amp[dq[t - 1]] <= amp[i]) t--; dq[t++] = i; }
    const j = i - la; if (j < 0) continue;
    while (dq[h] < j) h++;
    const m = amp[dq[h]], obiettivo = m > tetto ? tetto / m : 1;
    g = obiettivo < g ? obiettivo : aR * g + (1 - aR) * obiettivo;
    for (let k = 0; k < canali.length; k++) out[k][j] = canali[k][j] * g;
  }
  for (let k = 0; k < canali.length; k++) canali[k].set(out[k]);
}

/* ---------- pause lunghe ---------- */
function accorciaPause(canali, { soglia = -46, minima = 1.1, resta = 0.55 } = {}) {
  const n = canali[0].length, b = SR * 0.02, nb = Math.floor(n / b), muto = new Uint8Array(nb);
  for (let j = 0; j < nb; j++) { let s = 0; for (const c of canali) for (let k = j * b; k < (j + 1) * b; k++) s += c[k] * c[k]; muto[j] = 10 * Math.log10(s / (b * canali.length) + 1e-12) < soglia ? 1 : 0; }
  const tagli = []; // [inizio, fine) in campioni da togliere
  for (let j = 0; j < nb;) {
    if (!muto[j]) { j++; continue; }
    let k = j; while (k < nb && muto[k]) k++;
    const dur = (k - j) * b / SR;
    if (dur > minima && j > 0 && k < nb) { const tieni = resta * SR / 2; tagli.push([j * b + tieni, k * b - tieni]); }
    j = k;
  }
  if (!tagli.length) return { canali, tagli: [] };
  const xf = Math.round(SR * 0.015);
  const tolti = tagli.reduce((a, [s, e]) => a + (e - s), 0), m = n - tolti;
  const out = canali.map(() => new Float32Array(m));
  for (let ci = 0; ci < canali.length; ci++) {
    const c = canali[ci], o = out[ci]; let w = 0, r = 0;
    for (const [s, e] of tagli) {
      o.set(c.subarray(r, s), w); w += s - r;
      // dissolvenza incrociata sul punto di giunzione
      for (let k = 0; k < xf && w - xf + k >= 0 && e + k < n; k++) { const a = k / xf; o[w - xf + k] = o[w - xf + k] * (1 - a) + c[e - xf + k] * a; }
      r = e;
    }
    o.set(c.subarray(r), w);
  }
  return { canali: out, tagli: tagli.map(([s, e]) => [s / SR, (e - s) / SR]) };
}

/* ---------- catena ---------- */
async function elabora(canaliIn, o, avanza) {
  const canali = canaliIn.map(c => Float32Array.from(c));
  const prima = { lufs: lufs(canali), fondo: fondo(canali), picco: picco(canali) };
  let fase = 0; const fasi = (o.rumore !== "spento" ? 3 : 0) + 1;
  const p = (x) => avanza(Math.min(0.99, (fase + x) / fasi));
  if (o.ronzio) for (const c of canali) for (const f of [50, 100, 150, 200, 250]) filtra(c, biquad("notch", f, 25));
  if (o.rimbombo) for (const c of canali) { filtra(c, biquad("hp", 75, 0.5412)); filtra(c, biquad("hp", 75, 1.3066)); }
  if (o.rumore !== "spento") {
    await preparaRnnoise();
    let d = null; const bagnato = o.rumore === "delicata" ? 0.6 : 1;
    for (let ci = 0; ci < canali.length; ci++) {
      const x = canali[ci], n = x.length, { y, vad } = denoise(x, o, v => p((ci + v) / canali.length * 3));
      if (d === null) d = misuraRitardo(x, y);
      // allinea l'uscita all'originale e mescola
      let gVad = 1; const F = rnnoise.frameSize, aR = Math.exp(-1 / (0.18 * SR)), aA = Math.exp(-1 / (0.006 * SR));
      for (let i = 0; i < n; i++) {
        let v = y[i + d] ?? 0;
        if (o.rumore === "forte") {
          const fr = Math.floor((i + d) / F), pv = vad[fr] ?? 0, obiettivo = pv > 0.55 ? 1 : Math.max(0.1, pv / 0.55);
          gVad = obiettivo > gVad ? aA * gVad + (1 - aA) * obiettivo : aR * gVad + (1 - aR) * obiettivo;
          v *= gVad;
        }
        x[i] = bagnato * v + (1 - bagnato) * x[i];
      }
    }
    fase += 3;
  }
  if (o.volume) {
    let l = lufs(canali); if (l > -69) guadagno(canali, Math.pow(10, (-20 - l) / 20));
    comprimi(canali);
    for (let giro = 0; giro < 3; giro++) { // il limitatore abbassa un po': si ripete finché si arriva a −16
      l = lufs(canali); if (l < -69 || Math.abs(l + 16) < 0.4) break;
      guadagno(canali, Math.pow(10, (-16 - l) / 20)); limita(canali);
    }
  } else {
    const pk = picco(canali); if (pk > 0.999) guadagno(canali, 0.999 / pk);
  }
  p(0.5);
  let tagli = [], fin = canali;
  if (o.pause) ({ canali: fin, tagli } = accorciaPause(canali));
  const dopo = { lufs: lufs(fin), fondo: fondo(fin), picco: picco(fin) };
  avanza(1);
  return { canali: fin, tagli, prima, dopo };
}

onmessage = async ({ data: m }) => {
  if (m.tipo !== "elabora") return;
  try {
    const r = await elabora(m.canali, m.opzioni, p => postMessage({ tipo: "avanzamento", id: m.id, p }));
    postMessage({ tipo: "fatto", id: m.id, ...r }, r.canali.map(c => c.buffer));
  } catch (e) { postMessage({ tipo: "errore", id: m.id, testo: String(e?.message || e) }); }
};
