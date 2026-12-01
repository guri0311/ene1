// 鈴鹿サーキットの走行シミュレーションを、走り方を変えて比べる
//   node tools/suzuka_sim/cli.mjs                 … 比べた結果を表で出し、CSV を out/ に書く
//   node tools/suzuka_sim/cli.mjs --firmware      … さらに「ちょうど使い切る」走り方の電流と電圧を
//                                                  実際のファームウェア (test/host_sim) に流し、
//                                                  電力計が SD に書く CSV と LCD の表示を確かめる
//   node tools/suzuka_sim/cli.mjs --set massKg=85 --set cdA=0.11   … 車の値を変える
//   node tools/suzuka_sim/cli.mjs --preset 48v    … 電池を 40 本直列 (公称 48V、ブレーカー 5A) にする (PRESETS)
//   node tools/suzuka_sim/cli.mjs --set switch48=50 … 走りながら 24V と 48V を切り替える (50km/h を超えたら 48V)
import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync, spawnSync } from 'child_process';
import { createRequire } from 'module';
import { fileURLToPath } from 'url';

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '../..');
const S = require(path.join(HERE, 'suzuka-sim.js'));

const args = process.argv.slice(2);
const opt = { out: path.join(HERE, 'out'), firmware: false, preset: {}, set: {} };
for (let k = 0; k < args.length; k++) {
  if (args[k] === '--out') opt.out = path.resolve(args[++k]);
  else if (args[k] === '--firmware') opt.firmware = true;
  else if (args[k] === '--preset') {
    const name = args[++k];
    if (!(name in S.PRESETS)) { console.error(`知らない組み方: ${name} (使えるのは ${Object.keys(S.PRESETS).join(', ')})`); process.exit(2); }
    Object.assign(opt.preset, S.PRESETS[name]);
  } else if (args[k] === '--set') {
    const [key, val] = args[++k].split('=');
    if (!(key in S.DEFAULTS)) { console.error(`知らない値: ${key} (使えるのは ${Object.keys(S.DEFAULTS).join(', ')})`); process.exit(2); }
    const d = S.DEFAULTS[key], num = Number(val);
    opt.set[key] = typeof d === 'boolean' ? val === 'true' : Array.isArray(d) ? JSON.parse(val)
      : val === 'null' ? null : Number.isNaN(num) ? val : num;
  } else { console.error(`知らない引数: ${args[k]}`); process.exit(2); }
}
const base = Object.assign({}, opt.preset, opt.set);
const p0 = Object.assign({}, S.DEFAULTS, base);

// ---------------------------------------------------------------------------
//  走り方
const SHARE = 0.95;   // 容量の 95% を使い切る目標 (残り 5% は個体差と見積もりの誤差のため)
const mmss = (s) => { const t = Math.round(s); return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`; };
const mmss1 = (s) => { const t = Math.round(s * 10); const m = Math.floor(t / 600); const sec = (t % 600) / 10; return `${m}:${sec < 10 ? '0' : ''}${sec.toFixed(1)}`; };
console.log('# 鈴鹿サーキット フルコース 5.807km × 3 回タイムアタックのシミュレーション\n');
const fieldUsed = p0.fieldRatios.slice(0, Math.max(1, Math.round(p0.fieldSteps)));
console.log(`車: ${p0.massKg}kg、Crr ${p0.crr}、CdA ${p0.cdA}m²、モーター ${S.MOTOR.name}、ギア比 ${p0.gearRatio.toFixed(2)}、タイヤ外径 ${p0.tireDiameterM}m`);
console.log(`可変界磁: ${fieldUsed.length} 段 (特性図の界磁に対する割合 ${fieldUsed.map((k) => k.toFixed(3)).join(' / ')})`);
console.log(`電池: 単3 ${p0.series}直列×${p0.parallel}並列 (${p0.cellMah * p0.parallel}mAh、満充電 ${(p0.fullCellV * p0.series).toFixed(1)}V、内部抵抗 ${p0.cellOhm * 1000}mΩ/本 → ${(p0.cellOhm * p0.series / p0.parallel).toFixed(2)}Ω)`);
console.log(`ブレーカー: ${p0.breakerA}A (${p0.breakerA * 1.2}A で約 ${Math.round(p0.breakerHeatS / 0.44)} 秒で切れる近似)、ブレーキはシケインだけ (${p0.chicaneKmh}km/h)、アタックの間の待ち ${p0.waitS} 秒`);
if (p0.switch48 !== null) {
  console.log(`切り替え: 走りながら 24V と 48V (40 本直列) を切り替える (${typeof p0.switch48 === 'number' ? `${p0.switch48}km/h を超えたら 48V、${p0.switch48Down}km/h を下回ったら 24V` : '24V で力が足りないときだけ 48V'})。ブレーカーは 12V のモジュールごとに ${p0.breakerA / 2}A`);
}
console.log('');
console.log('| 走り方 | 平らな所の速さ | 1回目 | 2回目 | 3回目 | 合計 | 使った量 | 最大電流 | 最低電圧 | ブレーカー |');
console.log('|---|---|---|---|---|---|---|---|---|---|');
const results = S.strategies(base, SHARE).map((st) => ({ st, r: st.result }));
for (const { st, r } of results) {
  const laps = [0, 1, 2].map((k) => { const a = r.attacks[k]; return a ? (a.finished ? mmss(a.lapS) : `途中で停止 (${r.dnf.section})`) : '—'; });
  const peak = Math.max(...r.attacks.map((a) => a.peakA)), minV = Math.min(...r.attacks.map((a) => a.minV));
  const total = r.dnf ? '完走できず' : mmss(r.totalLapS);
  console.log(`| ${st.name} | ${st.params.cruiseKmh.toFixed(1)} km/h | ${laps.join(' | ')} | ${total} | ${r.usedMah.toFixed(0)} mAh (${(r.usedMah / r.capacityMah * 100).toFixed(0)}%) | ${peak.toFixed(1)} A | ${minV.toFixed(1)} V | ${r.trips ? `${r.trips} 回切れた` : '切れない'} |`);
}
console.log('\n## 公式セクターごとのタイム (区間1: 1,658m / 区間2: 936m / 区間3: 2,130m / 区間4: 1,084m)\n');
console.log('| 走り方 | 回 | 区間1 | 区間2 | 区間3 | 区間4 | 1周 |');
console.log('|---|---|---|---|---|---|---|');
for (const { st, r } of results) {
  for (const a of r.attacks) {
    const cols = [0, 1, 2, 3].map((k) => (a.sectors[k] ? mmss1(a.sectors[k].timeS) : '—'));
    const lap = a.finished ? mmss1(a.lapS) : `途中で停止 (${r.dnf.section})`;
    console.log(`| ${st.name} | ${a.attack}回目 | ${cols.join(' | ')} | ${lap} |`);
  }
}
console.log('\n## エネルギーの行き先 (3 回分) [Wh]\n');
console.log('| 走り方 | 空気抵抗 | 転がり抵抗 | ブレーキ | 電池の内部抵抗 | モーター | チェーン・コントローラー | 電池から出した合計 |');
console.log('|---|---|---|---|---|---|---|---|');
for (const { st, r } of results) {
  const e = r.energyWh;
  const totalWh = e.aero + e.roll + e.brake + e.battery + e.motor + e.drive + e.climbNet;
  console.log(`| ${st.name} | ${e.aero.toFixed(1)} | ${e.roll.toFixed(1)} | ${e.brake.toFixed(1)} | ${e.battery.toFixed(1)} | ${e.motor.toFixed(1)} | ${e.drive.toFixed(1)} | ${totalWh.toFixed(1)} |`);
}
const withSwitch = results.filter(({ r }) => r.switches.length);
if (withSwitch.length) {
  console.log('\n## 24V と 48V を切り替えた場所 (1 回目のアタック)\n');
  for (const { st, r } of withSwitch) {
    const list = r.switches.filter((x) => x.attack === 1).map((x) => `${x.to} (${x.section} ${Math.round(x.d)}m、${x.kmh.toFixed(0)}km/h)`);
    console.log(`- ${st.name}: 48V で走った時間 ${(r.share48 * 100).toFixed(0)}%、1 周に ${list.length} 回: ${list.join(' → ')}`);
  }
}
for (const { st, r } of results) {
  if (!r.events.length) continue;
  console.log(`\n${st.name}: ブレーカーが切れた場所`);
  for (const e of r.events.filter((x) => x.kind === 'trip')) console.log(`  - ${e.attack} 回目 ${e.section} (${Math.round(e.d)}m 地点)`);
}

// ---------------------------------------------------------------------------
//  CSV (電力計と同じ形) を書く
fs.mkdirSync(opt.out, { recursive: true });
for (const { st, r } of results) {
  const dir = path.join(opt.out, st.key);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'LOG000.CSV'), S.toCsv(r));
  fs.writeFileSync(path.join(dir, 'detail.csv'), S.toDetailCsv(r));
}
console.log(`\nCSV: ${path.relative(process.cwd(), opt.out)}/<走り方>/LOG000.CSV (電力計と同じ形。ログビューアで開ける)、detail.csv (速さ・区間・標高・ブレーカーの熱などを足した表)`);

// ---------------------------------------------------------------------------
//  ファームウェアに流す
if (opt.firmware) {
  const { r } = results[0];
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'ene1_suzuka_'));
  const bin = path.join(work, 'sim');
  execFileSync('g++', ['-std=gnu++17', '-O2', '-I', path.join(REPO, 'test/host_sim/mock'), '-o', bin, path.join(REPO, 'test/host_sim/sim.cpp')], { stdio: 'inherit' });
  const sd = path.join(opt.out, 'firmware');
  fs.rmSync(sd, { recursive: true, force: true });
  fs.mkdirSync(sd, { recursive: true });
  const lines = [`v ${r.rec.volt[0].toFixed(3)}`, 'i 0', 'setup', 'mark'];
  let lastAttack = 0;   // 各アタックのゴールの直後に LCD を表示する
  for (let k = 1; k < r.rec.t.length; k++) {
    // 速さは車輪のパルスにして速度センサーの入力 (D3) に流す
    lines.push(`v ${r.rec.volt[k].toFixed(3)}`, `i ${r.rec.i[k].toFixed(3)}`, `wheel ${(r.rec.v[k] * 3.6).toFixed(3)}`, `run_to ${Math.round(r.rec.t[k] * 1000)}`);
    const attackNow = Math.floor(r.rec.d[k] / S.LAP_M + 1e-9);
    if (attackNow > lastAttack && attackNow <= r.attacks.length) { lines.push(`say "${attackNow} 回目のゴール"`, 'lcd'); lastAttack = attackNow; }
  }
  lines.push('say "最後"', 'lcd');
  const res = spawnSync(bin, [path.join(work, 'state'), sd, 'cold'], { input: lines.join('\n') + '\n', encoding: 'utf8', maxBuffer: 1 << 26 });
  const shown = res.stdout.split('\n').filter((l) => /^==|^\s+\|/.test(l));
  console.log('\n## ファームウェアに流した結果 (LCD の表示)\n');
  console.log(shown.join('\n'));
  const logs = fs.readdirSync(sd).filter((n) => /\.CSV$/i.test(n));
  const last = fs.readFileSync(path.join(sd, logs[logs.length - 1]), 'utf8').trim().split('\n').pop().split(',');
  console.log(`\n電力計の記録: ${logs.join(', ')}、最後の行の積算 ${Number(last[4]).toFixed(1)} mAh (物理モデル ${r.meterMah.toFixed(1)} mAh)、` +
    `距離 ${(Number(last[6]) / 1000).toFixed(3)} km (物理モデルの速さを積分 ${(S.odometer(r.rec).at(-1) / 1000).toFixed(3)} km)`);
  console.log(`CSV: ${path.relative(process.cwd(), sd)}/`);
  fs.rmSync(work, { recursive: true, force: true });
  if (res.status !== 0) { console.error(res.stdout.slice(-2000)); process.exit(1); }
}
