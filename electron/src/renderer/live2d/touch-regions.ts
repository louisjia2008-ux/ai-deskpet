export type TouchRegion = 'head' | 'mascot' | 'body';

const HEAD = /^(?:hitarea)?(?:head|face|fronthair|bangs|头|頭|脸|顔|前发|前髪|前髮|兽耳)$/iu;
const MASCOT = /^(?:hitarea)?(?:qiuqiu|mascot|球球|小猫|小貓|头顶宠物)$/iu;

export function namedRegion(name: string): TouchRegion {
  const normalized = name.replace(/[ _-]/gu, '');
  if (MASCOT.test(normalized)) return 'mascot';
  return HEAD.test(normalized) ? 'head' : 'body';
}

interface PartTree {
  parts: { ids: ArrayLike<string>; parentIndices?: ArrayLike<number> };
  drawables: { parentPartIndices?: ArrayLike<number> };
}

/** Cubism assigns meshes to parts by index. A named parent also owns its unnamed children. */
export function touchMeshes(tree: PartTree, display: unknown): { head: number[]; mascot: number[] } {
  const result = { head: [] as number[], mascot: [] as number[] };
  const names = new Map<string, string>();
  if (display && typeof display === 'object' && 'Parts' in display && Array.isArray(display.Parts)) {
    for (const part of display.Parts) {
      if (typeof part?.Id === 'string' && typeof part.Name === 'string') names.set(part.Id, part.Name);
    }
  }
  const regions = Array.from(tree.parts.ids, (id) => namedRegion(names.get(id) ?? id));
  for (const [index, parent] of Array.from(tree.drawables.parentPartIndices ?? []).entries()) {
    let current = parent;
    for (let depth = 0; current >= 0 && current < regions.length && depth < regions.length; depth++) {
      const region = regions[current];
      if (region === 'head' || region === 'mascot') { result[region].push(index); break; }
      current = tree.parts.parentIndices?.[current] ?? -1;
    }
  }
  return result;
}

export async function modelPartNames(modelUrl: string, reference: unknown): Promise<unknown> {
  if (typeof reference !== 'string' || !/^[^/\\:%?#]+\.cdi3\.json$/iu.test(reference)) return null;
  // Display metadata is optional. Resolve the filename within this managed model's own directory.
  const response = await fetch(new URL(encodeURIComponent(reference), modelUrl));
  return response.ok ? response.json() : null;
}
