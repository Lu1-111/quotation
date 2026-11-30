// 宇宙星域诗意标语与多情境文案随机轮换库：
// 摒弃所有机械工作进程提示，同一位置提供多条凝练高级的宇宙意象表达，每次触发自动随机轮换。

export const BRAND_CN = '可知星域';
export const BRAND_EN = 'NOOSPHERE';

const POOLS = {
  coverHero: [
    {
      titleHtml: '思想落处，<br>皆成星辰。',
      lede: '漫游于你亲手点亮的认知深空，听见群星回响。',
      stage: '轻触星核，步入星海',
    },
    {
      titleHtml: '万念流转，<br>聚作星河。',
      lede: '每一次沉思与追问，都在暗夜深处燃起新的坐标。',
      stage: '凝望星核，启程远航',
    },
    {
      titleHtml: '以阅历为轨，<br>织就无垠星穹。',
      lede: '拨开未知暗雾，寻访属于你的真理群星。',
      stage: '轻点星核，推开星门',
    },
    {
      titleHtml: '群星无声，<br>映照思想疆域。',
      lede: '跨越光年与迷雾，让散落的洞见聚成永恒星系。',
      stage: '触碰中心星球，步入深空',
    },
  ],

  warp: [
    { kicker: 'HYPERLANE · 跃迁', title: '跃迁诸界…', sub: '星轨折叠，正穿过未知光年' },
    { kicker: 'HYPERLANE · 跃迁', title: '循光而往…', sub: '沿思想引力场跃入下一座星辰' },
    { kicker: 'HYPERLANE · 跃迁', title: '破界星驰…', sub: '穿过星链微光，奔赴远方坐标' },
    { kicker: 'HYPERLANE · 跃迁', title: '星脉共振…', sub: '跨越无垠虚空，回应另一颗星的低语' },
  ],

  frontier: [
    { kicker: 'FRONTIER · 远征', title: '启航未知星域…', sub: '拨开混沌暗雾，寻觅未曾涉足的星海' },
    { kicker: 'FRONTIER · 远征', title: '破雾寻星…', sub: '向无名深空投出一束探寻之光' },
    { kicker: 'FRONTIER · 远征', title: '远征深空边疆…', sub: '在地图之外的漆黑星幕中测绘新境' },
    { kicker: 'FRONTIER · 远征', title: '涉足未竟之境…', sub: '于寂静暗域尽头，倾听新世界的初啼' },
  ],

  pioneer: [
    { kicker: 'ORBITAL SCAN · 拓星', title: '抵近未知星体…', sub: '环绕星体俯瞰全貌，静候思想苏醒' },
    { kicker: 'ORBITAL SCAN · 拓星', title: '初遇新星…', sub: '展开轨道观测视野，凝视新知的脉络' },
    { kicker: 'ORBITAL SCAN · 拓星', title: '测绘星体轮廓…', sub: '在寂静轨道上，解码这颗星辰的前世今生' },
    { kicker: 'ORBITAL SCAN · 拓星', title: '步入行星轨道…', sub: '星环缓缓展开，未知之境近在咫尺' },
  ],

  satellites: [
    { kicker: 'SATELLITES · 星环', title: '铸造环绕卫星…', sub: '以微光为阶，构筑通往核心的星环' },
    { kicker: 'SATELLITES · 星环', title: '群卫入轨…', sub: '数颗知识卫星正沿引力切线滑入轨道' },
    { kicker: 'SATELLITES · 星环', title: '星环初成…', sub: '于主星之外织就前置知识的微光星轨' },
    { kicker: 'SATELLITES · 星环', title: '牵引微星…', sub: '散落的基石概念正围绕星体缓缓聚拢' },
  ],

  reading: [
    { kicker: 'LANDING · 着陆', title: '降落星表…', sub: '穿过稀薄大气，深入思想的核心腹地' },
    { kicker: 'LANDING · 着陆', title: '深入星核…', sub: '展开文字与洞见的长卷，群卫随行护航' },
    { kicker: 'LANDING · 着陆', title: '步入观测舱…', sub: '静谧星夜之中，与远方的智识对话' },
  ],

  ignite: [
    { kicker: 'IGNITION · 点亮', title: '点亮新星…', sub: '星核苏醒，暗雾自此退散' },
    { kicker: 'IGNITION · 点亮', title: '星火初燃…', sub: '一座全新的思想坐标已镌刻入星海' },
    { kicker: 'IGNITION · 点亮', title: '群星归位…', sub: '微光汇聚成炬，照亮这片无垠疆域' },
    { kicker: 'IGNITION · 点亮', title: '新星永驻…', sub: '从此在你的可知星域里熠熠生辉' },
  ],

  submap: [
    { kicker: 'STARGATE · 星域', title: '跨域巡航…', sub: '星门轻启，驶向另一片浩瀚星域' },
    { kicker: 'STARGATE · 星域', title: '星图切转…', sub: '跨越星系鸿沟，重构眼前深空' },
    { kicker: 'STARGATE · 星域', title: '漫游群域…', sub: '沿星海航道，切入新的认知象限' },
    { kicker: 'STARGATE · 星域', title: '星海易景…', sub: '群星缓缓流转，新的天穹正在展开' },
  ],

  fold: [
    { kicker: 'CONVERGENCE · 折叠', title: '星域折叠…', sub: '双星引力交汇，两片星海正合而为一' },
    { kicker: 'CONVERGENCE · 折叠', title: '维度坍缩…', sub: '同源星域彼此牵引，归入同一恒星疆界' },
    { kicker: 'CONVERGENCE · 折叠', title: '星海合流…', sub: '跨越空间褶皱，群星重归宏阔一体' },
    { kicker: 'CONVERGENCE · 折叠', title: '归源聚星…', sub: '星域边界消融，恒星辉光愈发炽盛' },
  ],

  portal: [
    { kicker: 'NOOSPHERE · 渡航', title: '往返星港…', sub: '穿过静谧观测闸门，步入星穹' },
    { kicker: 'NOOSPHERE · 渡航', title: '启程星海…', sub: '沿着微光星轨平稳过渡' },
    { kicker: 'NOOSPHERE · 渡航', title: '归航主星…', sub: '收拢浩瀚视野，重返中心星球' },
    { kicker: 'NOOSPHERE · 渡航', title: '星港交接…', sub: '于星光与宁静之间悄然流转' },
  ],

  sync: [
    { kicker: 'CONVERGE · 观象', title: '汇聚星尘…', sub: '散落的阅读微光正凝结成新的星轨' },
    { kicker: 'CONVERGE · 观象', title: '织就星海…', sub: '群星正沿着思想引力缓缓归位' },
    { kicker: 'CONVERGE · 观象', title: '星象更新…', sub: '新的星辰正在深空之中悄然成形' },
    { kicker: 'CONVERGE · 观象', title: '星潮涌动…', sub: '远方传来的讯息正化作璀璨星图' },
  ],
};

const lastPicked = new Map();

export function pickCosmicCopy(category, overrides = {}) {
  const list = POOLS[category] || POOLS.portal;
  let idx = Math.floor(Math.random() * list.length);
  if (list.length > 1 && lastPicked.get(category) === idx) {
    idx = (idx + 1 + Math.floor(Math.random() * (list.length - 1))) % list.length;
  }
  lastPicked.set(category, idx);
  return { ...list[idx], ...overrides };
}
