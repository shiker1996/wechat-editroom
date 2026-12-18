export const layoutText = {
  missing: "尚未生成排版 HTML", unknown: "旧版排版没有版本记录，请核对预览",
  pending: "保留已有排版，待终稿通过审核后再核对",
  changed: "HTML 已被改动，请核对排版", stale: "正文、配图清单或视觉方案已变化，请重新排版",
  current: "正文、配图清单和排版版本一致，可复用",
};

export function deliveryRows(result) {
  if (!result) return [{ id: "refresh", label: "交付检查", detail: "正在核对终稿和产物…", busy: true }];
  if (result.stale) return [{ id: "reload", label: "文稿已更新", detail: "其他窗口或任务已保存新版，请重新载入后再检查", action: "载入新版" }];
  if (result.error) return [{ id: "refresh", label: "交付检查", detail: result.error, action: "重新检查" }];
  const { images, cover, layout, failure } = result;
  const rows = [];
  if (failure && failure.nextAction !== "recheck_review") {
    const action = { save_document: "save", edit_title: "title" }[failure.nextAction] || "refresh";
    rows.push({ id: action, label: "终稿校验", detail: failure.message,
      action: { save: "重新保存", title: "改标题", refresh: "重新检查" }[action] });
  }
  rows.push({ id: "images", label: "正文配图", pass: !images.missing.length, action: "补配图",
    detail: images.missing.length ? "缺少 " + images.missing.join("、") : images.total ? images.total + " 个图位已有本地文件或 CDN 地址" : "没有待补的配图占位" });
  rows.push({ id: "layout", label: "公众号排版", pass: layout === "current", detail: layoutText[layout], action: "看排版" });
  if (images.localSlots) rows.push({ id: "layout", label: "本地图片交付", action: "核对位置",
    detail: images.localSlots + " 处图片占位需在公众号后台替换，或改用 CDN 重新排版" });
  rows.push({ id: "cover", label: "封面", pass: cover === "current", optional: true, action: "看封面",
    detail: { current: "已有同标题封面，可复用", missing: "尚未制作封面", design_changed: "视觉方案已变化，请核对封面", changed: "标题已变化，请核对封面", unknown: "已有封面，请核对标题" }[cover] });
  return rows;
}
