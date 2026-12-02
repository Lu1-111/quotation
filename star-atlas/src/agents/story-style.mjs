// 星史文风闸门：不靠禁词表，检查“句子有没有信息/动作/具体细节”，并检查是否真的用了该用户的笔记。
const FISH_PATTERNS = [
  { re: /(你说得对|我认了?|我记下|我记住|这话我收|这句我收|接住|我留着|我不拦|我守|我陪|别怕|有我在|交给我|信我)/, reason: '关系确认/姿态句' },
  { re: /不是[^。！？]{1,24}而是/, reason: '“不是…而是…”金句结构' },
  { re: /越[^。！？]{1,10}越[^。！？]{1,10}/, reason: '“越…越…”格言结构' },
  { re: /比[^。！？]{1,8}(重|轻|稳|平|沉)/, reason: '“比…重/轻/稳”关系量化' },
  { re: /(让我替你|替你亮|别回头|你走吧|你先走|我等你|你等我)/, reason: '短剧式关系台词' },
  { re: /(意义|答案|命运|孤独|自由|人性|宇宙|时间|世界|自己)的?(意义|答案|本质|尽头|底色|形状|重量)/, reason: '抽象升华句' },
  { re: /(接得漂亮|这条我|这话我|很稳|真稳)/, reason: '鱼八股固定话术' },
  { re: /(他们让我|让我做选择|给我一个分数|给你一个分数|重新来过)/, reason: '抽象规则概述' },
  { re: /(想留下来|说话的方式|你的样子|你的声音|你笑起来|舍不得)/, reason: '短剧式关系台词' },
];
const ACTION_WORDS = /(走|跑|拿|放|打开|关掉|删|算|看|听|写|改|发|测|复制|粘贴|切|烧|停|亮|暗|响|抖|落|抬|推|拉|捡|丢|站|坐|等|问|答|按|点|敲|翻|读|存|取|清|留|移|转|飞|熄|亮起|签|填|切|拆|拼|装|拔|插|拧|锁|打开|关闭)/;
const CONCRETE = new RegExp(`(\\d|分钟|小时|天|年|光年|米|秒|%|倍|点|号|月|日|周|步|次|颗|张|条|行|页|「|${ACTION_WORDS.source})`);
const ABSTRACT_END = /(意义|答案|命运|孤独|自由|人性|宇宙|时间|世界|自己|真心|沉默|遗憾|选择|记忆|光|黑暗|远方|活着)$/;

function normalize(text) {
  return String(text || '').replace(/[\s，。！？；：、“”‘’（）()「」《》…—·,.!?;:'"<>]/g, '');
}
function sharedBigrams(a, b) {
  const left = normalize(a); const right = normalize(b);
  if (left.length < 2 || right.length < 2) return 0;
  const grams = new Set();
  for (let i = 0; i < left.length - 1; i += 1) grams.add(left.slice(i, i + 2));
  let hits = 0;
  for (let i = 0; i < right.length - 1; i += 1) if (grams.has(right.slice(i, i + 2))) hits += 1;
  return hits;
}
export function lintStory(beats, planets = []) {
  const issues = [];
  let lineCount = 0;
  for (let index = 0; index < beats.length; index += 1) {
    const beat = beats[index] || {};
    const focusPlanet = (planets || []).find((planet) => planet.id === beat.focus);
    if (beat.evidence && focusPlanet) {
      const overlap = sharedBigrams(beat.evidence, focusPlanet.summary || '');
      if (normalize(beat.evidence).length < 4 || overlap < 3) {
        issues.push({ index, line: '', type: 'ungrounded', reason: 'evidence 与所选星球笔记缺少共同细节' });
      }
    }
    for (const rawLine of Array.isArray(beat.lines) ? beat.lines : []) {
      const line = String(rawLine || '').trim();
      if (!line) continue;
      lineCount += 1;
      for (const rule of FISH_PATTERNS) {
        if (rule.re.test(line)) {
          issues.push({ index, line, type: 'fish', reason: rule.reason });
          break;
        }
      }
      const plain = normalize(line);
      if (plain.length >= 8 && !CONCRETE.test(line) && ABSTRACT_END.test(plain)) {
        issues.push({ index, line, type: 'posture', reason: '只有抽象评价，没有动作/数字/具体物件' });
      }
    }
  }
  const fishCount = issues.filter((issue) => issue.type === 'fish').length;
  const postureCount = issues.filter((issue) => issue.type === 'posture').length;
  const ungroundedCount = issues.filter((issue) => issue.type === 'ungrounded').length;
  const ok = fishCount === 0
    && postureCount <= Math.max(1, Math.floor(lineCount * 0.08))
    && ungroundedCount <= Math.max(1, Math.floor(beats.length * 0.2));
  const score = Math.max(0, Math.round(100 - fishCount * 18 - postureCount * 8 - ungroundedCount * 10));
  return { ok, score, issues, lineCount };
}
