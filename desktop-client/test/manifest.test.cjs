const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { loadClientConfig, listEnabledServices, resolveServiceCommand, buildServiceEnv, managedOrigins } = require('../src/manifest.cjs');

const fixtures = path.join(__dirname, 'fixtures');
const fixtureRepo = path.join(fixtures, 'manifest-repo');

const writeJson = (dir, name, value) => {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name);
  fs.writeFileSync(file, JSON.stringify(value));
  return file;
};

// .env 与 node_modules 会被仓库根 .gitignore 忽略，不能作为提交进仓库的夹具。
// 每个用例把模板复制到临时目录，再按需生成 .env 与 node_modules，结束后在 finally 里删除。
function makeRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qc-manifest-repo-'));
  const repo = path.join(dir, 'manifest-repo');
  fs.cpSync(fixtureRepo, repo, { recursive: true });
  const writeEnv = (module, content) => fs.writeFileSync(path.join(repo, module, '.env'), content);
  writeEnv('agent', 'AGENT_HOST=0.0.0.0\n');
  writeEnv('clean', '# 没有 STAR_ATLAS_HOST：envDefaults 应该补上默认值。\nFAKE_TITLE=假标题\n');
  writeEnv('star-atlas', '# 故意提供 STAR_ATLAS_HOST，验证 buildServiceEnv 不会覆盖 .env 里已有的键。\nSTAR_ATLAS_HOST=0.0.0.0\nFAKE_NOTE=中文注释值\n');
  writeEnv('empty-env', '# 用户把 STAR_ATLAS_HOST 显式写成空字符串：视为未表态。\nSTAR_ATLAS_HOST=\nFAKE_TITLE=空值测试\n');
  const zodDir = path.join(repo, 'star-atlas', 'node_modules', 'zod');
  fs.mkdirSync(zodDir, { recursive: true });
  fs.writeFileSync(path.join(zodDir, 'package.json'), JSON.stringify({ name: 'zod', version: '4.6.7' }));
  return { dir, repo };
}

function withRepo(fn) {
  return async () => {
    const { dir, repo } = makeRepo();
    try { await fn(repo); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  };
}

test('resolveServiceCommand 原样还原 agent 的 serve:workbench:starfield', withRepo(async (repo) => {
  const command = resolveServiceCommand({ id: 'agent', module: 'agent', script: 'serve:workbench:starfield' }, repo);
  assert.equal(command.source, 'npm-script');
  assert.equal(command.cwd, path.join(repo, 'agent'));
  assert.deepEqual(command.nodeOptions, ['--env-file-if-exists=.env']);
  assert.equal(command.entry, path.join(repo, 'agent', 'web.mjs'));
  assert.deepEqual(command.entryArgs, ['--with-starfield']);
  assert.deepEqual(command.envFiles, [path.join(repo, 'agent', '.env')]);
}));

test('resolveServiceCommand 还原 star-atlas 的多 env-file start', withRepo(async (repo) => {
  const command = resolveServiceCommand({ id: 'atlas', module: 'star-atlas', script: 'start' }, repo);
  assert.equal(command.source, 'npm-script');
  assert.deepEqual(command.nodeOptions, ['--env-file-if-exists=../.env', '--env-file-if-exists=.env']);
  assert.equal(command.entry, path.join(repo, 'star-atlas', 'src', 'server.mjs'));
  assert.deepEqual(command.entryArgs, []);
  // ../.env 按模块目录解析到仓库根，不要求存在。
  assert.deepEqual(command.envFiles, [path.join(repo, '.env'), path.join(repo, 'star-atlas', '.env')]);
}));

test('resolveServiceCommand 支持带引号的 token 与 .exe 写法', withRepo(async (repo) => {
  const command = resolveServiceCommand({ id: 'agent', module: 'agent', script: 'quoted' }, repo);
  assert.equal(command.entry, path.join(repo, 'agent', 'q app.mjs'));
  assert.deepEqual(command.entryArgs, ['--a']);
}));

test('含 shell 元字符的 script 回退到 service.command', withRepo(async (repo) => {
  const command = resolveServiceCommand({ id: 'x', module: 'agent', script: 'broken', command: ['web.mjs', '--x'] }, repo);
  assert.equal(command.source, 'config-command');
  assert.deepEqual(command.nodeOptions, []);
  assert.equal(command.entry, path.join(repo, 'agent', 'web.mjs'));
  assert.deepEqual(command.entryArgs, ['--x']);
  assert.deepEqual(command.envFiles, []);
}));

test('script 不是 node 形态也回退到 command', withRepo(async (repo) => {
  const command = resolveServiceCommand({ id: 'x', module: 'agent', script: 'not-node', command: ['serve-cli.mjs'] }, repo);
  assert.equal(command.source, 'config-command');
  assert.equal(command.entry, path.join(repo, 'agent', 'serve-cli.mjs'));
}));

test('script 缺失且无 command → 抛中文 Error', withRepo(async (repo) => {
  assert.throws(() => resolveServiceCommand({ id: 'x', module: 'agent', script: '不存在' }, repo), /没有脚本|command 回退/);
  assert.throws(() => resolveServiceCommand({ id: 'x', module: 'agent', script: 'broken' }, repo), /command 回退/);
}));

test('入口文件不存在 → 抛中文 Error', withRepo(async (repo) => {
  assert.throws(() => resolveServiceCommand({ id: 'x', module: 'agent', script: 'ghost' }, repo), /入口文件不存在/);
  assert.throws(() => resolveServiceCommand({ id: 'x', module: 'nowhere', script: 'start' }, repo), /package.json/);
}));

test('resolveServiceCommand 拒绝仓库根之外的 module', withRepo(async (repo) => {
  assert.throws(() => resolveServiceCommand({ id: 'x', module: '../outside', script: 'start' }, repo), /仓库根之外/);
  assert.throws(() => resolveServiceCommand({ id: 'x', module: path.resolve(repo, '..', 'outside-agent'), script: 'start' }, repo), /仓库根之外/);
}));

test('buildServiceEnv：baseEnv 已有键则不覆盖', withRepo(async (repo) => {
  const command = resolveServiceCommand({ id: 'atlas', module: 'star-atlas', script: 'start' }, repo);
  const service = { id: 'atlas', envDefaults: { STAR_ATLAS_HOST: '127.0.0.1' } };
  const env = buildServiceEnv(service, command, { baseEnv: { STAR_ATLAS_HOST: '0.0.0.0' } });
  assert.equal(env.STAR_ATLAS_HOST, '0.0.0.0');
}));

test('buildServiceEnv：.env 文件已有键则不补默认值', withRepo(async (repo) => {
  // star-atlas/.env 里有 STAR_ATLAS_HOST=0.0.0.0，用户已在文件里表态，客户端不能覆盖。
  const command = resolveServiceCommand({ id: 'atlas', module: 'star-atlas', script: 'start' }, repo);
  const service = { id: 'atlas', envDefaults: { STAR_ATLAS_HOST: '127.0.0.1' } };
  const env = buildServiceEnv(service, command, { baseEnv: {} });
  assert.equal('STAR_ATLAS_HOST' in env, false);
}));

test('buildServiceEnv：两处都没有则补 127.0.0.1', withRepo(async (repo) => {
  // clean/.env 不含 STAR_ATLAS_HOST，也没有同名环境变量。
  const command = resolveServiceCommand({ id: 'clean', module: 'clean', script: 'start' }, repo);
  const service = { id: 'clean', envDefaults: { STAR_ATLAS_HOST: '127.0.0.1' } };
  const env = buildServiceEnv(service, command, { baseEnv: {} }, {});
  assert.equal(env.STAR_ATLAS_HOST, '127.0.0.1');
  // .env 里的中文键值按 UTF-8 读进来后，能阻止默认值注入（key 在文件里就视为已配置）。
  const guarded = buildServiceEnv({ id: 'clean', envDefaults: { FAKE_TITLE: '其它默认' } }, command, { baseEnv: {} });
  assert.equal('FAKE_TITLE' in guarded, false);
}));

test('buildServiceEnv：.env 里的空字符串视为未表态，仍注入默认值', withRepo(async (repo) => {
  const command = resolveServiceCommand({ id: 'e', module: 'empty-env', script: 'start' }, repo);
  const service = { id: 'e', envDefaults: { STAR_ATLAS_HOST: '127.0.0.1' } };
  const env = buildServiceEnv(service, command, { baseEnv: {} });
  assert.equal(env.STAR_ATLAS_HOST, '127.0.0.1');
  // baseEnv 里用户真正给非空值时仍然优先。
  const explicit = buildServiceEnv(service, command, { baseEnv: { STAR_ATLAS_HOST: '0.0.0.0' } });
  assert.equal(explicit.STAR_ATLAS_HOST, '0.0.0.0');
}));

test('buildServiceEnv：loopbackDefaults=false 或 applyDefaults=false 时不补', withRepo(async (repo) => {
  const command = resolveServiceCommand({ id: 'clean', module: 'clean', script: 'start' }, repo);
  const service = { id: 'clean', envDefaults: { STAR_ATLAS_HOST: '127.0.0.1' } };
  const off = buildServiceEnv(service, command, { baseEnv: {} }, { loopbackDefaults: false });
  assert.equal('STAR_ATLAS_HOST' in off, false);
  const skipped = buildServiceEnv(service, command, { baseEnv: {}, applyDefaults: false }, {});
  assert.equal('STAR_ATLAS_HOST' in skipped, false);
}));

test('loadClientConfig 读取真实 client.config.json 并通过校验', () => {
  const config = loadClientConfig(path.join(__dirname, '..', 'client.config.json'), path.join(fixtures, '不存在的本地配置.json'));
  assert.equal(config.loopbackDefaults, true);
  assert.equal(config.startup.healthTimeoutMs, 60000);
  assert.equal(config.startup.pollMs, 200);
  assert.deepEqual(listEnabledServices(config).map((s) => s.id), ['star-atlas']);
});

// 产品约束：3300（知识星图）是唯一面向最终用户的桌面服务与标签页。
test('真实配置聚焦 star-atlas 且保持后台活跃与依赖范围一致', () => {
  const config = loadClientConfig(path.join(__dirname, '..', 'client.config.json'), null);
  const enabled = listEnabledServices(config);
  assert.equal(enabled.length, 1);
  assert.equal(enabled[0].id, 'star-atlas');
  assert.equal(enabled[0].primaryPort, 3300);
  assert.deepEqual(config.installModules, ['star-atlas']);
  assert.deepEqual(config.tabs.map((t) => t.id), ['atlas']);
  assert.equal(config.tabs[0].keepAlive, true);
});

test('loadClientConfig 按 id 合并 local 覆盖配置', () => {
  const base = {
    services: [
      { id: 'a', module: 'm', script: 'start', primaryPort: 3000, ports: [3000], title: 'A' },
      { id: 'b', module: 'm', script: 'start', primaryPort: 3001, ports: [3001], enabled: false },
    ],
    tabs: [
      { id: 't1', url: 'http://127.0.0.1:3000/', service: 'a', title: '旧标题' },
      { id: 't2', url: 'http://127.0.0.1:3001/', service: 'b' },
    ],
    startup: { pollMs: 250 },
  };
  const local = {
    services: [
      // ports 数组整体替换；enabled 标量覆盖；module 保留。
      { id: 'b', enabled: true, ports: [3001, 3011] },
    ],
    tabs: [{ id: 't1', title: '新标题' }],
    startup: { healthTimeoutMs: 12345 },
    loopbackDefaults: false,
  };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qc-manifest-'));
  try {
    const baseFile = writeJson(dir, 'config.json', base);
    const localFile = writeJson(dir, 'local.json', local);
    const config = loadClientConfig(baseFile, localFile, dir);
    const b = config.services.find((s) => s.id === 'b');
    assert.equal(b.enabled, true);
    assert.deepEqual(b.ports, [3001, 3011]);
    assert.equal(b.primaryPort, 3001);
    const t1 = config.tabs.find((t) => t.id === 't1');
    assert.equal(t1.title, '新标题');
    assert.equal(t1.url, 'http://127.0.0.1:3000/');
    assert.equal(config.startup.healthTimeoutMs, 12345);
    assert.equal(config.startup.pollMs, 250);
    assert.equal(config.loopbackDefaults, false);
    // 没被 local 提到的服务保持原样，且默认值已补。
    const a = config.services.find((s) => s.id === 'a');
    assert.equal(a.enabled, true);
    assert.equal(a.required, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('loadClientConfig 拒绝 local.services/local.tabs 的非数组写法', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qc-local-shape-'));
  const base = {
    services: [{ id: 'a', module: 'm', script: 'start', primaryPort: 3000, ports: [3000] }],
    tabs: [{ id: 't', url: 'http://127.0.0.1:3000/', service: 'a' }],
  };
  try {
    const baseFile = writeJson(dir, 'config.json', base);
    const objectServices = writeJson(dir, 'object-services.json', { services: { a: { enabled: true } } });
    assert.throws(() => loadClientConfig(baseFile, objectServices, dir), /services 必须是数组/);
    const objectTabs = writeJson(dir, 'object-tabs.json', { tabs: { t: { title: '新' } } });
    assert.throws(() => loadClientConfig(baseFile, objectTabs, dir), /tabs 必须是数组/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('loadClientConfig：maxRestarts 允许 0，其余时间参数仍须正整数', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qc-startup-'));
  const service = { id: 'a', module: 'm', script: 'start', primaryPort: 3000, ports: [3000] };
  try {
    const zero = writeJson(dir, 'zero.json', { services: [service], tabs: [], startup: { maxRestarts: 0 } });
    assert.equal(loadClientConfig(zero, null, dir).startup.maxRestarts, 0);
    const negative = writeJson(dir, 'negative.json', { services: [service], tabs: [], startup: { maxRestarts: -1 } });
    assert.throws(() => loadClientConfig(negative, null, dir), /maxRestarts 必须是 >= 0/);
    const zeroPoll = writeJson(dir, 'zero-poll.json', { services: [service], tabs: [], startup: { pollMs: 0 } });
    assert.throws(() => loadClientConfig(zeroPoll, null, dir), /pollMs 必须是正整数/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('loadClientConfig 拒绝重复 tab id、保留 id、url 端口不属于服务、端口重叠、envDefaults 非字符串', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qc-invalid-'));
  const repoRoot = path.join(dir, 'repo');
  const baseService = { id: 'a', module: 'agent', script: 'start', primaryPort: 3000, ports: [3000] };
  const bad = (name, value) => {
    const file = path.join(dir, name);
    fs.writeFileSync(file, JSON.stringify(value));
    return () => loadClientConfig(file, null, repoRoot);
  };
  try {
    assert.throws(bad('dup-tab.json', {
      services: [baseService],
      tabs: [
        { id: 'same', url: 'http://127.0.0.1:3000/', service: 'a' },
        { id: 'same', url: 'http://127.0.0.1:3000/', service: 'a' },
      ],
    }), /tabs 存在重复 id/);
    assert.throws(bad('reserved-tab.json', {
      services: [baseService],
      tabs: [{ id: 'status', url: 'http://127.0.0.1:3000/', service: 'a' }],
    }), /保留值/);
    assert.throws(bad('tab-port.json', {
      services: [baseService],
      tabs: [{ id: 't', url: 'http://127.0.0.1:3999/', service: 'a' }],
    }), /url 端口 3999 不在服务「a」的 ports 里/);
    assert.throws(bad('overlap.json', {
      services: [baseService, { id: 'b', module: 'agent', script: 'start', primaryPort: 3001, ports: [3001, 3000] }],
      tabs: [],
    }), /端口 3000 重叠/);
    // 被禁用的服务不参与重叠检查：它不会由监督器拉起。
    const disabledOverlapFile = writeJson(dir, 'disabled-overlap.json', {
      services: [baseService, { id: 'b', module: 'agent', script: 'start', primaryPort: 3000, ports: [3000], enabled: false }],
      tabs: [],
    });
    assert.equal(loadClientConfig(disabledOverlapFile, null, repoRoot).services.length, 2);
    assert.throws(bad('env-default.json', {
      services: [{ ...baseService, envDefaults: { STAR_ATLAS_HOST: 1 } }],
      tabs: [],
    }), /envDefaults\.STAR_ATLAS_HOST 必须是字符串/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('loadClientConfig 拒绝指向仓库根之外的 module 与 installModules', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qc-traversal-'));
  const repoRoot = path.join(dir, 'repo');
  const service = { id: 'a', module: 'agent', script: 'start', primaryPort: 3000, ports: [3000] };
  try {
    const escaped = writeJson(dir, 'escaped.json', { services: [{ ...service, module: '../evil' }], tabs: [] });
    assert.throws(() => loadClientConfig(escaped, null, repoRoot), /仓库根之外/);
    const absolute = writeJson(dir, 'absolute.json', { services: [{ ...service, module: path.join(dir, 'evil') }], tabs: [] });
    assert.throws(() => loadClientConfig(absolute, null, repoRoot), /仓库根之外/);
    const badInstall = writeJson(dir, 'bad-install.json', { services: [service], tabs: [], installModules: ['../outside'] });
    assert.throws(() => loadClientConfig(badInstall, null, repoRoot), /installModules.*仓库根之外/);
    const emptyInstall = writeJson(dir, 'empty-install.json', { services: [service], tabs: [], installModules: [''] });
    assert.throws(() => loadClientConfig(emptyInstall, null, repoRoot), /installModules/);
    // 正常模块名不受影响。
    const good = writeJson(dir, 'good.json', { services: [service], tabs: [], installModules: ['agent', 'legacy/data-collection'] });
    const config = loadClientConfig(good, null, repoRoot);
    assert.deepEqual(config.installModules, ['agent', 'legacy/data-collection']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('loadClientConfig 对非法配置抛中文 Error', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qc-bad-'));
  const bad = (name, content) => {
    const file = path.join(dir, name);
    fs.writeFileSync(file, content);
    return () => loadClientConfig(file, null, dir);
  };
  try {
    assert.throws(bad('broken.json', '{ 不是 JSON'), /JSON 解析失败/);
    assert.throws(bad('noservices.json', JSON.stringify({ tabs: [] })), /services/);
    assert.throws(bad('badport.json', JSON.stringify({
      services: [{ id: 'a', module: 'm', primaryPort: 70000, ports: [70000] }],
      tabs: [],
    })), /1-65535/);
    assert.throws(bad('notinports.json', JSON.stringify({
      services: [{ id: 'a', module: 'm', primaryPort: 3000, ports: [3001] }],
      tabs: [],
    })), /primaryPort/);
    assert.throws(bad('noscript.json', JSON.stringify({
      services: [{ id: 'a', module: 'm', primaryPort: 3000, ports: [3000] }],
      tabs: [],
    })), /script|command/);
    assert.throws(bad('badtab.json', JSON.stringify({
      services: [{ id: 'a', module: 'm', script: 'start', primaryPort: 3000, ports: [3000] }],
      tabs: [{ id: 't', url: 'http://127.0.0.1:3000/', service: '不存在的服务' }],
    })), /不存在的服务/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('managedOrigins 只统计已启用服务的标签页，并汇总端口与额外白名单', () => {
  const config = {
    services: [
      { id: 'on', module: 'm', script: 'start', primaryPort: 3000, ports: [3000, 3010], enabled: true },
      { id: 'off', module: 'm', script: 'start', primaryPort: 3002, ports: [3002], enabled: false },
    ],
    tabs: [
      { id: 'on-tab', url: 'http://127.0.0.1:3000/', service: 'on' },
      { id: 'off-tab', url: 'http://127.0.0.1:3002/', service: 'off' },
    ],
    extraManagedOrigins: ['http://127.0.0.1:3000', 'http://127.0.0.1:3001'],
  };
  const origins = managedOrigins(config).sort();
  // 启用服务的标签页 + 全部端口 + 额外白名单；停用服务的标签地址不接管；重复项去重。
  assert.deepEqual(origins, ['http://127.0.0.1:3000', 'http://127.0.0.1:3001', 'http://127.0.0.1:3010']);
});

test('真实配置的 managedOrigins 只接管知识星图与额外白名单', () => {
  const config = loadClientConfig(path.join(__dirname, '..', 'client.config.json'), null);
  const origins = managedOrigins(config);
  // 调试服务的标签虽然保留在配置里，但服务默认停用，其端口都不应进入导航接管白名单。
  // inAppExternalOrigins（知乎 OAuth）属于导航策略白名单，按契约不算 managed origin。
  assert.deepEqual(origins.slice().sort(), ['http://127.0.0.1:3000', 'http://127.0.0.1:3300']);
  for (const port of ['3002', '3005', '3006', '3210', '3009']) {
    assert.equal(origins.some((origin) => origin.endsWith(`:${port}`)), false, `不应包含端口 ${port}`);
  }
  assert.equal(origins.includes('https://openapi.zhihu.com'), false);
});
