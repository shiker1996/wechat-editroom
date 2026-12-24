import { aggregateRepositoryFacts, candidateRepositoryUrls } from '../domain/repository-facts.mjs';

/**
 * Inspect every repository aggregated by a tool-card candidate, then combine
 * the independent fact sheets. Any missing repository or failed inspection
 * aborts the whole refresh so a partial result cannot pass the card gate.
 */
export async function inspectCandidateRepositories({
  candidate,
  inspectRepository,
  options = {},
}) {
  const sourceUrls = candidateRepositoryUrls(candidate);
  if (!sourceUrls.length) {
    const error = new Error('该候选没有可核验的 GitHub 仓库地址');
    error.code = 'REPOSITORY_URL_MISSING';
    throw error;
  }
  const facts = [];
  for (const sourceUrl of sourceUrls) {
    try {
      facts.push(await inspectRepository(sourceUrl, options));
    } catch (cause) {
      const error = new Error(`${sourceUrl} 核验失败：${cause?.message || cause}`);
      error.code = 'REPOSITORY_INSPECT_FAILED';
      error.sourceUrl = sourceUrl;
      error.cause = cause;
      throw error;
    }
  }
  return aggregateRepositoryFacts(facts);
}
