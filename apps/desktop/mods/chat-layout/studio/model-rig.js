import * as T from 'three';

const RAD2DEG = 180 / Math.PI;

export function buildBonePath(bone) {
  const names = [];
  let cur = bone;
  while (cur && (cur.isBone || names.length === 0)) {
    if (cur.name) names.unshift(cur.name);
    cur = cur.parent;
    if (names.length >= 12) break;
  }
  return names.join(' > ') || 'Bone';
}

export function collectRigInventory(root) {
  const bones = [];
  const boneSet = new Set();
  const skinnedMeshes = [];
  const weightStats = new Map();

  root.traverse((obj) => {
    if (obj.isSkinnedMesh) {
      skinnedMeshes.push(obj);
      const skelBones = obj.skeleton?.bones || [];
      const idxAttr = obj.geometry?.attributes?.skinIndex;
      const wtAttr = obj.geometry?.attributes?.skinWeight;
      if (idxAttr && wtAttr && skelBones.length) {
        const counts = new Map();
        const maxW = new Map();
        for (let i = 0; i < idxAttr.count; i += 1) {
          for (let c = 0; c < 4; c += 1) {
            const w = wtAttr.getComponent(i, c);
            if (w <= 0.001) continue;
            const bi = Math.round(idxAttr.getComponent(i, c));
            const b = skelBones[bi];
            if (!b) continue;
            counts.set(b, (counts.get(b) || 0) + 1);
            if (w > (maxW.get(b) || 0)) maxW.set(b, w);
          }
        }
        for (const [b, cnt] of counts) {
          const prev = weightStats.get(b) || { verts: 0, maxWeight: 0, meshes: 0 };
          weightStats.set(b, { verts: prev.verts + cnt, maxWeight: Math.max(prev.maxWeight, maxW.get(b) || 0), meshes: prev.meshes + 1 });
        }
      }
      for (const b of skelBones) {
        if (!boneSet.has(b)) { boneSet.add(b); bones.push(b); }
      }
    } else if (obj.isBone && !boneSet.has(obj)) {
      boneSet.add(obj);
      bones.push(obj);
    }
  });

  const depthOf = (b) => {
    let d = 0, cur = b.parent;
    while (cur && cur.isBone && d < 24) { d += 1; cur = cur.parent; }
    return d;
  };
  const rows = bones.map((b, i) => ({
    index: i,
    bone: b,
    name: b.name || `Bone_${i}`,
    path: buildBonePath(b),
    depth: depthOf(b),
    stats: weightStats.get(b) || { verts: 0, maxWeight: 0, meshes: 0 },
  }));
  return { bones, rows, skinnedMeshes };
}

export function createRigHelpers(root, bones, radius) {
  const group = new T.Group();
  let skeletonHelper = null;
  if (bones.length > 0) {
    skeletonHelper = new T.SkeletonHelper(root);
    if (skeletonHelper.material) {
      skeletonHelper.material.color = new T.Color(0x22d3ee);
      skeletonHelper.material.depthTest = false;
      skeletonHelper.material.transparent = true;
      skeletonHelper.material.opacity = 0.9;
    }
    skeletonHelper.renderOrder = 998;
    group.add(skeletonHelper);
  }
  const jointGroup = new T.Group();
  const jointGeo = new T.SphereGeometry(Math.max(0.004, radius * 0.013), 10, 10);
  const jointMat = new T.MeshBasicMaterial({ color: 0x38bdf8, depthTest: false, transparent: true, opacity: 0.9 });
  const selMat = new T.MeshBasicMaterial({ color: 0xf59e0b, depthTest: false });
  const markers = bones.map((bone) => {
    const m = new T.Mesh(jointGeo, jointMat);
    m.renderOrder = 999;
    m.userData.bone = bone;
    jointGroup.add(m);
    return { bone, mesh: m };
  });
  group.add(jointGroup);

  const worldPos = new T.Vector3();
  const syncMarkers = (selectedBone) => {
    for (const item of markers) {
      item.bone.getWorldPosition(worldPos);
      item.mesh.position.copy(worldPos);
      const sel = item.bone === selectedBone;
      item.mesh.material = sel ? selMat : jointMat;
      item.mesh.scale.setScalar(sel ? 1.85 : 1);
    }
  };
  return { group, skeletonHelper, jointGroup, syncMarkers };
}

export function extractClipKeyframes(clip) {
  if (!clip || !Array.isArray(clip.tracks)) return [];
  const uniq = new Set();
  for (const tr of clip.tracks) {
    if (!tr?.times) continue;
    for (let i = 0; i < tr.times.length; i += 1) {
      uniq.add(Math.round(tr.times[i] * 1000) / 1000);
      if (uniq.size >= 400) break;
    }
  }
  return [...uniq].sort((a, b) => a - b);
}

export function formatBoneSnapshot(row) {
  if (!row?.bone) return null;
  const b = row.bone;
  const f = (v) => Number(v || 0).toFixed(2);
  const d = (v) => (Number(v || 0) * RAD2DEG).toFixed(1);
  return {
    name: row.name,
    path: row.path,
    pos: `${f(b.position.x)}, ${f(b.position.y)}, ${f(b.position.z)}`,
    rot: `${d(b.rotation.x)}°, ${d(b.rotation.y)}°, ${d(b.rotation.z)}°`,
    scale: `${f(b.scale.x)}, ${f(b.scale.y)}, ${f(b.scale.z)}`,
    verts: row.stats?.verts || 0,
    maxWeight: row.stats?.maxWeight ? Number(row.stats.maxWeight.toFixed(2)) : 0,
  };
}
