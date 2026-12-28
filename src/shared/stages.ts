export const LATTICE_STAGE_TRACKS: readonly string[] = [
  '00 默认空白',
  '01 设计主题',
  '02 延展设计',
  '03 制作文件',
  '04 下单文件',
  '05 归档打包',
];

export function getNextLatticeStage(current: string | undefined): string {
  if (!current) {
    return LATTICE_STAGE_TRACKS[1]!;
  }
  const index = LATTICE_STAGE_TRACKS.indexOf(current);
  if (index >= 0 && index < LATTICE_STAGE_TRACKS.length - 1) {
    return LATTICE_STAGE_TRACKS[index + 1]!;
  }
  return current;
}
