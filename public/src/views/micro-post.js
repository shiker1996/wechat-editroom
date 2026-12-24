import { request } from "../core/http.js";
import { escapeHtml, toast, confirmAction } from "../core/ui.js";

import { state } from "../core/state.js";

const selections = new Map();
let revision = 0;

export default async function loadMicroEditor() {
  const root = document.getElementById("view-micro-editor");
  const batch = state.activeBatchId;
  const version = ++revision;
  const current = () => revision === version && batch === state.activeBatchId && root.classList.contains("active");
  root.innerHTML = '<p role="status">正在读取贴文…</p>';
  try {
    const rows = batch ? await request(`/api/batches/${encodeURIComponent(batch)}/candidates?track=micro_post`) : [];
    if (!current()) return;
    if (!rows.length) {
      root.innerHTML = '<div class="empty-state">当前记录没有可编辑的贴文。可切换创作记录，或在突发专题中选择贴文。<button class="text-button" data-go="dashboard">打开创作总览 →</button></div>';
      return;
    }
    const requested = location.hash.split("/")[1];
    const item = requested ? rows.find(row => String(row.id) === requested) : rows.find(row => row.id === selections.get(batch)) || rows[0];
    if (!item) {
      root.innerHTML = '<div class="empty-state">当前记录中没有这条贴文。<button class="text-button" data-go="overview/micro">返回贴文选题池 →</button></div>';
      return;
    }
    selections.set(batch, item.id);
    const id = Number(item.id);
    const url = `/api/candidates/${id}/micro-post`;
    let post = await request(url);
    if (!current()) return;
    root.innerHTML = `<div class="micro-picker"><label>当前选题<select>${rows.map(row => `<option value="${Number(row.id)}" ${row === item ? "selected" : ""}>${escapeHtml(row.hotspot_title || row.angle || row.candidate_id)}</option>`).join("")}</select></label>
      <span>${escapeHtml(item.track_pool_role || "贴文")} · ${escapeHtml(String(item.track_score ?? "—"))} 分</span>
      <button class="text-button" data-remove>移出选题</button></div><div class="micro-content"></div>`;
    const picker = root.querySelector("select");
    const remove = root.querySelector("[data-remove]");
    const content = root.querySelector(".micro-content");
    let dirty = false;
    picker.onchange = async () => {
      const selected = rows.find(row => Number(row.id) === Number(picker.value));
      picker.value = String(id);
      if (dirty && !await confirmAction("切换选题将放弃未保存的修改，继续吗？")) return;
      history.replaceState(null, "", "#micro-editor/" + selected.id);
      await loadMicroEditor();
    };
    remove.onclick = async () => {
      if (!await confirmAction("从贴文编辑中移出当前选题？未保存的修改将丢失，文章和图文不受影响。")) return;
      try {
        await request(`/api/candidates/${id}/tracks/micro_post`, {method:"DELETE"});
        if (current()) await window.go("micro-editor");
      } catch(error) { toast(error.message, "error"); }
    };
    function render() {
      if (!current()) return;
      dirty = false;
      const sources = (post?.sources || []).filter(item => /^https?:\/\//i.test(item.url || ""));
      const canRevise = post?.status !== "reviewed" && (post?.review?.issues || []).length > 0;
      content.innerHTML = `<form class="micro-form">
        <div class="panel micro-writing"><div class="micro-actions"><h2>贴文草稿</h2><button type="button" class="outline-button" data-generate>生成草稿</button></div>
        <label>标题<input name="title" value="${escapeHtml(post?.title || "")}" maxlength="120"></label>
        <label>正文<textarea name="body" rows="14">${escapeHtml(post?.body || "")}</textarea></label>
        <label>话题标签（用逗号分隔）<input name="tags" value="${escapeHtml((post?.tags || []).join(", "))}"></label>
        <div class="micro-actions"><span data-count></span><button type="submit" class="primary-button">保存修改</button></div></div>
        <aside class="panel micro-review"><h3>审稿与交付</h3>
        <p role="status">${post?.status === "reviewed" ? "审稿通过" : "待审稿"}</p>
        ${(post?.review?.issues || []).map(issue => `<p>${escapeHtml(issue)}</p>`).join("")}
        <div class="micro-actions"><button type="button" class="outline-button" data-review>审稿</button><button type="button" class="outline-button" data-revise title="根据本次审稿意见自动改写草稿，并重新审稿" ${canRevise ? "" : "hidden"}>文案修正</button><button type="button" class="primary-button" data-micro-copy>复制文案</button></div>
        <p>${canRevise ? "可按审稿意见自动修正文案，修正后会重新审稿。" : "修改后需重新审稿，通过后可复制。"}</p>
        <hr><div class="micro-actions"><h3>参考来源</h3><button type="button" class="outline-button" data-fetch>抓取来源</button></div>
        ${sources.map(source => `<a href="${escapeHtml(source.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(source.title || source.url)}</a>`).join("") || "<p>生成草稿后显示引用来源。</p>"}
        </aside></form>`;
      const form = content.querySelector("form");
      const count = () => { form.querySelector("[data-count]").textContent = Array.from(form.elements.body.value).length + " 字"; };
      count();
      form.oninput = () => { form.querySelector("[data-manual-copy]")?.remove(); dirty = true; count(); form.querySelector("[role=status]").textContent = "有未保存的修改"; };
      const run = async (selector, label, fn, refresh = true) => {
        const trigger = form.querySelector(selector);
        if (trigger.disabled || !current()) return;
        const controls = [picker, remove, ...form.querySelectorAll("button, input, textarea")];
        const original = trigger.textContent;
        const status = form.querySelector("[role=status]");
        const previous = status.textContent;
        const before = post;
        const feedback = document.createElement("div");
        feedback.className = "micro-progress";
        feedback.innerHTML = '<strong role="status"></strong> <span></span><progress aria-label="任务进行中"></progress>';
        form.querySelector(".micro-progress")?.remove();
        trigger.closest(".micro-actions").after(feedback);
        const started = Date.now();
        const tick = () => {
          feedback.querySelector("span").textContent = "已用 " + Math.floor((Date.now() - started) / 1000) + " 秒";
        };
        const phase = text => {
          trigger.textContent = text + "…";
          feedback.querySelector("strong").textContent = "正在" + text;
          if (trigger.hasAttribute("data-review")) status.textContent = "正在" + text + "…";
        };
        controls.forEach(control => control.disabled = true);
        form.setAttribute("aria-busy", "true");
        phase(label);
        tick();
        const timer = setInterval(tick, 1000);
        try {
          const message = await fn(phase);
          feedback.remove();
          if (!current()) return;
          if (refresh) render();
          toast(message);
        } catch (error) {
          const message = (feedback.querySelector("strong").textContent || "操作").replace(/^正在/, "") + "失败：" + error.message;
          if (post !== before && current()) {
            render();
            toast(message, "error");
            return;
          }
          status.textContent = dirty ? "有未保存的修改" : previous;
          feedback.setAttribute("role", "alert");
          feedback.textContent = message + "。可再次点击「" + original + "」重试。";
          if (current()) toast(message, "error");
        } finally {
          clearInterval(timer);
          trigger.textContent = original;
          form.removeAttribute("aria-busy");
          controls.forEach(control => control.disabled = false);
        }
      };
      const values = () => ({ title: form.elements.title.value, body: form.elements.body.value,
        tags: form.elements.tags.value.split(/[,，]/).map(tag => tag.trim()).filter(Boolean) });
      const save = async () => { post = await request(url, { method: "PUT", body: JSON.stringify(values()) }); };
      form.onsubmit = event => { event.preventDefault(); run("[type=submit]", "保存修改", async () => { await save(); return "贴文已保存"; }); };
      form.querySelector("[data-fetch]").onclick = () => run("[data-fetch]", "抓取来源", async () => {
        await request(`/api/candidates/${id}/source`, { method: "POST", body: "{}" });
        return "来源抓取完成";
      }, false);
      form.querySelector("[data-generate]").onclick = async () => {
        if (form.elements.body.value && !await confirmAction("重新生成会覆盖当前草稿，继续吗？")) return;
        run("[data-generate]", "生成草稿", async () => { post = await request(url + "/generate", { method: "POST", body: "{}" }); return "草稿已生成"; });
      };
      form.querySelector("[data-review]").onclick = () => {
        if (!values().title.trim() || !values().body.trim()) return toast("请先填写标题和正文", "error");
        run("[data-review]", "保存草稿", async phase => {
          await save();
          dirty = false;
          phase("审稿");
          post = await request(url + "/review", { method: "POST", body: "{}" });
          return post.review?.passed ? "审稿通过" : "审稿发现问题，可点击「文案修正」按意见改写或手动修改";
        });
      };
      const revise = form.querySelector("[data-revise]");
      if (revise) revise.onclick = () => {
        if (!canRevise) return toast("请先在审稿未通过后查看问题清单", "error");
        run("[data-revise]", "文案修正", async phase => {
          phase("按审稿意见修正");
          post = await request(url + "/revise", { method: "POST", body: JSON.stringify(values()) });
          phase("重新审稿");
          post = await request(url + "/review", { method: "POST", body: "{}" });
          return post.review?.passed ? "文案已修正并通过审稿，可复制文案" : "文案已按审稿意见修正，仍有问题，请查看新的审稿意见";
        });
      };
      form.querySelector("[data-micro-copy]").onclick = async () => {
        if (post?.status !== "reviewed" || values().title !== post.title || values().body !== post.body || JSON.stringify(values().tags) !== JSON.stringify(post.tags)) {
          toast("请先保存并通过审稿", "error"); return;
        }
        const text = [post.title, post.body, post.tags.map(tag => "#" + tag).join(" ")].filter(Boolean).join("\n\n");
        form.querySelector("[data-manual-copy]")?.remove();
        try {
          await navigator.clipboard.writeText(text);
          toast("文案已复制");
        } catch {
          if (!current() || !form.isConnected || dirty) return;
          const manual = document.createElement("label");
          manual.dataset.manualCopy = "";
          manual.textContent = "浏览器未能写入剪贴板。请按 Ctrl+C 或 ⌘C 复制下方已选中的文案。";
          const field = document.createElement("textarea");
          field.readOnly = true;
          field.value = text;
          manual.append(field);
          form.querySelector("[data-micro-copy]").closest(".micro-actions").after(manual);
          field.focus();
          field.select();
        }
      };
    }
    render();
  } catch (error) {
    if (current()) root.innerHTML = `<p role="alert">${escapeHtml(error.message)} <button class="text-button" data-go="micro-editor">重新加载</button></p>`;
  }
}
