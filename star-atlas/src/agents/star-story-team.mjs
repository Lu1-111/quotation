// 星史子智能体团队：
// - scout：不调模型，读取星图/画像/阅读时间，选锚点并生成写作简报；
// - writer-a / writer-b：两个不同文风的执笔，并行写初稿；
// - editor：文风闸门选稿，必要时再改一版。
// 目标：每个用户的星图、阅读习惯不同，锚点、冲突和叙事顺序也不同；同时把两次执笔并行，避免串行等待。
import { createHash } from 'node:crypto';
import { lintStory } from './story-style.mjs';

export const MIN_STORY_PLANETS = 4;
const MAX_PLANETS = 8;

function normalize(text) {
  return String(text || '').replace(/\s+/g, ' ').trim();
}
function clampLines(lines, max = 3) {
  return (Array.isArray(lines) ? lines : []).map((line) => [...String(line || '').trim()].slice(0, 34).join('')).filter(Boolean).slice(0, max);
}
function planetName(planet) {
  return planet?.knowledgePoint || planet?.name || planet?.id || '未命名';
}
function noteOf(planet) {
  return normalize(planet?.summary || planet?.note || '').replace(/^核心要点[:：]\s*/, '');
}
export function resolveSubMapSlice(map, subMapId = null) {
  const targetId = String(subMapId || '').trim();
  const subMaps = Array.isArray(map?.subMaps) ? map.subMaps : [];
  const subMap =
    (targetId ? subMaps.find((item) => item.id === targetId) : null) ||
    subMaps.find((item) => item.id === map?.activeSubMapId) ||
    subMaps[0] ||
    null;
  if (!subMap) return { subMap: null, planets: [], links: [], galaxies: [] };

  const allPlanets = Array.isArray(map?.planets) ? map.planets : [];
  let planets = allPlanets.filter((planet) => planet.subMapId === subMap.id);
  if (!planets.length && Array.isArray(subMap?.mainStar?.planetIds) && subMap.mainStar.planetIds.length) {
    const ids = new Set(subMap.mainStar.planetIds);
    planets = allPlanets.filter((planet) => ids.has(planet.id));
  }
  const planetIds = new Set(planets.map((p) => p.id));
  const links = (Array.isArray(map?.links) ? map.links : []).filter(
    (link) => planetIds.has(link.from) && planetIds.has(link.to),
  );
  const galaxies = (Array.isArray(map?.galaxies) ? map.galaxies : []).filter(
    (galaxy) => galaxy.subMapId === subMap.id,
  );
  return { subMap, planets: planets.slice(0, 40), links, galaxies };
}

export function computeSubMapStoryFingerprint(map, subMapId = null) {
  const { subMap, planets, links, galaxies } = resolveSubMapSlice(map, subMapId);
  if (!subMap) return '';
  const payload = {
    id: subMap.id,
    name: subMap.name || '',
    mainStar: subMap.mainStar?.name || '',
    galaxies: galaxies.map((g) => `${g.id}:${g.name || ''}`).sort(),
    planets: planets
      .map((p) => ({
        id: p.id,
        name: planetName(p),
        weight: Number(p.weight) || 0,
        summary: noteOf(p).slice(0, 120),
      }))
      .sort((a, b) => String(a.id).localeCompare(String(b.id))),
    links: links
      .map((l) => `${l.from}->${l.to}`)
      .sort(),
  };
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex').slice(0, 16);
}

function activeMap(map, subMapId = null) {
  return resolveSubMapSlice(map, subMapId);
}
function behaviorBrief(userData, profile) {
  const records = Array.isArray(userData?.records) ? userData.records : [];
  const times = records
    .map((record) => record.readAt || record.observedAt || record.sourceReadTime)
    .map((value) => new Date(value))
    .filter((date) => !Number.isNaN(date.getTime()));
  const hours = new Array(24).fill(0);
  const days = new Set();
  for (const date of times) {
    hours[date.getHours()] += 1;
    days.add(date.toISOString().slice(0, 10));
  }
  const total = times.length || 1;
  const share = (indices) => Math.round(indices.reduce((sum, hour) => sum + hours[hour], 0) / total * 100);
  const topHours = hours.map((count, hour) => [hour, count]).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([hour]) => `${hour}:00`);
  const domains = (profile?.domains || []).slice(0, 4).map((item) => item.name).filter(Boolean);
  const topics = (profile?.topics || []).slice(0, 6);
  const shifts = (profile?.shifts || []).map((item) => item.summary || item.title || '').filter(Boolean).slice(0, 2);
  const parts = [];
  if (records.length) parts.push(`阅读记录 ${records.length} 条，覆盖 ${days.size} 天`);
  if (times.length) {
    parts.push(`夜间22-2点 ${share([22, 23, 0, 1])}%，傍晚18-22点 ${share([18, 19, 20, 21])}%，上午6-12点 ${share([6, 7, 8, 9, 10, 11])}%`);
    parts.push(`最常出现的小时：${topHours.join('、')}`);
    parts.push(`平均每个活跃日 ${(records.length / Math.max(1, days.size)).toFixed(1)} 条`);
  }
  if (domains.length) parts.push(`常看领域：${domains.join('、')}`);
  if (topics.length) parts.push(`高频主题：${topics.join('、')}`);
  if (profile?.summary) parts.push(`已有画像：${String(profile.summary).slice(0, 220)}`);
  if (shifts.length) parts.push(`兴趣变化：${shifts.join('；')}`);
  if (parts.length < 2) parts.push('记录较少：不要编造具体作息，用通用但克制的细节');
  return parts.join('；');
}
function selectScout(map, userData, profile, subMapId = null) {
  const { subMap, planets, links, galaxies } = activeMap(map, subMapId);
  const byWeight = [...planets].sort((a, b) => (Number(b.weight) || 0) - (Number(a.weight) || 0));
  const degree = new Map(planets.map((planet) => [planet.id, 0]));
  for (const link of links) {
    degree.set(link.from, (degree.get(link.from) || 0) + 1);
    degree.set(link.to, (degree.get(link.to) || 0) + 1);
  }
  const pick = (kinds) => byWeight.find((planet) => kinds.some((kind) => kind.test(`${planetName(planet)} ${noteOf(planet)}`)));
  const used = new Set();
  const take = (planet) => {
    if (!planet || used.has(planet.id)) return null;
    used.add(planet.id);
    return planet;
  };
  const opening = take(byWeight[0]);
  const crack = take(pick([/reward|hacking|风险|偏差|误导|失败|反噬|讨好/])) || take(byWeight[1]);
  const turn = take(pick([/熵|信息|因果|时间|记忆|遗忘|不确定性|entropy/])) || take([...planets].sort((a, b) => (degree.get(b.id) || 0) - (degree.get(a.id) || 0))[0]);
  const outer = take([...planets].sort((a, b) => (degree.get(a.id) || 0) - (degree.get(b.id) || 0))[0]) || take(byWeight[2]);
  const anchors = [];
  const add = (planet, role, intent) => {
    if (!planet || anchors.some((item) => item.id === planet.id)) return;
    anchors.push({ id: planet.id, name: planetName(planet), role, intent, evidence: noteOf(planet).slice(0, 48) });
  };
  add(opening, '入口', '它是这张星图里最亮、最先被看见的星');
  add(crack, '裂缝', '这里有一个绕不过去的矛盾或代价');
  add(turn, '转折', '这里适合让人物改变看法');
  add(outer, '远星', '它在边缘，代表还没有被连起来的东西');
  for (const planet of byWeight) {
    if (anchors.length >= Math.min(5, MAX_PLANETS)) break;
    add(planet, '回声', '一段次要但具体的记忆');
  }
  const behavior = behaviorBrief(userData, profile);
  const plot = anchors.map((anchor) => `- ${anchor.role}「${anchor.name}」：${anchor.intent}；笔记线索：${anchor.evidence || '无摘要'}`).join('\n');
  const brief = [
    `星域名：${subMap?.name || '未知星域'}；主星：${subMap?.mainStar?.name || subMap?.name || '主星'}；星系：${galaxies.map((item) => item.name).join('、') || '未分组'}。`,
    `星图关系：${planets.length} 颗星球、${links.length} 条引力线。`,
    `读者行为线索（只用于塑造角色的习惯，不要直接报数字、不要贴标签、不要心理诊断）：${behavior}`,
    `叙事锚点：\n${plot}`,
    '请把读者“在什么时间读、反复回到什么主题、读得广还是深”变成角色的具体动作和环境，而不是写成旁白总结。',
  ].join('\n');
  return {
    subMap, planets, links, anchors, behavior, brief,
    meta: {
      kicker: `${subMap?.name || '深空观测站'} · 星史`,
      title: anchors[0]?.name ? `余烬：${anchors[0].name}` : '余烬',
      sub: '一段由你的阅读长出来的故事',
    },
  };
}

function writerPrompt(scout, style) {
  const schema = '{"prelude":{"kicker":"...","title":"...","sub":"...","setting":["背景句1","背景句2"],"characters":[{"name":"观测员","desc":"..."},{"name":"烛","desc":"..."}]},"beats":[{"act":"第一幕 · ...","speaker":"系统/观测员/烛/回声","lines":["..."],"focus":"锚点名","evidence":"从该锚点笔记摘的原文短语"}]}';
  return [
    `你是星史执笔 ${style.id}。写作风格：${style.directive}`,
    scout.brief,
    '硬性要求：',
    '- 只输出严格 JSON，不要 markdown 代码块；',
    '- 段数不设上限，但至少覆盖每一个叙事锚点；每段 1-3 行，每行不超过 30 个汉字；',
    '- 有角色（观测员 + 一个由记忆长出来的存在）、有具体动作/时间/数字/物件、有冲突和克制的结尾；',
    '- focus 必须是锚点名；evidence 必须从该锚点笔记原文里摘 4-20 字，不能自己编；',
    '- 禁止鱼八股：不要“你说得对/我记下了/我认/让我替你亮/不是…而是…/越…越…/比…重轻稳”，不要每段收尾升华，不要让人物说金句；',
    '- 不要直接报阅读条数、百分比，不要贴“你是 XX 型人格”标签；把行为线索变成场景细节。',
    `JSON 结构：${schema}`,
  ].join('\n');
}
function mapRawBeats(rawBeats, scout) {
  const names = scout.planets.map((planet) => [planetName(planet), planet.id]);
  const findFocus = (value) => {
    const key = normalize(value);
    if (!key) return null;
    const exact = names.find(([name]) => name === key);
    if (exact) return exact[1];
    const hit = names.find(([name]) => name.includes(key) || key.includes(name));
    return hit?.[1] || null;
  };
  return (Array.isArray(rawBeats) ? rawBeats : []).slice(0, 40).map((beat) => ({
    act: typeof beat?.act === 'string' ? beat.act.slice(0, 24) : '',
    speaker: typeof beat?.speaker === 'string' ? beat.speaker.slice(0, 12) : '',
    lines: clampLines(beat?.lines),
    focus: findFocus(beat?.focus),
    evidence: typeof beat?.evidence === 'string' ? beat.evidence.slice(0, 40) : '',
  })).filter((beat) => beat.lines.length);
}
function parseWriter(text, scout) {
  const start = String(text || '').indexOf('{');
  const end = String(text || '').lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  let data;
  try { data = JSON.parse(String(text).slice(start, end + 1)); } catch { return null; }
  const beats = mapRawBeats(data?.beats, scout);
  if (beats.length < 4) return null;
  const setting = Array.isArray(data?.prelude?.setting) ? data.prelude.setting.map((line) => normalize(line).slice(0, 90)).filter(Boolean).slice(0, 3) : [];
  const characters = (Array.isArray(data?.prelude?.characters) ? data.prelude.characters : [])
    .map((item) => [normalize(item?.name).slice(0, 12), normalize(item?.desc).slice(0, 70)]).filter(([name]) => name).slice(0, 4);
  return {
    meta: {
      kicker: normalize(data?.prelude?.kicker).slice(0, 40) || scout.meta.kicker,
      title: normalize(data?.prelude?.title).slice(0, 30) || scout.meta.title,
      sub: normalize(data?.prelude?.sub).slice(0, 50) || scout.meta.sub,
      setting: setting.length ? setting : [scout.brief.split('\n')[0]],
      characters: characters.length ? characters : [['观测员', '站点唯一的值守人。'], ['烛', '由阅读记录长出来的记忆体。']],
    },
    beats,
  };
}
function editorPrompt(scout, beats, issues) {
  return [
    '你是星史审稿人。下面这版没有通过文风检查。',
    '问题不是禁词，而是句子只有关系姿态/抽象评价，缺少动作、数字、时间、具体物件；或者 evidence 与笔记对不上。',
    `问题清单：${JSON.stringify(issues.slice(0, 10))}`,
    `原故事：${JSON.stringify(beats)}`,
    '只改被标记的句子/段落，保留幕结构、角色、focus、evidence；每句补具体动作/数字/时间/物件；不要新增金句。',
    '只输出同样的 JSON：{"prelude":{...},"beats":[{act,speaker,lines,focus,evidence}]}。',
  ].join('\n');
}

export async function generateStoryWithTeam({ map, subMapId = null, userData, profile, generate, timeoutMs = 90_000 } = {}) {
  if (typeof generate !== 'function') throw new Error('星史团队缺少模型调用函数。');
  const scout = selectScout(map, userData, profile, subMapId);
  if (!scout.subMap) {
    throw Object.assign(new Error('未找到对应的子星图。'), { status: 404, code: 'SUBMAP_NOT_FOUND' });
  }
  if (scout.planets.length < MIN_STORY_PLANETS) {
    throw Object.assign(
      new Error(`群星的秘密尚未被揭晓……当前「${scout.subMap.name || '该星域'}」仅点亮 ${scout.planets.length} 颗知识星球，至少需要点亮 ${MIN_STORY_PLANETS} 颗星球才能编织专属星史。`),
      {
        status: 400,
        code: 'TOO_FEW_PLANETS',
        minPlanets: MIN_STORY_PLANETS,
        planetCount: scout.planets.length,
        subMapId: scout.subMap.id,
        subMapName: scout.subMap.name || '',
      },
    );
  }
  if (!scout.anchors.length) throw new Error('当前星图没有可用于叙事的锚点。');
  const writers = [
    { id: 'A', directive: '冷峻、具体的观测日志。短句为主，少形容词，用设备和时间推进；人物不解释自己。' },
    { id: 'B', directive: '更贴近人的叙事。写手、习惯、房间里的物件和对话；克制，但允许一点温度。' },
  ];
  const settled = await Promise.allSettled(writers.map(async (writer) => {
    const text = await generate({
      role: 'writer',
      instructions: '你是一个克制的中文科幻短篇作者。只输出 JSON。',
      prompt: writerPrompt(scout, writer),
      temperature: writer.id === 'A' ? 0.75 : 0.9,
      timeoutMs,
    });
    return { writer: writer.id, parsed: parseWriter(text, scout) };
  }));
  const drafts = settled
    .filter((item) => item.status === 'fulfilled' && item.value.parsed)
    .map((item) => ({
      writer: item.value.writer,
      ...item.value.parsed,
      style: lintStory(item.value.parsed.beats, scout.planets),
    }));
  if (!drafts.length) throw new Error('两位执笔都没有返回可用的故事。');
  drafts.sort((a, b) => b.style.score - a.style.score);
  let best = drafts[0];
  let editor = null;
  if (!best.style.ok) {
    try {
      const text = await generate({
        role: 'editor',
        instructions: '你是严格的文学编辑，专门删掉 AI 短剧腔和关系姿态句，只保留有具体信息的叙事。只输出 JSON。',
        prompt: editorPrompt(scout, best.beats, best.style.issues),
        temperature: 0.55,
        timeoutMs,
      });
      const revised = parseWriter(text, scout);
      if (revised) {
        const revisedStyle = lintStory(revised.beats, scout.planets);
        if (revisedStyle.score >= best.style.score) {
          best = { ...revised, writer: `${best.writer}→editor`, style: revisedStyle };
          editor = revisedStyle;
        }
      }
    } catch {
      // 编辑失败就保留最佳稿，最终仍由接口闸门决定是否返回
    }
  }
  return {
    subMapId: scout.subMap.id,
    subMapName: scout.subMap.name || '',
    subMapFingerprint: computeSubMapStoryFingerprint(map, scout.subMap.id),
    planetCount: scout.planets.length,
    meta: best.meta,
    beats: best.beats,
    style: best.style,
    team: {
      scout: { anchors: scout.anchors.map(({ name, role }) => ({ name, role })), behavior: scout.behavior },
      writers: drafts.map((draft) => ({ writer: draft.writer, score: draft.style.score, ok: draft.style.ok })),
      editor: editor ? { score: editor.score, ok: editor.ok } : null,
    },
  };
}
