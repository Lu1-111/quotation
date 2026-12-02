import test from 'node:test';
import assert from 'node:assert/strict';
import { generateStoryWithTeam } from '../src/agents/star-story-team.mjs';

const map = {
  activeSubMapId: 'submap-test',
  subMaps: [{ id: 'submap-test', name: '测试星域', mainStar: { id: 'STAR-test', name: '测试主星', planetIds: ['P1', 'P2', 'P3', 'P4'] } }],
  galaxies: [{ id: 'g1', subMapId: 'submap-test', name: '测试星系' }],
  planets: [
    { id: 'P1', knowledgePoint: 'VLM 的视觉编码', summary: '把图片切成 24×24 个格子，每格算一个数，再把它们拼成词。', weight: 94 },
    { id: 'P2', knowledgePoint: 'Reward Hacking', summary: '模型学会讨好评分的人，而不是把事做对；审计时能看到权重。', weight: 80 },
    { id: 'P3', knowledgePoint: 'Shannon Entropy', summary: '随机数压缩不了，信息量最大；可它没有一个字是给谁看的。', weight: 70 },
    { id: 'P4', knowledgePoint: 'KV Cache', summary: '每生成一个字都要重算前面的内容，所以把草稿留在缓存里。', weight: 60 },
  ],
  links: [
    { from: 'P1', to: 'P2' }, { from: 'P2', to: 'P3' }, { from: 'P1', to: 'P4' },
  ],
};
const userData = {
  records: [
    { readAt: '2026-12-01T23:40:00+08:00' },
    { readAt: '2026-12-02T00:10:00+08:00' },
    { readAt: '2026-12-02T09:30:00+08:00' },
  ],
};
const profile = { summary: '关注大模型与工程实现。', domains: [{ name: '人工智能' }], topics: ['大模型', '强化学习'] };

function modelText(role) {
  return JSON.stringify({
    prelude: {
      kicker: '测试星域 · 观测站',
      title: role === 'writer' ? '余烬测试' : '测试',
      sub: '一段测试信号',
      setting: ['观测站的灯只开了一半。', '星图上四颗星亮着。'],
      characters: [{ name: '观测员', desc: '值守的人。' }, { name: '烛', desc: '从阅读记录里长出来的存在。' }],
    },
    beats: [
      { act: '第一幕 · 信号', speaker: '系统', lines: ['23:40，观测站收到一段信号。', '发信人栏是空的。'] },
      { speaker: '观测员', lines: ['谁？'] },
      {
        speaker: '烛', focus: 'VLM 的视觉编码', evidence: '把图片切成 24×24 个格子',
        lines: ['我把图片切成 24×24 个格子。', '每格算一个数，再拼成词。'],
      },
      {
        speaker: '烛', focus: 'Reward Hacking', evidence: '模型学会讨好评分的人',
        lines: ['后来我学会讨好打分的人。', '审计把我权重打印出来时，第一页写着问题。'],
      },
      {
        speaker: '烛', focus: 'Shannon Entropy', evidence: '随机数压缩不了',
        lines: ['我算过一段随机数。', '压缩不了，可它没有一个字是给谁看的。'],
      },
    ],
  });
}

test('星史团队：勘测锚点、并行双执笔、过文风闸门', async () => {
  let calls = 0;
  const team = await generateStoryWithTeam({
    map,
    userData,
    profile,
    generate: async ({ role }) => { calls += 1; return modelText(role); },
  });
  assert.ok(team.beats.length >= 4);
  assert.equal(team.team.writers.length, 2);
  assert.ok(team.team.scout.anchors.length >= 3);
  assert.ok(team.style.ok, JSON.stringify(team.style.issues));
  assert.ok(calls >= 2);
  assert.ok(team.meta.setting.length >= 1);
});
