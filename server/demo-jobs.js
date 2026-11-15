import { today } from './domain.js';

const catalog = [
  ['互联网', ['青屿互联','枫桥网络','栖原数字','明湾科技'], ['后端开发工程师','移动端开发工程师','数据开发工程师','产品助理','用户运营专员','软件测试工程师']],
  ['新能源', ['澄光能源','晴岸电驱','北屿储能','逐风电气'], ['电池测试工程师','电气设计工程师','储能系统工程师','工艺工程师','供应商质量工程师','项目交付专员']],
  ['智能制造', ['砺石智造','泽川自动化','辰岛精工','栖岭装备'], ['机械设计工程师','自动化控制工程师','设备工程师','精益生产专员','工业视觉工程师','现场应用工程师']],
  ['金融', ['澄湾金融','青垣投资','临川资管','松岸数科'], ['风险策略分析师','金融数据分析师','合规助理','运营管理培训生','资产研究助理','金融科技工程师']],
  ['医疗健康', ['青栎医疗','微澜诊断','云岸医械','和穗健康'], ['医学信息专员','临床运营助理','医疗器械工程师','质量体系专员','生物数据分析师','产品注册专员']],
  ['消费品', ['晴岚生活','云禾食品','溪桥家居','澄田日化'], ['品牌营销专员','渠道运营专员','消费者研究助理','供应计划专员','电商运营专员','包装设计助理']],
  ['物流供应链', ['顺屿物流','启禾供应链','云栈仓配','杉途运输'], ['物流规划专员','仓储运营专员','采购助理','配送策略分析师','供应链管理培训生','运输调度专员']],
  ['传媒', ['鹿鸣传媒','晴窗影业','望川出版','岚洲内容'], ['短视频编导助理','内容编辑','广告策划助理','版权运营专员','活动执行专员','媒介投放专员']],
  ['设计', ['白屿设计','溪影体验','栖木创意','松里视觉'], ['交互设计师','品牌设计师','工业设计师','信息设计师','用户研究助理','视觉设计师']],
  ['半导体', ['明砾微电子','方岭芯片','铂湾半导体','景栖集成'], ['数字验证工程师','模拟版图工程师','芯片测试工程师','封装工艺工程师','良率分析工程师','硬件应用工程师']],
];

const cities = ['北京','上海','深圳','广州','杭州','南京','苏州','合肥','武汉','成都','重庆','西安','厦门','天津','宁波','长沙','无锡','青岛','济南','郑州','珠海','佛山','东莞','福州','昆明'];

export function demoCatalog(now) {
  const day = (offset) => today(new Date(+now + offset * 86400000));
  const year = Number(day(0).slice(0, 4));
  return catalog.flatMap(([industry, companies, roles], sector) =>
    companies.flatMap((company, employer) =>
      roles.flatMap((title, role) => Array.from({ length: 5 }, (_, office) => {
        const city = cities[(sector * 7 + employer * 3 + office * 5) % cities.length];
        const cycle = (sector * 3 + employer * 5 + role * 7 + office * 11) % 40;
        const cohort = (year + 1 + Number(cycle >= 33)) + '届';
        const longOpen = cycle === 4;
        const startsAt = cycle === 0 ? day(8) : cycle === 3 || longOpen ? null : day(-30 + cycle % 19);
        const deadline = cycle === 1 ? day(-4) : cycle === 2 ? day(0) : cycle === 3 || longOpen ? null : day(12 + cycle);
        return {
          sourceSystem: 'career-demo',
          sourceId: `catalog-${sector}-${employer}-${role}-${office}`,
          company, title, cities: [city], industry, cohort, startsAt, deadline, longOpen,
          sourceName: '合成校招样本',
          description: `这是面向${cohort}的${city}校招示例。${company}的${industry}团队拟招聘${title}，示例流程包括简历筛选、岗位面试和结果通知。可用此岗位练习记录投递和更新阶段。`,
        };
      }))
    )
  );
}
