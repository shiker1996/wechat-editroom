// 短帖草稿切换/新建/检查/导出前的保存守卫：纯逻辑，便于真实交互单测。
// 没有正在编辑的草稿时直接允许操作；有草稿时先强制保存，保存失败或仍有未保存修改则阻止后续动作并保留本地缓冲。
export async function guardDraftTransition({ hasCurrentDraft, isDirty, flushSave }) {
  if (!hasCurrentDraft) return { ok: true, reason: 'no_active_draft' };
  try {
    await flushSave();
    if (isDirty()) return { ok: false, reason: 'still_dirty' };
    return { ok: true, reason: 'saved' };
  } catch (error) {
    return { ok: false, reason: 'save_failed', error };
  }
}
