// 统一素材来源快照：无论通过“素材中心交付到短帖”还是“短帖来源池直接选择素材”，都保留相同的原始来源链与上游证据范围。
// 输入只依赖 LibraryService 的公开查询（getItem/all），便于后续 AI 改写与其它目标复用。
export function buildMaterialSourceSnapshot({ library, materialId, revision, rights = null } = {}) {
  const material = library.getItem(Number(materialId), { rev: revision === undefined || revision === null ? undefined : Number(revision) });
  const revisionSnapshot = material.revision.snapshot || {};
  const origins = library.all('SELECT origin_kind,origin_id,origin_rev,anchor_hash FROM library_origins WHERE material_id=? AND rev=? ORDER BY id', material.id, material.revision.rev)
    .map((origin) => ({ originKind: origin.origin_kind, originId: origin.origin_id, originRev: origin.origin_rev, anchorHash: origin.anchor_hash }));
  const upstreamEvidenceIds = revisionSnapshot.sourceType === 'event' && Array.isArray(revisionSnapshot.evidenceIds)
    ? revisionSnapshot.evidenceIds.map(String)
    : [];
  const normalizedRights = { ...(rights || material.currentRights) };
  delete normalizedRights.deliverable;
  return {
    sourceType: 'material', materialId: material.id, revision: material.revision.rev,
    title: material.revision.title, excerpt: material.revision.excerpt, contentHash: material.revision.contentHash,
    kind: material.kind, blobId: material.revision.blobId || null, rights: normalizedRights,
    evidenceLevel: material.revision.evidenceLevel, origins, upstreamEvidenceIds,
  };
}
