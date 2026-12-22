const $ = (selector) => document.querySelector(selector);

async function copyText(value) {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(value);
    return;
  }
  const textarea = document.createElement('textarea');
  textarea.value = value;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.opacity = '0';
  document.body.append(textarea);
  textarea.select();
  const copied = document.execCommand('copy');
  textarea.remove();
  if (!copied) throw new Error('clipboard unavailable');
}

function initCopyCommands() {
  document.querySelectorAll('[data-copy-command]').forEach((button) => {
    const originalLabel = button.textContent;
    button.addEventListener('click', async () => {
      try {
        await copyText(button.dataset.copyCommand || '');
        button.textContent = '已复制';
        button.classList.add('copied');
      } catch {
        button.textContent = '请手动复制';
      }
      window.setTimeout(() => {
        button.textContent = originalLabel;
        button.classList.remove('copied');
      }, 1600);
    });
  });
}

function initMobileNav() {
  const mobileNav = $('.mobile-nav');
  if (!mobileNav) return;
  const summary = mobileNav.querySelector('summary');
  const syncSummaryLabel = () => summary?.setAttribute('aria-label', mobileNav.open ? '关闭导航菜单' : '打开导航菜单');
  mobileNav.addEventListener('toggle', syncSummaryLabel);
  syncSummaryLabel();
  mobileNav.querySelectorAll('a').forEach((link) => {
    link.addEventListener('click', () => { mobileNav.open = false; });
  });
  document.addEventListener('click', (event) => {
    if (mobileNav.open && !mobileNav.contains(event.target)) mobileNav.open = false;
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && mobileNav.open) {
      mobileNav.open = false;
      summary?.focus();
    }
  });
}

function initPathTabs() {
  const tabs = [...document.querySelectorAll('[data-path-tab]')];
  const panels = [...document.querySelectorAll('[data-path-panel]')];
  if (!tabs.length || !panels.length) return;
  const storageKey = 'jianzi-tutorial-path-v1';
  let initial = 'self';
  try {
    const saved = window.localStorage.getItem(storageKey);
    if (saved && tabs.some((tab) => tab.dataset.pathTab === saved)) initial = saved;
  } catch { /* storage unavailable */ }
  function selectPath(name, { persist = true, focus = false } = {}) {
    for (const tab of tabs) {
      const selected = tab.dataset.pathTab === name;
      tab.setAttribute('aria-selected', String(selected));
      tab.tabIndex = selected ? 0 : -1;
      if (selected && focus) tab.focus();
    }
    for (const panel of panels) panel.hidden = panel.dataset.pathPanel !== name;
    if (persist) {
      try { window.localStorage.setItem(storageKey, name); } catch { /* storage unavailable */ }
    }
  }
  for (const [index, tab] of tabs.entries()) {
    tab.addEventListener('click', () => selectPath(tab.dataset.pathTab));
    tab.addEventListener('keydown', (event) => {
      let next = index;
      if (event.key === 'ArrowRight') next = (index + 1) % tabs.length;
      else if (event.key === 'ArrowLeft') next = (index + tabs.length - 1) % tabs.length;
      else if (event.key === 'Home') next = 0;
      else if (event.key === 'End') next = tabs.length - 1;
      else return;
      event.preventDefault();
      selectPath(tabs[next].dataset.pathTab, { focus: true });
    });
  }
  selectPath(initial, { persist: false });
}

function initTutorialProgress() {
  const checks = [...document.querySelectorAll('[data-step-check]')];
  if (!checks.length) return;
  const storageKey = 'jianzi-tutorial-progress-v1';
  const count = $('[data-progress-count]');
  const total = $('[data-progress-total]');
  const bar = $('[data-progress-bar]');
  const reset = $('[data-tutorial-reset]');
  const progress = $('.tut-progress');
  if (total) total.textContent = String(checks.length);
  let saved = [];
  try {
    const parsed = JSON.parse(window.localStorage.getItem(storageKey) || '[]');
    if (Array.isArray(parsed)) saved = parsed.map(String);
  } catch { /* storage unavailable */ }
  const valid = new Set(checks.map((check) => check.dataset.stepCheck));
  for (const check of checks) check.checked = saved.includes(check.dataset.stepCheck);
  function persist() {
    try {
      window.localStorage.setItem(storageKey, JSON.stringify(checks.filter((check) => check.checked).map((check) => check.dataset.stepCheck)));
    } catch { /* storage unavailable */ }
  }
  function sync() {
    const done = checks.filter((check) => check.checked).map((check) => check.dataset.stepCheck);
    if (count) count.textContent = String(done.length);
    if (bar) bar.style.width = `${checks.length ? (done.length / checks.length) * 100 : 0}%`;
    if (reset) reset.hidden = done.length === 0;
    if (progress) progress.classList.toggle('is-complete', done.length === checks.length);
    for (const check of checks) {
      const chapter = check.closest('[data-tut-chapter]');
      if (chapter) chapter.classList.toggle('is-done', check.checked);
    }
  }
  for (const check of checks) {
    if (!valid.has(check.dataset.stepCheck)) check.checked = false;
    check.addEventListener('change', () => {
      if (check.checked) window.setTimeout(() => {
        if (check.isConnected && check.checked) check.scrollIntoView({ block: 'nearest' });
      }, 0);
      persist();
      sync();
    });
  }
  reset?.addEventListener('click', () => {
    for (const check of checks) check.checked = false;
    try { window.localStorage.removeItem(storageKey); } catch { /* storage unavailable */ }
    sync();
    reset.hidden = true;
  });
  sync();
}

function initChapterSpy() {
  const links = [...document.querySelectorAll('[data-tut-link]')];
  const chapters = [...document.querySelectorAll('[data-tut-chapter]')];
  if (!links.length || !chapters.length) return;
  const setActive = (id) => {
    for (const link of links) {
      const active = link.dataset.tutLink === id;
      link.classList.toggle('is-active', active);
      if (active) link.setAttribute('aria-current', 'location');
      else link.removeAttribute('aria-current');
    }
  };
  let ticking = false;
  const update = () => {
    ticking = false;
    const y = window.scrollY + 230;
    let current = chapters[0]?.dataset.tutChapter || '';
    for (const chapter of chapters) {
      if (chapter.offsetTop <= y) current = chapter.dataset.tutChapter || current;
    }
    if (current) setActive(current);
  };
  window.addEventListener('scroll', () => {
    if (ticking) return;
    ticking = true;
    window.requestAnimationFrame(update);
  }, { passive: true });
  window.addEventListener('resize', update);
  update();
}

initCopyCommands();
initMobileNav();
initPathTabs();
initTutorialProgress();
initChapterSpy();

const feedbackTabs = [...document.querySelectorAll('.feedback-tabs [role="tab"]')];
function selectFeedbackTab(tab) {
  for (const item of feedbackTabs) {
    const selected = item === tab;
    item.setAttribute('aria-selected', String(selected));
    item.tabIndex = selected ? 0 : -1;
    const panel = document.getElementById(item.getAttribute('aria-controls'));
    panel.hidden = !selected;
    const frame = panel.querySelector('iframe[data-src]');
    if (selected && frame) { frame.src = frame.dataset.src; frame.removeAttribute('data-src'); }
  }
}
for (const [index, tab] of feedbackTabs.entries()) {
  tab.addEventListener('click', () => selectFeedbackTab(tab));
  tab.addEventListener('keydown', (event) => {
    let next = index;
    if (event.key === 'ArrowRight') next = (index + 1) % feedbackTabs.length;
    else if (event.key === 'ArrowLeft') next = (index + feedbackTabs.length - 1) % feedbackTabs.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = feedbackTabs.length - 1;
    else return;
    event.preventDefault();
    selectFeedbackTab(feedbackTabs[next]);
    feedbackTabs[next].focus();
  });
}

document.querySelector('#feedback-form')?.addEventListener('submit', (event) => {
  event.preventDefault();
  const type = document.querySelector('#feedback-type').value;
  const title = document.querySelector('#feedback-title-input').value.trim();
  const description = document.querySelector('#feedback-description').value.trim();
  if (!title || !description) {
    const field = !title ? document.querySelector('#feedback-title-input') : document.querySelector('#feedback-description');
    field.setCustomValidity('请填写内容');
    field.reportValidity();
    field.addEventListener('input', () => field.setCustomValidity(''), { once: true });
    return;
  }
  const url = new URL('https://github.com/shiker1996/jianzi-editroom/issues/new');
  url.searchParams.set('title', title);
  url.searchParams.set('body', `反馈类型：${type}\n\n${description}`);
  window.open(url.toString(), '_blank', 'noopener,noreferrer');
});
