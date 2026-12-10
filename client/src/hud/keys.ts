// The match HUD's key help: the help box's lines, the settings screen's key table and the minimap legend.
// The practice range has no economy: it refuses the mine, build, summon, warehouse and trade keys.

/** the help box's lines (PC keys, touch) */
export function helpLines(): { pc: [string, string][]; touch: [string, string][] } {
  return {
    pc: [
      ['操作', ' WASD 移動 ／ Shift 全力疾走 ／ Space ジャンプ ／ Q・E ステップ ／ C しゃがみ'],
      ['', '1〜8 技を選ぶ ／ 左クリック 発動 ／ Alt 照準の切替 ／ ホイール 距離'],
      ['', 'R 馬を呼ぶ・降りる ／ X（鉱脈で）採掘の開始・停止 ／ F・G 回復品 ／ T 召喚・解除 ／ B 建築 ／ Z 結晶を渡す ／ V 倉庫 ／ P 編成 ／ M 地図 ／ H・Esc 設定'],
      ['', 'Tab 無線（押したまま選んで離す） ／ K 音を消す・戻す'],
    ],
    touch: [
      ['操作', ' 左側を押して移動（端の外まで倒すと全力疾走） ／ 右側をなぞって視点 ／ ジャンプ・ステップ・しゃがむ'],
      ['', '技の枠を押すと発動（押している間 出し続ける） ／ F・G 長押しで回復品を切替 ／ 無線 で味方に呼びかけ'],
      ['', '馬・採掘・建築・召喚は右下 ／ ≡ 倉庫・受け渡し・編成・地図・音'],
    ],
  };
}

/** keys the practice range refuses (it has no economy): mine, build, summon, warehouse, trade */
export const RANGE_BLOCKED_KEYS: readonly string[] = ['KeyX', 'KeyB', 'KeyT', 'KeyV', 'KeyZ'];

/** the settings screen's key table: [key, what it does] rows (the practice range leaves out the keys it refuses) */
export function keyRows(opts: { range?: boolean } = {}): [string, string][] {
  const blocked = new Set(opts.range ? RANGE_BLOCKED_KEYS : []);
  const rows: [string, string, string?][] = [
    ['W A S D', '移動'],
    ['Shift', '全力疾走（押す間・スタミナを使う）'],
    ['Space', 'ジャンプ'],
    ['Q ・ E', 'ステップ（横へすばやく跳ぶ）'],
    ['C', 'しゃがむ'],
    ['1〜8', '技を選ぶ'],
    ['左クリック', '発動（押しっぱなしで連続）'],
    ['Alt', '照準の切替（画面中央 ／ マウス）'],
    ['ホイール', 'カメラの距離'],
    ['F ・ G', '回復品（Shift で切替）'],
    ['R', '馬を呼ぶ・降りる', 'KeyR'],
    ['X', '採掘の開始・停止（鉱脈で）', 'KeyX'],
    ['T', '召喚・解除', 'KeyT'],
    ['B', '建築', 'KeyB'],
    ['Z', '結晶を渡す', 'KeyZ'],
    ['V', '倉庫', 'KeyV'],
    ['P', opts.range ? '職業と技を選ぶ' : '編成（開戦前）'],
    ['M', '地図を大きく'],
    ['Tab', '無線（押したままマウスで選び、離して送る）'],
    ['K', '音を消す・戻す'],
    ['H ・ Esc', '設定（この画面）を開く・閉じる'],
  ];
  return rows.filter((r) => !r[2] || !blocked.has(r[2])).map(([k, t]) => [k, t]);
}

/** the minimap legend (HTML): the teams, summons, contested cells and radar */
export function minimapLegend(): string {
  return (
    '<span class="lg a">▲A</span><span class="lg b">■B</span><span class="lg s">◆召喚</span><span class="lg c">▨係争</span>' +
    '<span class="lg r sm">△レーダー</span>' +
    '<span class="lg r lgbig">△□ 枠だけ＝レーダーだけで分かる敵</span>' +
    '<span class="lg d lgbig">点線＝建築中（敵のものは最後に見た姿）</span>' +
    '<span class="lg g lgbig">◯分前＝敵の建物を最後に見てからの時間</span>' +
    '<span class="lg k sm">M拡大</span><span class="lg k lgbig">M 閉じる</span>'
  );
}
