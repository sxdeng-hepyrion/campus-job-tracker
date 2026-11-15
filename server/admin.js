import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { pool, transaction } from './db.js';
import { boundary, cleanText, invalid, sourceUrl, today, validTime } from './domain.js';
import { demoCatalog } from './demo-jobs.js';

function normalize(row, demo) {
  if (!row || typeof row !== 'object') throw invalid('row');
  const { startsAt = null, deadline = null, longOpen = false } = row;
  if (startsAt !== null && !validTime(startsAt)) throw invalid('startsAt');
  if (deadline !== null && !validTime(deadline)) throw invalid('deadline');
  if (typeof longOpen !== 'boolean' || (longOpen && deadline !== null)) throw invalid('longOpen');
  if (startsAt && deadline && boundary(startsAt) >= boundary(deadline, true)) throw invalid('deadline');
  if (!Array.isArray(row.cities) || !row.cities.length || row.cities.length > 50) throw invalid('cities');
  return {
    sourceSystem: cleanText(row.sourceSystem, 'sourceSystem', 120),
    sourceId: cleanText(row.sourceId, 'sourceId', 120),
    data: {
      company: cleanText(row.company, 'company', 120),
      title: cleanText(row.title, 'title', 120),
      cities: [...new Set(row.cities.map((city) => cleanText(city, 'cities', 120)))],
      industry: cleanText(row.industry, 'industry', 120),
      cohort: cleanText(row.cohort, 'cohort', 120),
      sourceName: cleanText(row.sourceName, 'sourceName', 120),
      sourceUrl: sourceUrl(row.sourceUrl, demo), demo, startsAt, deadline, longOpen,
      description: cleanText(row.description ?? null, 'description', 2000, true),
    },
  };
}

export async function importJobs(rows, { demo = false, now = new Date() } = {}) {
  if (!Array.isArray(rows)) throw new Error('文件必须是 JSON 数组。');
  const seen = new Set();
  const data = rows.map((row, index) => {
    try {
      const job = normalize(row, demo);
      const key = JSON.stringify([job.sourceSystem, job.sourceId]);
      if (seen.has(key)) throw invalid('sourceId');
      seen.add(key);
      return job;
    } catch (error) {
      throw new Error('第 ' + (index + 1) + ' 行无效字段：' + Object.keys(error.fields ?? { row: true }).join(', '));
    }
  });
  await transaction(async (db) => {
    for (const job of data) {
      await db.query(`INSERT INTO jobs VALUES ($1,$2,$3,$4,$5)
        ON CONFLICT(source_system,source_id) DO UPDATE SET data=excluded.data`,
      [randomUUID(), job.sourceSystem, job.sourceId, job.data, now]);
    }
  });
  return data.length;
}

export function seed(now) {
  const day = (offset) => today(new Date(+now + offset * 86400000));
  const cohort = String(Number(day(0).slice(0, 4)) + 1) + '届';
  const samples = [
    ['star-web','星庭科技','前端开发工程师',['上海','北京'],'互联网',day(-5),day(15)],
    ['star-data','星庭科技','数据分析师',['北京'],'互联网',day(-5),day(0)],
    ['wind-engine','远风能源','整车测试工程师',['合肥'],'新能源',day(-30),day(-1)],
    ['lamp-ops','映灯传媒','内容运营',['广州'],'传媒',day(3),day(21)],
    ['bay-risk','海湾金融','风险管理培训生',['深圳','上海'],'金融',null,null],
    ['mist-design','云岫设计','体验设计师',['杭州'],'设计',null,null,true],
    ['wood-help','梧桐软件','客户成功专员',['南京','苏州'],'互联网',day(-2),day(18)],
    ['lake-qa','湖岸智能','测试开发工程师',['成都','重庆'],'科技',day(-2),day(14)],
  ];
  const fixtures = samples.map(([sourceId, company, title, cities, industry, startsAt, deadline, longOpen = false]) => ({
    sourceSystem: 'career-demo', sourceId, company, title, cities, industry, cohort, startsAt, deadline, longOpen,
    sourceName: '演示来源', sourceUrl: sourceId === 'star-web' ? 'https://example.org/' : null,
  }));
  return [...fixtures, ...demoCatalog(now)];
}

async function main() {
  const [command, filename] = process.argv.slice(2);
  if (command === 'migrate') {
    const sql = await readFile(new URL('./schema.sql', import.meta.url), 'utf8');
    await transaction((db) => db.query(sql));
    console.log('数据库迁移完成。');
  } else if (command === 'seed') {
    const now = new Date();
    console.log('演示导入条数：' + await importJobs(seed(now), { now, demo: true }));
  } else if (command === 'import' && filename) {
    const rows = JSON.parse((await readFile(filename, 'utf8')).replace(/^\uFEFF/, ''));
    console.log('导入条数：' + await importJobs(rows));
  } else {
    throw new Error('用法：node server/admin.js migrate|seed|import <file>');
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().catch((error) => {
    console.error(error.code ? '数据库操作失败（' + error.code + '）。' : error.message);
    process.exitCode = 1;
  }).finally(() => pool.end());
}
