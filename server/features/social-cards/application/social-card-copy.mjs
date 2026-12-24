import { selectSkillPromptReferences } from '../../../platform/llm/skill-runtime.mjs';
import { resolvePrompt } from '../../../platform/llm/prompt-registry.mjs';
import { repositoryFactsList, repositoryFactsPromptPayload } from '../domain/repository-facts.mjs';

function copyReferences(contentType) {
  const primary = contentType === 'event'
    ? 'references\\copy-event.md'
    : contentType === 'custom' ? 'references\\copy-custom.md' : 'references\\copy-tool.md';
  const legacy = contentType === 'event' ? 'references\\wechat-event-cards.md'
    : contentType === 'custom' ? 'references\\custom-cards.md' : 'references\\wechat-tool-cards.md';
  return [primary, legacy];
}

export function buildSocialCardCopySkillPrompt(skillPrompt, { contentType } = {}) {
  return selectSkillPromptReferences(skillPrompt, {
    include: [...(contentType === 'repository' ? ['COPY_GUIDE.md'] : []), ...copyReferences(contentType)],
  });
}

export function buildSocialCardCopyInput({
  channelMode = 'wechat',
  outputMode = '',
  topic = '',
  contentType = 'event',
  storyboardClass,
  factData = {},
  sourceUrl = '',
  eventAnalysis = null,
  editorial = {},
  cardPlan = [],
  disclosure = '',
} = {}) {
  const sourceUrls = contentType === 'event'
    ? (eventAnalysis?.sources || factData?.sources || []).map((item) => item?.url).filter(Boolean)
    : contentType === 'custom'
      ? (factData?.materials || []).map((item) => item?.url).filter(Boolean)
      : [];
  const repositoryUrls = contentType === 'repository'
    ? repositoryFactsList(factData).map((item) => item?.sourceUrl).filter(Boolean)
    : [];
  return {
    channel_mode: outputMode || channelMode,
    topic,
    content_type: contentType,
    storyboard_class: contentType === 'event' ? storyboardClass : undefined,
    custom_content_type: contentType === 'custom' ? factData?.content_type : undefined,
    source_url: contentType === 'event' ? sourceUrls : contentType === 'custom' ? sourceUrls : sourceUrl,
    repository_facts: contentType === 'repository' ? repositoryFactsPromptPayload(factData) : undefined,
    acquisition: contentType === 'repository' ? {
      repository_url: String(repositoryUrls[0] || factData?.sourceUrl || sourceUrl || '').trim(),
      ...(repositoryUrls.length > 1 ? { repository_urls: repositoryUrls, repository_count: repositoryUrls.length } : {}),
    } : undefined,
    event_analysis: contentType === 'event' ? (eventAnalysis || factData) : undefined,
    custom_facts: contentType === 'custom' ? factData : undefined,
    editorial_decisions: editorial,
    card_plan: cardPlan,
    disclosure,
  };
}

export function buildSocialCardCopySystemPrompt(skillPrompt, { channelMode = 'wechat', contentType = 'event', storyboardClass } = {}) {
  const titleLabel = channelMode === 'xiaohongshu' ? '小红书笔记标题' : '公众号发布标题';
  const channelComponent = channelMode === 'xiaohongshu'
    ? 'social-cards.copy-channel-xiaohongshu'
    : 'social-cards.copy-channel-wechat';
  const contentComponent = contentType === 'repository'
    ? 'social-cards.copy-content-repository'
    : contentType === 'custom' ? 'social-cards.copy-content-custom' : 'social-cards.copy-content-event';
  const runtimePrompt = resolvePrompt('social-cards.copy', { titleLabel }, {
    components: [channelComponent, contentComponent],
  }).text;
  return `${buildSocialCardCopySkillPrompt(skillPrompt, { contentType, storyboardClass })}\n\n${runtimePrompt}`;
}

export function parseSocialCardCopyOutput(value = '', { channelMode = 'wechat' } = {}) {
  const text = String(value || '').trim().replace(/^```(?:text)?\s*/i, '').replace(/\s*```$/i, '').trim();
  const firstBreak = text.search(/\r?\n/);
  const firstLine = (firstBreak < 0 ? text : text.slice(0, firstBreak)).trim();
  const match = firstLine.match(/^(?:公众号发布标题|小红书笔记标题|发布标题|标题)\s*[:：]\s*(.+)$/);
  if (!match) return { publishTitle: '', copy: text };
  const publishTitle = match[1].trim();
  const copy = (firstBreak < 0 ? '' : text.slice(firstBreak).replace(/^\r?\n\s*\r?\n/, '')).trim();
  return { publishTitle, copy };
}

const titleGraphemeSegmenter = typeof Intl?.Segmenter === 'function'
  ? new Intl.Segmenter('zh', { granularity: 'grapheme' })
  : null;

function titleGraphemes(value) {
  return titleGraphemeSegmenter
    ? [...titleGraphemeSegmenter.segment(value)].map((item) => item.segment)
    : Array.from(value);
}

function graphemeChineseWidth(grapheme) {
  return /^[\x00-\x7F]+$/.test(grapheme) ? grapheme.length * 0.5 : 1;
}

export function countSocialCardTitleChineseUnits(title = '') {
  return titleGraphemes(String(title || '').trim()).reduce((total, grapheme) => total + graphemeChineseWidth(grapheme), 0);
}

function shortenSocialCardTitle(title = '', maxUnits = 20) {
  const kept = [];
  let units = 0;
  for (const grapheme of titleGraphemes(String(title || '').trim())) {
    const width = graphemeChineseWidth(grapheme);
    if (units + width > maxUnits) break;
    kept.push(grapheme);
    units += width;
  }
  return kept.join('').replace(/[\s，。！？、：；,.!?;:]+$/u, '');
}

export function validateSocialCardPublishTitle(title = '') {
  const value=String(title||'').trim();
  const length=countSocialCardTitleChineseUnits(value);
  const formattedLength=Number(length.toFixed(1));
  return { valid:!!value&&length<=20, length:formattedLength, issues:!value?['图文发布标题为空']:length>20?[`图文发布标题超过 20 个汉字单位（当前 ${formattedLength}）`]:[] };
}

function parseRepairedTitle(value = '') {
  const text = String(value || '').trim().replace(/^```(?:text)?\s*/i, '').replace(/\s*```$/i, '').trim();
  const firstLine = text.split(/\r?\n/, 1)[0].trim();
  return firstLine.replace(/^(?:公众号发布标题|小红书笔记标题|发布标题|标题)\s*[:：]\s*/, '').replace(/^[「『“"]|[」』”"]$/g, '').trim();
}
export function formatSocialCardCopyArtifact({ publishTitle = '', copy = '', channelMode = 'wechat' } = {}) {
  const title = String(publishTitle || '').trim();
  const body = String(copy || '').trim();
  const label = channelMode === 'xiaohongshu' ? '小红书笔记标题' : '公众号发布标题';
  return `${title ? `${label}：${title}\n\n` : ''}${body}`;
}

export function validateSocialCardCopy(copy = '') {
  const value = String(copy || '').trim();
  const issues = [];
  if (!value) issues.push('配套文案为空');
  const copyTagCount = (value.match(/#[^#\s]{1,30}/g) || []).length;
  if (value && copyTagCount < 3) issues.push(`配套文案话题标签不足（检测到 ${copyTagCount} 个，末尾应有 6–8 个）`);
  return { valid: issues.length === 0, issues, tagCount: copyTagCount };
}

export async function generateSocialCardCopy({
  gateway,
  provider,
  providerConfig = {},
  batchId,
  candidateId,
  skillPrompt,
  channelMode = 'wechat',
  outputMode = '',
  topic = '',
  contentType = 'event',
  storyboardClass,
  factData = {},
  sourceUrl = '',
  eventAnalysis = null,
  editorial = {},
  cardPlan = [],
  disclosure = '',
} = {}) {
  const input = buildSocialCardCopyInput({ channelMode, outputMode, topic, contentType, storyboardClass, factData, sourceUrl, eventAnalysis, editorial, cardPlan, disclosure });
  const result = await gateway.complete({
    provider,
    purpose: 'social-card-copy',
    batchId,
    candidateId,
    maxOutputTokens: Math.min(2400, Number(providerConfig.maxOutputTokens) || 2400),
    messages: [
      { role: 'system', protected: true, content: buildSocialCardCopySystemPrompt(skillPrompt, { channelMode, contentType, storyboardClass }) },
      { role: 'user', protected: true, content: JSON.stringify(input) },
    ],
  });
  const parsed = parseSocialCardCopyOutput(result?.content || '', { channelMode });
  let publishTitle = parsed.publishTitle;
  let titleCheck=validateSocialCardPublishTitle(publishTitle);
  if (publishTitle && !titleCheck.valid && titleCheck.length > 20) {
    let repairedTitle = '';
    try {
      const repair = await gateway.complete({
        provider,
        purpose: 'social-card-copy-title-repair',
        batchId,
        candidateId,
        maxOutputTokens: 128,
        messages: [
          { role: 'system', protected: true, content: '你是标题压缩编辑。将用户提供的标题改写为严格不超过 20 个汉字单位的中文发布标题；汉字和全角字符各计 1，半角英文、数字和符号各计 0.5。保留真实主体/任务和核心结果，删减修饰语，不新增事实、数字、承诺或标题党表达。仅输出标题本身，不加标签、引号或解释。输出前按此口径自行计数。' },
          { role: 'user', protected: true, content: JSON.stringify({ title: publishTitle, topic, contentType, channelMode }) },
        ],
      });
      repairedTitle = parseRepairedTitle(repair?.content || '');
    } catch {}
    const repairedCheck = validateSocialCardPublishTitle(repairedTitle);
    if (repairedCheck.valid) {
      publishTitle = repairedTitle;
      titleCheck = repairedCheck;
    } else {
      const shortened = shortenSocialCardTitle(repairedTitle || publishTitle, 20);
      const shortenedCheck = validateSocialCardPublishTitle(shortened);
      if (shortenedCheck.valid) {
        publishTitle = shortened;
        titleCheck = shortenedCheck;
      }
    }
  }
  if(!titleCheck.valid) throw new Error(`图文标题校验失败：${titleCheck.issues.join('；')}`);
  return { publishTitle, copy: parsed.copy, result, input };
}
