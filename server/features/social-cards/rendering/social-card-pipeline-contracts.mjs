import fs from 'node:fs';

const SOFT_DENSITY_ISSUES = new Set(['underfilled']);

export function softDensityPageIndexes(report) {
  return (Array.isArray(report?.pages) ? report.pages : [])
    .filter((page) => {
      const issues = Array.isArray(page?.issues) ? page.issues.map(String) : [];
      return page?.kind === 'content'
        && issues.includes('underfilled')
        && issues.every((issue) => SOFT_DENSITY_ISSUES.has(issue));
    })
    .map((page) => Number(page.page) - 1)
    .filter((index) => index >= 0);
}

export function acceptSoftDensityOnlyLayoutReport(report, fitContentPages = []) {
  const softIndexes = softDensityPageIndexes(report);
  if (!softIndexes.length) return null;
  const fitValues = fitContentPages === true
    ? softIndexes
    : Array.isArray(fitContentPages) ? fitContentPages : [...(fitContentPages || [])];
  const fitIndexes = new Set(fitValues.map(Number));
  if (!softIndexes.every((index) => fitIndexes.has(index))) return null;
  const softSet = new Set(softIndexes);
  const pages = (Array.isArray(report?.pages) ? report.pages : []).map((page) => {
    const index = Number(page?.page) - 1;
    if (!softSet.has(index)) return page;
    return {
      ...page,
      valid: true,
      issues: (Array.isArray(page.issues) ? page.issues : []).filter((issue) => !SOFT_DENSITY_ISSUES.has(String(issue))),
      acceptedIssues: [...new Set([...(Array.isArray(page.acceptedIssues) ? page.acceptedIssues : []), 'underfilled'])],
    };
  });
  if (pages.some((page) => page?.valid !== true)) return null;
  return { ...report, valid: true, pages, acceptedSoftDensityPages: softIndexes.map((index) => index + 1) };
}

export function adaptiveContentPageIndexes(cardPlan = [], fitContentPages = []) {
  return new Set([
    ...(Array.isArray(cardPlan) ? cardPlan : []).map((page, index) => page?.kind === 'content' || !['cover', 'ending'].includes(String(page?.kind || '')) ? index : -1).filter((index) => index >= 0),
    ...(fitContentPages === true ? [] : Array.isArray(fitContentPages) || fitContentPages instanceof Set ? [...fitContentPages] : []),
  ]);
}
