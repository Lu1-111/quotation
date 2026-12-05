import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createStarAtlasApp } from '../src/app.mjs';

test('账密登录验证码链路：触发验证码 -> 冷却期内拦截重发 -> 冷却后允许重发 -> 错误码提示 -> 正确码完成登录', async () => {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'star-atlas-pw-verify-'));
  let authenticated = false;
  let resendClicks = 0;

  const mockGateway = {
    get active() { return true; },
    async open() {},
    async close() {},
    async clearSession() { authenticated = false; },
    async request(reqPath) {
      if (reqPath.includes('/api/v4/me')) {
        if (!authenticated) {
          throw Object.assign(new Error('401'), { status: 401 });
        }
        return { id: 'u-verify-1', url_token: 'verify-user', name: '测试航行者' };
      }
      return { data: [] };
    },
    async loginWithPassword() {
      return {
        needsVerification: true,
        canResend: false,
        resendCooldownSeconds: 2,
        hint: '验证码已发送至尾号 8888 手机，请输入 6 位验证码。',
        pageError: '',
        hasCaptcha: false,
      };
    },
    async clickResendVerification() {
      resendClicks += 1;
      return {
        resent: true,
        resendCooldownSeconds: 60,
        hint: '新验证码已发送至尾号 8888 手机。',
        pageError: '',
      };
    },
    async submitVerificationCode({ code }) {
      if (code === '123456') {
        authenticated = true;
        return { needsVerification: false, canResend: false, resendCooldownSeconds: 0, hint: '', pageError: '' };
      }
      return {
        needsVerification: true,
        canResend: false,
        resendCooldownSeconds: 58,
        hint: '请核对短信中的 6 位数字验证码。',
        pageError: '验证码不正确，请重新输入。',
      };
    },
  };

  const app = await createStarAtlasApp({
    dataDir: path.join(tmpDir, 'data'),
    secretsDir: path.join(tmpDir, 'secrets'),
    gatewayFactory: () => mockGateway,
    autoPrewarmStories: false,
  });

  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${app.server.address().port}`;

  try {
    // 1. 提交账密 -> 返回需要验证码与 2s 实际冷却
    const loginRes = await fetch(`${baseUrl}/api/collection/password-login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ account: '13800138888', password: 'secret' }),
    }).then((r) => r.json());
    assert.equal(loginRes.loggedIn, false);
    assert.equal(loginRes.needsVerification, true);
    assert.ok(loginRes.resendCooldownSeconds >= 1 && loginRes.resendCooldownSeconds <= 2);
    assert.match(loginRes.verificationHint, /8888/);

    // 2. 冷却期内点击重发 -> 服务端拦截，返回剩余等待秒数，不重复调用网关
    const earlyResend = await fetch(`${baseUrl}/api/collection/password-resend`, { method: 'POST' }).then((r) => r.json());
    assert.equal(earlyResend.resent, false);
    assert.ok(earlyResend.resendCooldownSeconds >= 1);
    assert.equal(resendClicks, 0);

    // 3. 等待真实冷却结束后重发 -> 成功触发并返回新一轮 60s 冷却
    await new Promise((resolve) => setTimeout(resolve, 2100));
    const resendOk = await fetch(`${baseUrl}/api/collection/password-resend`, { method: 'POST' }).then((r) => r.json());
    assert.equal(resendOk.resent, true);
    assert.equal(resendOk.resendCooldownSeconds, 60);
    assert.equal(resendClicks, 1);

    // 4. 提交错误验证码 -> 停留在验证码状态并返回页面错误
    const badVerify = await fetch(`${baseUrl}/api/collection/password-verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: '000000' }),
    }).then((r) => r.json());
    assert.equal(badVerify.loggedIn, false);
    assert.equal(badVerify.needsVerification, true);
    assert.match(badVerify.error, /验证码不正确/);

    // 5. 提交正确验证码 -> 登录成功
    const goodVerify = await fetch(`${baseUrl}/api/collection/password-verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: '123456' }),
    }).then((r) => r.json());
    assert.equal(goodVerify.loggedIn, true);
    assert.equal(goodVerify.account?.nickname, '测试航行者');
  } finally {
    await app.close();
    await rm(tmpDir, { recursive: true, force: true });
  }
});
