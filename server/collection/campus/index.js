import { readdir, readFile } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { collectWithTemplate, validateCampusTemplate } from './template.js';

const DEFAULT_TEMPLATE_DIR = new URL('../../../config/campus-sites/', import.meta.url);

export async function loadCampusTemplates(directory = DEFAULT_TEMPLATE_DIR) {
  const base = directory instanceof URL ? directory : pathToFileURL(resolve(directory) + sep);
  const names = (await readdir(base)).filter(name => name.endsWith('.json')).sort();
  const templates = [];
  const seen = new Set();
  for (const name of names) {
    const template = validateCampusTemplate(JSON.parse(await readFile(new URL(name, base), 'utf8')));
    if (template.id !== name.slice(0, -'.json'.length)) {
      throw new Error('INVALID_CAMPUS_TEMPLATE_ID:' + name);
    }
    if (seen.has(template.id)) throw new Error('DUPLICATE_CAMPUS_TEMPLATE:' + template.id);
    seen.add(template.id);
    templates.push(template);
  }
  return templates;
}

const templates = await loadCampusTemplates();
export const CAMPUS_SITES = Object.fromEntries(templates.map(template => [template.id, template]));
export const CAMPUS_SITE_IDS = Object.keys(CAMPUS_SITES);

export function campusSite(site) {
  const template = CAMPUS_SITES[site];
  if (!template) throw new Error('UNKNOWN_CAMPUS_SITE');
  return template;
}

export function campusSourceLabel(source) {
  return 'campus:' + source.site;
}

export async function collectCampusSource(source, context) {
  return collectWithTemplate(campusSite(source.site), source, context);
}

export function campusFeedList(site) {
  return campusSite(site).feeds.map(feed => ({ key: feed.key, name: feed.name }));
}
