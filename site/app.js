const $ = (selector) => document.querySelector(selector);

const carouselSlides = [
  { image: './assets/ui-radar.png', thumb: './assets/thumbs/radar.jpg', kicker: '01 / HOT RADAR', title: '热点雷达', description: '持续汇集素材，按事件归组，查看热度与创作价值' },
  { image: './assets/ui-topic-overview.png', thumb: './assets/thumbs/topic-overview.jpg', kicker: '02 / TOPIC OVERVIEW', title: '选题总览', description: '在同一创作记录中分别评审文章与图文选题' },
  { image: './assets/ui-daily.png', thumb: './assets/thumbs/daily.jpg', kicker: '03 / DAILY BRIEF', title: '每日早报', description: '从近期雷达事件选择素材，生成文章或图文早报' },
  { image: './assets/ui-sources.png', thumb: './assets/thumbs/sources.jpg', kicker: '04 / SOURCE MANAGEMENT', title: '采集源管理', description: '统一管理订阅、采集模式、来源角色与采集状态' }
];

function initCarousel() {
  const root = $('[data-carousel]');
  if (!root) return;
  const media = $('#carousel-media');
  const kicker = $('#carousel-kicker');
  const title = $('#carousel-title');
  const description = $('#carousel-description');
  const current = $('#carousel-current');
  const total = $('#carousel-total');
  const dots = $('.carousel-dots');
  const thumbs = $('.carousel-thumbs');
  let index = 0;
  let transitionToken = 0;

  total.textContent = String(carouselSlides.length).padStart(2, '0');
  carouselSlides.forEach((slide, slideIndex) => {
    const dot = document.createElement('button');
    dot.type = 'button';
    dot.className = 'carousel-dot';
    dot.setAttribute('aria-controls', 'carousel-media');
    dot.setAttribute('aria-label', `查看第 ${slideIndex + 1} 项内容：${slide.title}`);
    dot.addEventListener('click', () => show(slideIndex));
    dots.append(dot);

    const thumb = document.createElement('button');
    thumb.type = 'button';
    thumb.className = 'carousel-thumb';
    thumb.setAttribute('aria-controls', 'carousel-media');
    thumb.setAttribute('aria-label', `查看${slide.title}`);
    const image = document.createElement('img');
    image.src = slide.thumb;
    image.alt = '';
    image.width = 480;
    image.height = 270;
    image.loading = 'lazy';
    image.decoding = 'async';
    const label = document.createElement('span');
    label.textContent = `${String(slideIndex + 1).padStart(2, '0')} ${slide.title}`;
    thumb.append(image, label);
    thumb.addEventListener('click', () => show(slideIndex));
    thumbs.append(thumb);
  });

  function renderMedia(slide) {
    media.replaceChildren();
    const image = document.createElement('img');
    image.id = 'carousel-image';
    image.src = slide.image;
    image.alt = `${slide.title}界面`;
    image.width = 1280;
    image.height = 720;
    image.loading = 'lazy';
    image.decoding = 'async';
    media.append(image);
  }

  function show(nextIndex) {
    index = (nextIndex + carouselSlides.length) % carouselSlides.length;
    const slide = carouselSlides[index];
    const token = ++transitionToken;
    root.classList.add('is-switching');
    window.setTimeout(() => {
      if (token !== transitionToken) return;
      renderMedia(slide);
      kicker.textContent = slide.kicker;
      title.textContent = slide.title;
      description.textContent = slide.description;
      current.textContent = String(index + 1).padStart(2, '0');
      dots.querySelectorAll('button').forEach((button, buttonIndex) => {
        const active = buttonIndex === index;
        button.classList.toggle('active', active);
        if (active) button.setAttribute('aria-current', 'true');
        else button.removeAttribute('aria-current');
      });
      thumbs.querySelectorAll('button').forEach((button, buttonIndex) => {
        const active = buttonIndex === index;
        button.classList.toggle('active', active);
        if (active) button.setAttribute('aria-current', 'true');
        else button.removeAttribute('aria-current');
      });
      root.classList.remove('is-switching');
    }, 120);
  }

  document.querySelectorAll('[data-carousel-target]').forEach((button) => button.addEventListener('click', () => show(Number(button.dataset.carouselTarget) || 0)));
  $('.carousel-prev').addEventListener('click', () => show(index - 1));
  $('.carousel-next').addEventListener('click', () => show(index + 1));
  root.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowLeft') { event.preventDefault(); show(index - 1); }
    if (event.key === 'ArrowRight') { event.preventDefault(); show(index + 1); }
  });
  show(index);
}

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

initCarousel();
initCopyCommands();
initMobileNav();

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
