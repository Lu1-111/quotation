const test = require('node:test');
const assert = require('node:assert');
const { createNavigationPolicy } = require('../src/navigation-policy.cjs');

const policy = createNavigationPolicy({
  managedOrigins: ['http://127.0.0.1:3006', 'http://127.0.0.1:3300', 'http://127.0.0.1:3210', 'http://127.0.0.1:3005', 'http://127.0.0.1:18775'],
  inAppExternalOrigins: ['https://openapi.zhihu.com'],
});

test('本项目服务地址是 in-app，isManaged 为 true', () => {
  assert.equal(policy.classify('http://127.0.0.1:3300/planets'), 'in-app');
  assert.equal(policy.classify('http://127.0.0.1:3006/?tab=1'), 'in-app');
  assert.equal(policy.isManaged('http://127.0.0.1:3210/'), true);
});

test('OAuth 白名单域是 in-app，但不算 managed', () => {
  assert.equal(policy.classify('https://openapi.zhihu.com/authorize?client_id=x'), 'in-app');
  assert.equal(policy.isManaged('https://openapi.zhihu.com/authorize'), false);
});

test('其它 http(s) 地址交给系统浏览器（external）', () => {
  assert.equal(policy.classify('https://example.com/page'), 'external');
  assert.equal(policy.classify('http://192.168.1.10:8080/'), 'external');
  assert.equal(policy.isManaged('https://example.com'), false);
});

test('非 http(s)、坏地址、带凭据的地址一律 deny', () => {
  assert.equal(policy.classify('file:///C:/Windows/System32/config'), 'deny');
  assert.equal(policy.classify('javascript:void(0)'), 'deny');
  assert.equal(policy.classify('about:blank'), 'deny');
  assert.equal(policy.classify('chrome://settings'), 'deny');
  assert.equal(policy.classify('不是地址'), 'deny');
  assert.equal(policy.classify('http://user:pass@127.0.0.1:3300/'), 'deny');
  assert.equal(policy.isManaged('file:///C:/x'), false);
});
