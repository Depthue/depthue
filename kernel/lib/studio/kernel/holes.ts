// GENERATED from Depthue Studio (src/lib/studio/kernel/holes.ts at d648e17d8f2b). Do not edit here: change it in Depthue Studio and export again.
/**
 * How many holes a mesh has: the separate loops of open edges (edges used by
 * one triangle). A closed solid has none; a cube with its top face missing
 * has one; a mesh with two missing triangles far apart has two. The strip
 * above the model says "3 holes" from this, where the report only had a count
 * of open edges.
 *
 * Expects welded indices (one index per distinct corner), as the kernel keeps
 * them for a mesh that is not closed (evaluate.ts, weld()). Linear in the
 * triangles, with numeric keys only: it runs on every build of an open mesh.
 */
export function holeLoops(vertexCount: number, indices: Uint32Array): number {
  const n = vertexCount;
  // Count each undirected edge in an open-addressing table of typed arrays: no Map, no strings, no sort.
  // Slot holds a + 1 (0 = empty) and b, with a < b; uses saturates at 2 (open edges are the ones used once).
  // A closed mesh has 1.5 edges per triangle; one slot per index keeps the table under 40 percent full.
  let size = 1024;
  while (size < indices.length) size <<= 1;
  const mask = size - 1;
  const keyA = new Uint32Array(size);
  const keyB = new Uint32Array(size);
  const uses = new Uint8Array(size);
  const add = (p: number, q: number) => {
    const a = p < q ? p : q, b = p < q ? q : p;
    let h = (Math.imul(a, 0x9e3779b1) ^ Math.imul(b + 0x7f4a7c15, 0x85ebca77)) & mask;
    for (;;) {
      const at = keyA[h];
      if (at === 0) {
        keyA[h] = a + 1;
        keyB[h] = b;
        uses[h] = 1;
        return;
      }
      if (at === a + 1 && keyB[h] === b) {
        if (uses[h] < 2) uses[h]++;
        return;
      }
      h = (h + 1) & mask;
    }
  };
  for (let t = 0; t < indices.length; t += 3) {
    const a = indices[t], b = indices[t + 1], c = indices[t + 2];
    if (a === b || b === c || a === c) continue;
    add(a, b);
    add(b, c);
    add(c, a);
  }
  // Union the two ends of every open edge; each group of joined ends is one hole.
  const parent = new Int32Array(n).fill(-1);
  const find = (x: number): number => {
    let root = x;
    while (parent[root] !== root) root = parent[root];
    while (parent[x] !== root) {
      const next = parent[x];
      parent[x] = root;
      x = next;
    }
    return root;
  };
  for (let h = 0; h < size; h++) {
    if (uses[h] !== 1) continue;
    const a = keyA[h] - 1, b = keyB[h];
    if (parent[a] < 0) parent[a] = a;
    if (parent[b] < 0) parent[b] = b;
    const ra = find(a), rb = find(b);
    if (ra !== rb) parent[ra] = rb;
  }
  let loops = 0;
  for (let v = 0; v < n; v++) if (parent[v] === v) loops++;
  return loops;
}
