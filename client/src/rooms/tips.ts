// The loading screen's tips: one line each,
// the controls and how a mass war is played. pickTip never shows the same line twice in a row.

export const TIPS: readonly string[] = [
  '左クリックを押しっぱなしで連続攻撃',
  '盾衛士の後ろなら矢を防げます',
  '赤い円は敵の範囲技。円の外へ',
  'Q・E のステップで、敵の技を横へかわせます',
  '1〜8 で技を選び、左クリックで発動',
  'R で馬を呼べます。遠くの戦場へは馬で',
  'M で地図を大きく。味方の集まる場所を見ましょう',
  'ひとりで突っ込まず、味方の列と一緒に進みましょう',
  '鉱脈の近くで X を押すと採掘できます',
  'H か Esc で設定。音量や揺れを変えられます',
];

/** a random tip (rand: 0..1), never `last` when there is another to show */
export function pickTip(rand: () => number, last?: string): string {
  const pool = TIPS.length > 1 && last !== undefined ? TIPS.filter((t) => t !== last) : TIPS;
  const i = Math.min(pool.length - 1, Math.max(0, Math.floor(rand() * pool.length)));
  return pool[i];
}
