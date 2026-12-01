/*
 * 鈴鹿サーキットでの Ene-1 走行シミュレーション (物理モデル)
 *   - ブラウザでは <script> で読み込む (window.SuzukaSim)。ログビューアの「鈴鹿シミュ」が使う
 *   - Node.js では require して tools/suzuka_sim/cli.mjs から使う
 *
 * 大会の形式 (2026 Ene-1 SUZUKA Challenge KV-40 特別規則): 充電式単 3 電池 40 本で、フルコース 5.807km を
 * 1st・2nd・3rd アタックの順に各 1 周走り、3 回の合計タイムで順位を決める。止まった状態からスタートする。
 *
 * コース: 特別規則 付則1 の ELEVATION 図 (標高と Curve Radius) を読み取った値。
 *   標高は図の曲線を 50m ごとに読み取り (±1m 程度)、1 周で元の高さに戻るように少しだけ補正している。
 *   カーブの位置と半径は図の破線の範囲。曲がれる速さは √(横のグリップ x g x 半径) とする。
 *
 * 車: チームの車 (総重量 70kg ドライバー込み、CFRP のモノコックとカウル、IRC EC-R 14 インチ 4.9bar、
 *   モーター M1048 24V 仕様 (自動進角・可変界磁付き)、スプロケット 20T → 60T)。モーターはメーカーの
 *   特性図 (24V、電流ごとの回転数と効率) に合わせたモデル。可変界磁はドライバーが 0 段 (弱めない) 〜 6 段の
 *   7 段で切り替え、段ごとの強さはチームの実験 (FIELD_TEST、無負荷で空転させた速さ) から出した。ここでは
 *   いちばん良い段にすぐ切り替える (弱めたときの損失は見積もり)。空気抵抗と転がり抵抗は実測がないので見積もり (DEFAULTS)。
 * 電池: 単 3 を 20 本直列 x 2 並列 (公称 24V)、1 本 20mΩ。サーキットブレーカー 10A (熱動式)。
 *   40 本直列 (公称 48V、ブレーカー 5A) は PRESETS['48v'] (cli.mjs の --preset 48v)。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.SuzukaSim = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const G = 9.81;
  const LAP_M = 5807;

  // ---------------------------------------------------------------------------
  //  コース (特別規則 付則1 ELEVATION 図から)
  // スタートからの距離 [m] と標高 [m]。最後の点は図の読み取り値 (補正前)
  const ELEVATION_RAW = [
    [0, 29.2], [50, 28.9], [100, 27.7], [150, 26.3], [200, 24.9], [250, 23.6], [300, 22.2], [350, 21.0],
    [400, 18.9], [450, 17.9], [500, 17.8], [550, 18.8], [600, 20.3], [650, 20.9], [700, 21.7], [750, 22.5],
    [800, 23.4], [850, 24.6], [900, 26.4], [950, 28.4], [1000, 31.3], [1050, 33.0], [1100, 35.3], [1150, 37.6],
    [1200, 39.2], [1250, 39.4], [1300, 38.9], [1350, 37.8], [1400, 38.1], [1450, 41.0], [1500, 44.3], [1550, 47.7],
    [1600, 50.7], [1650, 51.8], [1700, 51.8], [1750, 51.1], [1800, 50.8], [1850, 50.0], [1900, 49.2], [1950, 48.7],
    [2000, 48.0], [2050, 46.8], [2100, 45.4], [2150, 44.2], [2200, 43.8], [2250, 43.8], [2300, 43.8], [2350, 44.2],
    [2400, 45.6], [2450, 47.9], [2500, 50.6], [2550, 52.7], [2600, 54.8], [2650, 55.7], [2700, 56.1], [2750, 56.5],
    [2800, 56.8], [2850, 57.2], [2900, 57.5], [2950, 57.6], [3000, 56.9], [3050, 55.2], [3100, 53.1], [3150, 52.4],
    [3200, 53.3], [3250, 54.9], [3300, 56.1], [3350, 57.0], [3400, 57.6], [3450, 58.0], [3500, 58.0], [3550, 58.0],
    [3600, 58.0], [3650, 58.0], [3700, 57.8], [3750, 56.2], [3800, 53.1], [3850, 48.9], [3900, 46.1], [3950, 44.6],
    [4000, 44.5], [4050, 45.3], [4100, 46.5], [4150, 47.7], [4200, 48.8], [4250, 49.2], [4300, 49.4], [4350, 49.5],
    [4400, 49.7], [4450, 49.8], [4500, 50.0], [4550, 50.1], [4600, 50.2], [4650, 50.4], [4700, 50.6], [4750, 50.7],
    [4800, 50.9], [4850, 51.6], [4900, 52.4], [4950, 53.2], [5000, 54.0], [5050, 54.8], [5100, 55.2], [5150, 54.2],
    [5200, 53.1], [5250, 51.2], [5300, 47.5], [5350, 44.4], [5400, 42.0], [5450, 40.8], [5500, 38.8], [5550, 37.4],
    [5600, 36.0], [5650, 34.6], [5700, 33.2], [5750, 31.7], [5800, 30.6], [5807, 30.5],
  ];
  // 読み取りのずれ (1 周で 1.3m) を距離に比例して戻し、1 周で同じ高さにする
  const drift = ELEVATION_RAW[ELEVATION_RAW.length - 1][1] - ELEVATION_RAW[0][1];
  const ELEVATION = ELEVATION_RAW.map(([m, z]) => [m, +(z - drift * m / LAP_M).toFixed(2)]);

  // 区間の名前 (表示用)
  const SECTIONS = [
    [0, 'ホームストレート'], [350, '1コーナー'], [480, '2コーナー'], [700, 'S字'], [1400, '逆バンク'],
    [1550, 'ダンロップ'], [1950, 'デグナー'], [2220, '立体交差の下'], [2420, 'ヘアピン'], [2700, '200R'],
    [3130, 'スプーン'], [3840, 'バックストレート'], [4640, '130R'], [4950, 'シケイン'], [5180, '最終コーナー'],
    [5460, 'ホームストレート'],
  ];

  // 公式セクター (2026 KV-40 特別規則のコース図: 区間 1 = 1,658m、区間 2 = 936m、区間 3 = 2,130m、区間 4 = 1,084m。
  // 4 つの合計は 5,808m なので、区間 4 の終点を 1 周 5,807m に合わせる)
  const SECTORS = [
    { id: 1, name: '区間1', from: 0,    to: 1658,  lengthM: 1658 },
    { id: 2, name: '区間2', from: 1658, to: 2594,  lengthM: 936 },
    { id: 3, name: '区間3', from: 2594, to: 4724,  lengthM: 2130 },
    { id: 4, name: '区間4', from: 4724, to: LAP_M, lengthM: 1084 },
  ];

  // カーブ: 図の Curve Radius の範囲 [m] と半径 [m]
  const CORNERS = [
    { from: 353, to: 454, r: 100, name: '1コーナー' },
    { from: 487, to: 621, r: 60, name: '2コーナー' },
    { from: 783, to: 852, r: 70, name: 'S字' },
    { from: 880, to: 971, r: 70, name: 'S字' },
    { from: 1044, to: 1139, r: 75, name: 'S字' },
    { from: 1190, to: 1295, r: 85, name: 'S字' },
    { from: 1295, to: 1341, r: 70, name: 'S字' },
    { from: 1410, to: 1521, r: 77.5, name: '逆バンク' },
    { from: 1556, to: 1661, r: 210, name: 'ダンロップ' },
    { from: 1678, to: 1728, r: 130, name: 'ダンロップ' },
    { from: 1748, to: 1842, r: 200, name: 'ダンロップ' },
    { from: 1995, to: 2012, r: 15, name: 'デグナー 1 つ目' },
    { from: 2147, to: 2184, r: 25, name: 'デグナー 2 つ目' },
    { from: 2453, to: 2519, r: 110, name: 'ヘアピン手前' },
    { from: 2601, to: 2659, r: 20, name: 'ヘアピン' },
    { from: 2795, to: 2869, r: 200, name: '200R' },
    { from: 2871, to: 2933, r: 120, name: '200R' },
    { from: 2965, to: 3109, r: 300, name: '200R' },
    { from: 3150, to: 3345, r: 250, name: 'スプーン手前' },
    { from: 3483, to: 3547, r: 60, name: 'スプーン' },
    { from: 3547, to: 3634, r: 200, name: 'スプーン' },
    { from: 3634, to: 3725, r: 60, name: 'スプーン' },
    { from: 3725, to: 3757, r: 100, name: 'スプーン' },
    { from: 3757, to: 3814, r: 200, name: 'スプーン' },
    { from: 3862, to: 4186, r: 1000, name: 'バックストレート' },
    { from: 4653, to: 4704, r: 85, name: '130R' },
    { from: 4713, to: 4876, r: 340, name: '130R' },
    { from: 5033, to: 5095, r: 250, name: 'シケイン手前' },
    { from: 5095, to: 5107, r: 9.5, name: 'シケイン' },
    { from: 5140, to: 5167, r: 20, name: 'シケイン' },
    { from: 5198, to: 5313, r: 115, name: '最終コーナー' },
    { from: 5317, to: 5452, r: 250, name: '最終コーナー' },
  ];
  const cornerKmh = (c, p) => Math.sqrt(p.latG * G * c.r) * 3.6;

  // ---------------------------------------------------------------------------
  //  モーター M1048 (24V 仕様) — メーカーの特性図から
  //   回転数: 無負荷 1780rpm、電流 1A ごとに 9.18rpm 下がる (24V)
  //   効率: 1A で約 55%、2A で約 77%、4A で約 87%、13A 付近で最大 約 91.5%、25A で約 89.5%
  //  これを、逆起電力 + 内部の電圧降下 (回転数) と、銅損 (電流の 2 乗) + 回転に比例する損失 (効率) に分けて表す
  const MOTOR = (() => {
    const vRef = 24, nlRpm = 1780, droopRpmPerA = 9.18;
    const wRef = nlRpm * 2 * Math.PI / 60;          // 無負荷の角速度 [rad/s]
    const ke = vRef / wRef;                          // 逆起電力定数 = トルク定数 [V·s/rad = N·m/A]
    const rDroop = droopRpmPerA * 2 * Math.PI / 60 * ke;  // 回転数の下がり方から求めた内部の電圧降下 [Ω]
    const rCopper = 0.08;                            // 銅損 [Ω] (効率の曲線に合わせた値)
    const pNoLoad = 10;                              // 無負荷の損失 [W] (24V・無負荷の回転数で)
    return { name: 'M1048 (24V)', vRef, nlRpm, wRef, ke, rDroop, rCopper, pNoLoad, iFric: pNoLoad / (wRef * ke) };
  })();
  // 電流 i [A]・角速度 w [rad/s] のとき: 軸の出力 [W] と、電気の入力 [W]
  const motorOut = (i, w) => Math.max(0, MOTOR.ke * (i - MOTOR.iFric) * w);
  const motorIn = (i, w) => MOTOR.ke * w * i + MOTOR.rCopper * i * i;
  // 特性図との照合用: 24V で全開 (デューティ 100%) のときの回転数 [rpm] と効率
  function motorAt24V(i) {
    const w = (MOTOR.vRef - MOTOR.rDroop * i) / MOTOR.ke;
    return { rpm: w * 60 / (2 * Math.PI), eff: motorOut(i, w) / (MOTOR.vRef * i) };
  }

  // ---------------------------------------------------------------------------
  //  可変界磁の実験 (チーム、2026-12-01)
  //   スプロケット 20T → 60T、後輪を浮かせて空転させ (無負荷)、アクセル (ポテンショメータ) 100% で、界磁の段ごとに
  //   電池の電圧と速さを読んだ。段は 0 (弱めない) 〜 6 の 7 段。[電池の電圧 V, 速さ km/h]
  //   走る前の電池の電圧は 24V で 28.6V、48V で 58V
  const FIELD_TEST = {
    gearRatio: 60 / 20,
    tireDiameterM: 0.348,  // 速さはこの外径 (IRC EC-R 14 インチ) で出したとする (チーム: サイコンを IRC EC-R 14 インチに合わせて測った)
    v24: [[27.05, 47.5], [26.96, 49.9], [26.91, 51.2], [26.86, 53.2], [26.81, 54.3], [26.73, 57.7], [26.63, 63.3]],
    v48: [[53.08, 95.4], [52.78, 96.8], [52.44, 100.1], [52.17, 103.2], [51.67, 108.8], [50.89, 116.3], [49.30, 128.4]],
  };
  const MAX_DUTY = 0.98;   // コントローラーが出せる電圧の割合 (見積もり。DEFAULTS.maxDuty)
  // 段ごとの界磁 k (特性図の界磁 = 1 に対する割合)。このモデルで無負荷・全開のとき
  // (逆起電力 = 電池の電圧 x デューティ - 内部の電圧降下 x 摩擦の電流) に、実験と同じ速さになる k を出す
  const fieldFromTest = (rows) => rows.map(([volt, kmh]) => {
    const w = kmh / 3.6 / (FIELD_TEST.tireDiameterM / 2) * FIELD_TEST.gearRatio;   // モーターの角速度 [rad/s]
    return +((MAX_DUTY * volt - MOTOR.rDroop * MOTOR.iFric) / (MOTOR.ke * w)).toFixed(4);
  });
  // 24V: 0.9033 0.8570 0.8337 0.8008 0.7831 0.7348 0.6673 (0 段でも特性図より約 11% 速く回る。6 段で 0 段の約 1.35 倍)
  // 48V: 0.8834 0.8657 0.8317 0.8026 0.7540 0.6947 0.6096 (6 段で 0 段の約 1.45 倍。24V と少し違う)
  const FIELD = { v24: fieldFromTest(FIELD_TEST.v24), v48: fieldFromTest(FIELD_TEST.v48) };

  // ニッケル水素電池 1 本の開放電圧 [V] (放電した割合 → 電圧)。エネループの放電特性の形に合わせた近似。
  // 最初の点 (満充電) は DEFAULTS.fullCellV で置き換える。容量を超えて使うと電圧が急に落ちる (1.0 より先)
  const OCV = [[0, 1.36], [0.05, 1.30], [0.2, 1.27], [0.5, 1.24], [0.8, 1.20], [0.9, 1.16], [0.95, 1.10], [1, 1.0], [1.04, 0.8], [1.08, 0.5]];

  const DEFAULTS = {
    // 車とドライバー
    massKg: 70,            // 総重量 (ドライバー込み)
    crr: 0.003,            // 転がり抵抗係数 (エコラン用 IRC EC-R。上位チーム並みの見積もり)
    cdA: 0.05,             // 空気抵抗係数 x 前面投影面積 [m^2] (CFRP カウル。上位チーム並みの見積もり)
    airDensity: 1.2,       // [kg/m^3]
    latG: 0.7,             // カーブで出せる横の加速度 [g]
    tireDiameterM: 0.348,  // IRC EC-R 14 インチの外径 (チーム。14x1.75 = ETRTO 47-254 として 254 + 2 x 47 = 348mm。太さは見積もり)
    gearRatio: 60 / 20,    // ドリブン 60T / ドライブ 20T (チーム、2026-12-01。前は 25T)
    chainEff: 0.97,        // チェーンの効率
    ctrlEff: 0.97,         // モーターコントローラーの効率
    motorMaxA: 30,         // コントローラーがモーターに流す電流の上限 [A] (発進の力を決める)
    maxDuty: MAX_DUTY,     // コントローラーが出せる電圧の割合
    // 可変界磁はドライバーが 0 段 (弱めない) 〜 6 段の 7 段で切り替える (チーム)。段ごとの界磁は 24V での実験
    // (FIELD_TEST、2026-12-01) から出した値 (特性図の界磁に対する割合)。6 段目で回転数は 0 段の約 1.35 倍まで。
    // シミュレーションは、いちばん良い段にすぐ切り替える運転
    fieldRatios: FIELD.v24,
    fieldSteps: 7,         // fieldRatios の段のうち、0 段から何段まで使うか (1 なら界磁を弱めない)
    fieldLoss: 0,          // 界磁を弱めたときに増える銅損の割合 (弱めた分 x この値だけ増える)。根拠がないので 0 (2026-11-30 に 2.0 から変えた)
    // 惰性のとき (電流 0) もモーターがチェーンで回されると、鉄損と軸受けの摩擦がブレーキになる。
    // 特性図の無負荷の損失 (24V・1780rpm で約 10W) から、モーター軸で約 0.054N·m の引きずりとする。
    // ワンウェイクラッチで切り離すなら false。コギングは 1 回転で打ち消し合うので、平均の抵抗には入れない
    motorDragWhenCoasting: true,
    // 電池 (充電式単 3 x 40 本 = 20 本直列 x 2 並列、公称 24V)
    series: 20, parallel: 2,
    fullCellV: 1.43,       // 満充電で走る前の 1 本の電圧 [V] (チーム: 24V の初期電圧 28.6V ÷ 20 本)。OCV の表の最初の点
    cellMah: 1900,         // 1 本の容量 [mAh] (エネループ スタンダードの最小容量)
    cellOhm: 0.020,        // 1 本の内部抵抗 [Ω] (20 本直列 x 2 並列で組電池は 0.2Ω)
    cutoffCellV: 0.95,     // これより電圧が下がるとコントローラーが電流を絞る [V/本]
    maxCurrentA: 10,       // 電池から取る電流の上限 [A]。ブレーカーの定格に合わせる
    // サーキットブレーカー (熱動式)。定格を超えた分 ((I/定格)^2 - 1) を時間で積み、breakerHeatS に達すると
    // 切れる。チームの見立て「12A なら 1 分くらい耐える」に合わせ、12A で 60 秒 (15A で約 21 秒、20A で約 9 秒)。
    // 定格より下では冷える (0A なら breakerCoolS で元に戻る)
    breakerA: 10,
    breakerHeatS: 26.4,    // = ((12/10)^2 - 1) x 60 秒
    breakerCoolS: 30,      // 定格以下で冷えて元に戻るまでの時間の目安
    breakerResetS: 60,     // 切れたら止まって、冷えてから入れ直すまでの時間 [s]
    // 走りながら電池の組み方を 24V (20 本直列 x 2 並列) と 48V (40 本直列) で切り替える (直並列の切り替え)。
    // null なら切り替えない。数字なら、速さがこれ [km/h] を超えたら 48V にし、switch48Down [km/h] を下回ったら 24V に戻す。
    // 'best' なら、24V で欲しい力が出ないときだけ 48V にする (切り替えがとても多い。比べる用)。
    // 24V の組み方 (既定) から使う。ブレーカーは 12V のモジュール (10 本直列) ごとに付け (規則書 第15条のセレクター式の例)、
    // 電池 1 本に流れる電流の上限はどちらの組み方でも同じ (24V で 10A = 48V で 5A)。48V のときの界磁の段は 48V の実験の値
    switch48: null,
    switch48Down: 35,
    // 上りだけ電流を増やす走り方: 勾配が boostGrade より急な上りで、ブレーカーの熱が boostHeatMax (0〜1) より
    // 少ない間だけ、電池の電流を boostA まで流す (null なら増やさない)
    boostA: null,
    boostGrade: 0.02,
    boostHeatMax: 0.8,
    // 下りで冷ます: 勾配が downhillGrade より急な下りでは、電池の電流を downhillA までに絞る (null なら絞らない)
    downhillA: null,
    downhillGrade: -0.01,
    // ドライバー
    cruiseKmh: 120,        // 平らな所で保つ速さ (大きくすると、出せる限りの全開)
    accel: 1.0,            // 目標の速さまでの加速 [m/s^2] (モーターの力で頭打ちになる)
    brakeDecel: 2.5,       // シケイン手前のブレーキ [m/s^2]
    // チームの運転: ブレーキは最後のシケインだけで、シケインは 40km/h で曲がる。ほかのカーブと下りでは
    // ブレーキを使わない。デグナーなどは図の半径 (R15 など) より大きく回る走行ラインなので減速しない。
    // false にすると、すべてのカーブを図の半径と latG から決まる速さまで落とす
    brakeOnlyAtChicane: true,
    chicaneKmh: 40,
    maxCoastKmh: 85,       // brakeOnlyAtChicane が false のとき、下りで出してよい速さ
    holdOnClimb: true,     // 上りでも速さを保とうとする
    coastBelowGrade: null, // この勾配より急な下り (例 -0.01 = -1%) ではアクセルを戻して惰性で走る (null = 戻さない)
    // 大会
    attacks: 3,            // タイムアタックの回数
    flyingStartKmh: 0,     // スタートラインを通るときの速さ (0 = 止まった状態から)
    waitS: 120,            // アタックの間の待ち時間 (電流 0) [s]。実際より短くしている
    dt: 0.05,              // 計算と記録の刻み [s] (電力計の記録間隔と同じ)
  };

  // 電池の組み方 (cli.mjs の --preset)。'48v' は 40 本直列 x 1 並列 (公称 48V): ブレーカーは規則書 第15条の例の図と
  // 同じ 5A (24V の 10A と同じ 240W、電池 1 本に流れる電流も同じ)、満充電の電圧は 58V ÷ 40 本 (チーム)、
  // 界磁の段は 48V での実験の値。ブレーカーの切れ方は定格に対する割合で同じとした (6A で約 1 分。見積もり)
  const PRESETS = {
    '24v': {},
    '48v': { series: 40, parallel: 1, maxCurrentA: 5, breakerA: 5, fullCellV: 1.45, fieldRatios: FIELD.v48 },
  };

  function interp(table, x) {
    if (x <= table[0][0]) return table[0][1];
    for (let k = 1; k < table.length; k++) {
      if (x <= table[k][0]) {
        const [x0, y0] = table[k - 1], [x1, y1] = table[k];
        return y0 + (y1 - y0) * (x - x0) / (x1 - x0);
      }
    }
    return table[table.length - 1][1];
  }
  const wrap = (d) => ((d % LAP_M) + LAP_M) % LAP_M;
  const elevationAt = (d) => interp(ELEVATION, wrap(d));
  const gradeAt = (d) => (elevationAt(d + 2) - elevationAt(d - 2)) / 4;
  function sectionAt(d) {
    let name = SECTIONS[0][1];
    for (const [from, n] of SECTIONS) if (wrap(d) >= from) name = n;
    return name;
  }
  function sectorAt(d) {
    const m = wrap(d);
    for (const s of SECTORS) if (m < s.to) return s.id;
    return SECTORS[SECTORS.length - 1].id;
  }

  // シケイン (R9.5 から R20 まで) の範囲
  const CHICANE = { from: 5095, to: 5167 };

  // 距離 d (1 周の中) で出してよい速さ [m/s] (この先のカーブに間に合うブレーキも考える)
  function speedLimit(d, p) {
    if (p.brakeOnlyAtChicane) {
      const cap = p.chicaneKmh / 3.6;
      if (d >= CHICANE.from && d <= CHICANE.to) return cap;
      if (d < CHICANE.from) return Math.sqrt(cap * cap + 2 * p.brakeDecel * (CHICANE.from - d));
      return Infinity;
    }
    let lim = p.maxCoastKmh / 3.6;
    for (const c of CORNERS) {
      const cap = cornerKmh(c, p) / 3.6;
      if (cap >= lim) continue;
      if (d >= c.from && d <= c.to) lim = Math.min(lim, cap);
      else if (d < c.from) lim = Math.min(lim, Math.sqrt(cap * cap + 2 * p.brakeDecel * (c.from - d)));
    }
    return lim;
  }

  function battery(p) {
    const capAh = p.cellMah * p.parallel / 1000;
    const R = p.cellOhm * p.series / p.parallel;
    const table = [[0, p.fullCellV]].concat(OCV.slice(1));
    return { capAh, R, ocv: (usedAh) => p.series * interp(table, Math.min(1.08, usedAh / capAh)) };
  }

  // 使う界磁の段 (0 段から fieldSteps 段ぶん)
  const fieldList = (p) => p.fieldRatios.slice(0, Math.max(1, Math.round(p.fieldSteps)));

  // 電池の組み方 (切り替えるときは 24V と 48V の 2 つ)。電池は同じ 40 本なので、使った量は「24V の組み方に直した Ah」で数え、
  // 組み方 m では Ah・電流の上限・ブレーカーにかかる電流を 並列の数 の比で読み替える
  function packModes(p) {
    const base = { name: `${Math.round(p.series * 1.2)}V`, p, bat: battery(p) };
    if (p.switch48 === null || p.switch48 === undefined) return [base];
    if (p.series !== 20 || p.parallel !== 2) throw new Error('switch48 は 24V (20 本直列 x 2 並列) の組み方から使う');
    const p48 = Object.assign({}, p, { series: 40, parallel: 1, fieldRatios: PRESETS['48v'].fieldRatios });
    return [base, { name: '48V', p: p48, bat: battery(p48) }];
  }

  // 駆動: 欲しいタイヤの力 fWant [N]、速さ v [m/s] のとき、実際の力・電池の電流・モーター電流を求める。
  // 界磁の段 k (特性図の界磁 = 1 に対する割合) は、いちばん大きな力が出るものを選ぶ (ドライバーがすぐに切り替える)。
  // 欲しい力が出るなら、いちばん強い界磁 (効率がよい) のままにする。
  // モーター電流は「欲しい電流」「電池の電流の上限」「電圧の上限 (逆起電力 + 内部の電圧降下 ≦ 電池の電圧 x デューティ)」
  // のいちばん小さいもの。電池の電圧は電流で下がるので、上限は電池の式と合わせて解く (式で解くので、くり返しはない)
  function drive(fWant, v, usedAh, bat, p, capA) {
    const rw = p.tireDiameterM / 2;
    const w = Math.max(v / rw * p.gearRatio, 1e-3);          // モーターの角速度
    const ocv = bat.ocv(usedAh), vCut = p.cutoffCellV * p.series, R = bat.R, eta = p.ctrlEff;
    const toTorque = rw / (p.gearRatio * p.chainEff);
    const ibCap = Math.min(capA, Math.max(0, (ocv - vCut) / R));
    const ks = fieldList(p);
    let best = { force: 0, ib: 0, vb: ocv, im: 0, k: ks[0], step: 0 };
    for (let s = 0; s < ks.length; s++) {
      const k = ks[s];
      // 無負荷の損失 (おもに鉄損) は界磁が弱いほど小さい: 引きずりのトルクも k 倍 (摩擦の電流は変わらない。見積もり)
      const ke = MOTOR.ke * k, rc = MOTOR.rCopper * (1 + p.fieldLoss * (1 - k / ks[0])), iF = MOTOR.iFric;
      const e = ke * w, d = p.maxDuty, r = MOTOR.rDroop;
      const imWant = Math.min(fWant * toTorque / ke + iF, p.motorMaxA);
      // 電池の電流の上限: rc·i^2 + e·i = ibCap·(ocv - R·ibCap)·eta
      const c = ibCap * (ocv - R * ibCap) * eta;
      const imCur = (-e + Math.sqrt(e * e + 4 * rc * c)) / (2 * rc);
      // 電圧の上限: i = (d·V - e) / r と、電池 V·(ocv - V)/R·eta = e·i + rc·i^2 を合わせた V の 2 次式 (大きい方の解)
      const qa = -eta / R - rc * d * d / (r * r);
      const qb = eta * ocv / R - e * d / r + 2 * rc * d * e / (r * r);
      const qc = e * e / r - rc * e * e / (r * r);
      const disc = qb * qb - 4 * qa * qc;
      const imVolt = disc < 0 ? 0 : (d * ((-qb - Math.sqrt(disc)) / (2 * qa)) - e) / r;
      const im = Math.max(0, Math.min(imWant, imCur, imVolt));
      const pw = e * im + rc * im * im;
      const ib = (ocv - Math.sqrt(Math.max(0, ocv * ocv - 4 * R * pw / eta))) / (2 * R);
      const vb = ocv - ib * R;
      const force = im > iF ? ke * (im - iF) / toTorque : 0;
      if (force > best.force + 1e-6) best = { force, ib, vb, im, k, step: s };
      if (force >= fWant - 1e-6) break;          // 欲しい力が出るなら、界磁は弱めない (効率がよい)
    }
    return best;
  }

  // 走行を計算する。戻り値は 50ms ごとの記録と、アタックごとのまとめ
  function simulate(params) {
    const p = Object.assign({}, DEFAULTS, params || {});
    const bat = battery(p);
    const modes = packModes(p), P0 = p.parallel;
    let mode = modes[0];                                  // いまの組み方
    const switches = [];                                  // 切り替えた場所
    let time48 = 0, driveS = 0;
    const rec = { t: [], d: [], v: [], elev: [], i: [], volt: [], q: [], sector: [], section: [], heat: [], im: [], field: [], step: [], pack: [], attack: [], phase: [] };
    let curAttack = 1, phase = '走行';
    const attacks = [], events = [], brakeBySection = {};
    const loss = { aero: 0, roll: 0, brake: 0, battery: 0, motor: 0, chain: 0, ctrl: 0, climb: 0 };
    // usedAh は 24V の組み方に直した使った量 (電池の残りを決める)、meterAh は電力計が数える量 (電池から流れた電流の積算)。
    // 切り替えなければ同じ
    let t = 0, usedAh = 0, meterAh = 0, dnf = null, heat = 0, tripped = false, trips = 0;
    const ocvNow = () => mode.bat.ocv(usedAh * mode.p.parallel / P0);
    const dt = p.dt;
    // k・step は界磁と段 (電流を流していないときは null)
    const record = (dAbs, v, i, volt, im, k, step) => {
      rec.t.push(+t.toFixed(3)); rec.d.push(dAbs); rec.v.push(v); rec.elev.push(elevationAt(dAbs));
      rec.i.push(i); rec.volt.push(volt); rec.q.push(meterAh * 1000); rec.sector.push(sectorAt(dAbs)); rec.section.push(sectionAt(dAbs));
      rec.heat.push(heat / p.breakerHeatS); rec.im.push(im); rec.field.push(k === undefined ? null : k); rec.step.push(step === undefined ? null : step);
      rec.pack.push(Math.round(mode.p.series * 1.2)); rec.attack.push(curAttack); rec.phase.push(phase);
    };
    const breakerStep = (i) => {
      const x = (i / p.breakerA) ** 2 - 1;
      heat = x > 0 ? heat + x * dt : Math.max(0, heat - p.breakerHeatS / p.breakerCoolS * dt * Math.min(1, -x));
      if (heat >= p.breakerHeatS) { tripped = true; heat = p.breakerHeatS; }
    };
    const idle = (seconds, dAbs) => {
      for (let s = 0; s < seconds; s += dt) { t += dt; breakerStep(0); record(dAbs, 0, 0, ocvNow(), 0); }
    };

    for (let a = 0; a < p.attacks && !dnf; a++) {
      curAttack = a + 1; phase = '走行';
      let d = 0, v = p.flyingStartKmh / 3.6, stuck = 0, peakA = 0, minV = Infinity;
      const t0 = t, q0 = usedAh;
      const sectors = [];
      let secIdx = 0, secT0 = t0, secQ0 = q0;
      while (d < LAP_M) {
        const grade = gradeAt(d);
        const fGrav = p.massKg * G * grade;
        const fRoll = p.crr * p.massKg * G;
        const fAero = 0.5 * p.airDensity * p.cdA * v * v;
        const fRes = fGrav + fRoll + fAero;
        const lim = speedLimit(d, p);
        let fWant = 0, brake = 0;
        if (tripped) {
          // ブレーカーが切れた: 惰性で止まり、冷えるのを待って入れ直す
          if (v < 0.05) {
            events.push({ t, attack: a + 1, d, section: sectionAt(d), kind: 'reset' });
            phase = 'ブレーカー復帰待ち';
            for (let s = 0; s < p.breakerResetS; s += dt) { t += dt; heat = Math.max(0, heat - p.breakerHeatS / p.breakerCoolS * dt); record(a * LAP_M + d, 0, 0, ocvNow(), 0); }
            phase = '走行';
            tripped = false; heat = 0;
            continue;
          }
          brake = 0.5 * p.massKg;
        } else if (v > lim + 0.05) {
          brake = p.brakeDecel * p.massKg;                  // カーブの手前でブレーキ
        } else {
          const target = Math.min(p.cruiseKmh / 3.6, lim);
          if (v < target - 0.05) fWant = p.massKg * Math.min(p.accel, (target - v) / 1.0) + fRes;
          else if (v > target + 0.05) fWant = 0;            // 下りでついた速さは、惰性で目標まで落とす
          else fWant = fRes;                                // 速さを保つ
          if (!p.holdOnClimb && grade > 0.005) fWant = Math.min(fWant, fRoll + fAero);
          if (p.coastBelowGrade !== null && grade < p.coastBelowGrade) fWant = 0;
          fWant = Math.max(0, fWant);
        }
        const boosting = p.boostA !== null && grade > p.boostGrade && heat < p.boostHeatMax * p.breakerHeatS;
        let capA = boosting ? Math.max(p.boostA, p.maxCurrentA) : p.maxCurrentA;
        if (p.downhillA !== null && grade < p.downhillGrade) capA = Math.min(capA, p.downhillA);
        // 組み方を決める (切り替えるとき)。数字のときは速さで、'best' のときは 24V で力が足りないときだけ 48V
        let cands = [mode];
        if (modes.length > 1) {
          if (typeof p.switch48 === 'number') {
            const kmh = v * 3.6;
            if (mode === modes[0] && kmh > p.switch48) cands = [modes[1]];
            else if (mode === modes[1] && kmh < p.switch48Down) cands = [modes[0]];
          } else if (fWant > 0) cands = modes;              // 'best': 電流を流さない間は組み方を変えない
        }
        let dr = { force: 0, ib: 0, vb: ocvNow(), im: 0, k: null, step: null }, use = cands[0];
        if (fWant > 0) {
          let best = null;
          for (const m of cands) {
            const Pm = m.p.parallel;
            const r = drive(fWant, v, usedAh * Pm / P0, m.bat, m.p, capA * Pm / P0);
            if (!best || r.force > best.r.force + 1e-6) best = { r, m };
            if (r.force >= fWant - 1e-6) break;          // 24V で足りるなら 24V のまま
          }
          dr = best.r; use = best.m;
        }
        if (use !== mode) {
          switches.push({ t, attack: a + 1, d, section: sectionAt(d), kmh: v * 3.6, to: use.name });
          mode = use;
          if (fWant <= 0) dr.vb = ocvNow();
        }
        if (fWant > 0) { driveS += dt; if (mode !== modes[0]) time48 += dt; }
        let fMotor = Math.min(dr.force, fWant);
        // 電流を流していないときの、モーターの引きずり (惰性・ブレーキ中)
        if (dr.ib <= 0 && p.motorDragWhenCoasting && v > 0.05) {
          fMotor = -MOTOR.ke * MOTOR.iFric * p.gearRatio / (p.tireDiameterM / 2) / p.chainEff;
        }
        const i = dr.ib, volt = dr.vb;
        const iBase = i * P0 / mode.p.parallel;          // 24V の組み方に直した電流 (電池 1 本に流れる電流 x 2)
        const wasTripped = tripped;
        breakerStep(iBase);
        if (tripped && !wasTripped) { trips++; events.push({ t, attack: a + 1, d, section: sectionAt(d), kind: 'trip', current: i }); }
        const acc = (fMotor - fRes - brake) / p.massKg;
        const vNew = Math.max(0, v + acc * dt);
        const ds = (v + vNew) / 2 * dt;
        // エネルギーの行き先 [J]
        loss.aero += fAero * ds; loss.roll += fRoll * ds; loss.climb += fGrav * ds; loss.brake += brake * ds;
        if (brake > 0) { const sec = sectionAt(d); brakeBySection[sec] = (brakeBySection[sec] || 0) + brake * ds / 3600; }
        loss.battery += i * i * mode.bat.R * dt;
        const pBat = volt * i, pMotorIn = pBat * p.ctrlEff, pWheel = fMotor * (v + vNew) / 2;
        loss.ctrl += (pBat - pMotorIn) * dt;
        if (fMotor >= 0) {
          loss.chain += (pWheel / p.chainEff - pWheel) * dt;
          loss.motor += Math.max(0, pMotorIn - pWheel / p.chainEff) * dt;
        } else {
          loss.motor += -pWheel * dt;                     // 惰性のときのモーターの引きずり
        }
        const dPrev = d, tPrev = t, qPrev = usedAh;
        v = vNew; d += ds; t += dt;
        usedAh += iBase * dt / 3600;
        meterAh += i * dt / 3600;
        while (secIdx < SECTORS.length && d >= SECTORS[secIdx].to) {
          const sec = SECTORS[secIdx];
          const frac = d > dPrev ? (sec.to - dPrev) / (d - dPrev) : 1;
          const tCross = tPrev + (t - tPrev) * frac;
          const qCross = qPrev + (usedAh - qPrev) * frac;
          const timeS = tCross - secT0;
          sectors.push({
            id: sec.id, name: sec.name, startT: secT0, endT: tCross, timeS,
            avgKmh: ((sec.to - sec.from) / timeS) * 3.6, mAh: (qCross - secQ0) * 1000,
          });
          secT0 = tCross; secQ0 = qCross; secIdx++;
        }
        peakA = Math.max(peakA, i); minV = Math.min(minV, volt);
        record(a * LAP_M + d, v, i, volt, dr.im, dr.ib > 0 ? dr.k : null, dr.ib > 0 ? dr.step : null);
        stuck = v < 0.3 && !tripped ? stuck + dt : 0;
        if (stuck > 20) { dnf = { attack: a + 1, d, section: sectionAt(d), reason: '電池の電圧が下がり、上りで止まった' }; break; }
      }
      attacks.push({
        attack: a + 1, finished: !dnf, startT: t0, lapS: t - t0, avgKmh: (Math.min(d, LAP_M) / (t - t0)) * 3.6,
        mAh: (usedAh - q0) * 1000, peakA, minV, sectors,
      });
      if (dnf) break;
      // ゴール後: ブレーキで止まって待つ
      phase = 'ゴール後';
      while (v > 0) { v = Math.max(0, v - 1.5 * dt); d += v * dt; t += dt; breakerStep(0); record(a * LAP_M + Math.min(d, LAP_M + 200), v, 0, ocvNow(), 0); }
      phase = 'アタックの間';
      if (a < p.attacks - 1) idle(p.waitS, (a + 1) * LAP_M);
    }
    const toWh = (j) => j / 3600;
    return {
      params: p, rec, attacks, dnf, events, trips, brakeBySection,
      usedMah: usedAh * 1000, capacityMah: bat.capAh * 1000, meterMah: meterAh * 1000,
      switches, share48: driveS > 0 ? time48 / driveS : 0,
      totalLapS: attacks.reduce((s, x) => s + (x.finished ? x.lapS : 0), 0),
      energyWh: {
        aero: toWh(loss.aero), roll: toWh(loss.roll), brake: toWh(loss.brake), battery: toWh(loss.battery),
        motor: toWh(loss.motor), drive: toWh(loss.chain + loss.ctrl), climbNet: toWh(loss.climb),
      },
    };
  }

  // 3 回のアタックで、容量の share (0〜1) をちょうど使い切る平らな所の速さ [km/h] を探す。
  // 探す間は刻みを粗くして速くし、最後に細かい刻みで確かめて詰める
  function findCruise(params, share) {
    const fits = (kmh, dt) => {
      const r = simulate(Object.assign({}, params, { cruiseKmh: kmh, dt }));
      return !r.dnf && r.usedMah <= share * r.capacityMah;
    };
    let lo = 15, hi = 120;
    if (fits(hi, 0.2)) return hi;
    while (hi - lo > 0.1) { const mid = (lo + hi) / 2; if (fits(mid, 0.2)) lo = mid; else hi = mid; }
    const dt = (params && params.dt) || DEFAULTS.dt;
    while (lo > 15 && !fits(lo, dt)) lo -= 0.1;
    return Math.round(lo * 10) / 10;
  }

  // 1 周の目標タイム lapS [s] で 3 回走れるかを調べる (いちばん遅い周が目標に届く速さを探す)
  function forLapTime(params, lapS) {
    const run = (kmh, dt) => simulate(Object.assign({}, params, { cruiseKmh: kmh, dt }));
    const slowest = (r) => (r.dnf ? Infinity : Math.max(...r.attacks.map((a) => a.lapS)));
    let lo = 15, hi = 120;
    while (hi - lo > 0.1) { const mid = (lo + hi) / 2; if (slowest(run(mid, 0.2)) <= lapS) hi = mid; else lo = mid; }
    const r = run(hi, (params && params.dt) || DEFAULTS.dt);
    return { cruiseKmh: hi, result: r, lapOk: slowest(r) <= lapS + 0.5, shareUsed: r.usedMah / r.capacityMah, bestLapS: slowest(r), trips: r.trips };
  }

  // 目標タイムを 95% の電池で、ブレーカーを落とさずに出すには、空気抵抗 (CdA) がいくつ以下ならよいか
  function maxCdAFor(params, lapS, share) {
    share = share || 0.95;
    const ok = (cdA) => {
      const f = forLapTime(Object.assign({}, params, { cdA, dt: 0.2 }), lapS);
      return f.lapOk && f.shareUsed <= share && f.trips === 0;
    };
    let lo = 0.02, hi = 0.3;
    if (!ok(lo)) return null;
    while (hi - lo > 0.002) { const mid = (lo + hi) / 2; if (ok(mid)) lo = mid; else hi = mid; }
    return lo;
  }

  // 上りだけ電流を増やす走り方の組み合わせを探す。ブレーカーが切れず、電池が share 以下で、3 回の合計が
  // いちばん短いもの。戻り値は { params, result, tried }
  function optimizeBoost(params, share) {
    share = share || 0.95;
    const base = Object.assign({}, params || {});
    const sc = Object.assign({}, DEFAULTS, base).maxCurrentA / 10;   // 電流は 10A のときの値を定格に合わせて読み替える
    const ok = (r) => !r.dnf && r.trips === 0 && r.usedMah <= share * r.capacityMah;
    let best = null, tried = 0;
    const consider = (x) => {
      const r = simulate(Object.assign({}, base, x, { dt: 0.2 }));
      tried++;
      if (ok(r) && (!best || r.totalLapS < best.coarse)) best = { x, coarse: r.totalLapS };
    };
    consider({});
    for (const boostA of [11, 12, 13, 14, 16, 18]) for (const boostGrade of [0.01, 0.02, 0.03, 0.045])
      for (const boostHeatMax of [0.6, 0.85]) for (const downhillA of [null, 8, 5])
        consider({ boostA: boostA * sc, boostGrade, boostHeatMax, downhillA: downhillA === null ? null : downhillA * sc });
    const result = simulate(Object.assign({}, base, best.x));
    return { params: best.x, result, tried, ok: ok(result) };
  }

  // ログビューア用: 走り方を比べる (全開・上りだけ増やす・控えめ・定格の 1.2 倍で全開)。
  // 増やす電流はブレーカーの定格の 1.2 倍 (10A なら 12A、48V の 5A なら 6A。どちらも約 1 分で切れる)
  function strategies(params, share) {
    share = share || 0.95;
    const base = Object.assign({}, params || {});
    const p = Object.assign({}, DEFAULTS, base);
    const cEco = findCruise(base, 0.8);
    const up = Math.round(p.breakerA * 1.2 * 10) / 10;
    const boost = { cruiseKmh: 120, boostA: up, boostGrade: 0.02, boostHeatMax: 0.85 };
    const list = [
      { key: 'full', name: `${p.maxCurrentA}A 全開`, note: `電池から ${p.maxCurrentA}A まで、出せる限り`, params: { cruiseKmh: 120 } },
      { key: 'boost', name: `上りだけ ${up}A`, note: `勾配 2% より急な上りで、ブレーカーの熱が 85% になるまで ${up}A`, params: boost },
    ];
    // 24V の組み方なら、走りながら 48V に切り替える走り方も比べる (全開。50km/h を超えたら 48V、35km/h を下回ったら 24V)
    if (p.series === 20 && p.parallel === 2 && (p.switch48 === null || p.switch48 === undefined)) {
      list.push({ key: 'switch', name: '24V・48V 切り替え', note: '全開。50km/h を超えたら 48V (40 本直列)、35km/h を下回ったら 24V に戻す',
        params: { cruiseKmh: 120, switch48: 50, switch48Down: 35 } });
    }
    if (cEco < 120) list.push({ key: 'eco', name: '控えめ', note: `容量の 80% を使う速さ (${cEco} km/h まで)`, params: { cruiseKmh: cEco } });
    list.push({ key: 'over12', name: `${up}A 全開`, note: `ずっと ${up}A (ブレーカー ${p.breakerA}A は ${up}A で約 1 分で切れる)`, params: { cruiseKmh: 120, maxCurrentA: up } });
    return list.map((st) => Object.assign(st, { result: simulate(Object.assign({}, base, st.params)) }));
  }

  // 車輪が回った距離 [m] (速さの積分)。電力計の速度センサーが数える距離と同じもの。
  // rec.d はコース上の位置なので、ゴール後に止まるまでの分を数えず、アタックごとにスタート位置へ戻る
  function odometer(rec) {
    const out = new Float64Array(rec.t.length);
    for (let k = 1; k < rec.t.length; k++) out[k] = out[k - 1] + (rec.v[k] + rec.v[k - 1]) / 2 * (rec.t[k] - rec.t[k - 1]);
    return out;
  }

  // ログビューアや電力計と同じ形の CSV (電力計の記録と同じ列。速さと距離は速度センサーの列)
  function toCsv(result, from, to) {
    const r = result.rec, odo = odometer(r);
    const out = ['time_s,voltage_V,current_A,power_W,charge_mAh,speed_kmh,distance_m'];
    for (let k = from || 0; k < (to || r.t.length); k++) {
      const i = r.i[k], v = r.volt[k];
      out.push(`${r.t[k].toFixed(3)},${v.toFixed(3)},${i.toFixed(3)},${(v * i).toFixed(2)},${r.q[k].toFixed(2)},${(r.v[k] * 3.6).toFixed(2)},${odo[k].toFixed(1)}`);
    }
    return out.join('\n') + '\n';
  }

  // 詳しい CSV (表計算ソフト用)。電力計の列に、シミュレーションだけにある値を足す。
  // Excel で日本語が化けないよう、先頭に BOM を付ける
  function toDetailCsv(result) {
    const r = result.rec;
    const head = ['time_s', 'attack', 'phase', 'lap_distance_m', 'sector', 'section', 'elevation_m', 'grade_pct', 'speed_kmh',
      'voltage_V', 'current_A', 'power_W', 'charge_mAh', 'motor_current_A', 'field_pct', 'field_step', 'pack_V', 'breaker_heat_pct'];
    const out = ['\ufeff' + head.join(',')];
    for (let k = 0; k < r.t.length; k++) {
      const lapD = Math.max(0, Math.min(r.d[k] - (r.attack[k] - 1) * LAP_M, LAP_M));
      const running = r.phase[k] === '走行';
      out.push([
        r.t[k].toFixed(3), r.attack[k], r.phase[k], lapD.toFixed(1), running ? r.sector[k] : '', r.section[k], r.elev[k].toFixed(2),
        running ? (gradeAt(r.d[k]) * 100).toFixed(2) : '', (r.v[k] * 3.6).toFixed(2), r.volt[k].toFixed(3),
        r.i[k].toFixed(3), (r.volt[k] * r.i[k]).toFixed(2), r.q[k].toFixed(2), r.im[k].toFixed(2),
        r.field[k] === null ? '' : (r.field[k] * 100).toFixed(1), r.step[k] === null ? '' : r.step[k], r.pack[k], (r.heat[k] * 100).toFixed(1),
      ].join(','));
    }
    return out.join('\n') + '\n';
  }

  return {
    LAP_M, ELEVATION, SECTIONS, SECTORS, CORNERS, MOTOR, FIELD_TEST, FIELD, DEFAULTS, PRESETS, elevationAt, gradeAt, sectionAt, sectorAt, speedLimit, cornerKmh,
    motorAt24V, simulate, findCruise, forLapTime, maxCdAFor, optimizeBoost, strategies, odometer, toCsv, toDetailCsv,
  };
});
