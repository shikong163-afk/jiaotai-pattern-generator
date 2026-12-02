import assert from 'node:assert/strict';
import fs from 'node:fs';

/* 不联网的代理正文解析测试：
 * - JSON 正文可解析
 * - application/x-www-form-urlencoded 正文可解析出 prompt
 * - 头写成 JSON、正文却是表单的旧客户端也能被接住
 * - 真正无法解析的正文仍返回 invalid_json
 * 通过 data: URL 加载真实的 functions/generate.js，不复制实现。
 */
const source = fs.readFileSync(new URL('../functions/generate.js', import.meta.url), 'utf8');
const mod = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
const parseRequestBody = mod.parseRequestBody;
const onRequest = mod.onRequest;

function post(body, contentType) {
  const headers = contentType ? { 'content-type': contentType } : {};
  return new Request('https://example.test/generate', {
    method: 'POST',
    headers: headers,
    body: body === undefined ? undefined : body
  });
}

async function testJsonBody() {
  const data = await parseRequestBody(post(JSON.stringify({
    prompt: '玉璧 透花瓷 专属图',
    size: '1K',
    ratio: '3:4',
    seed: 42,
    nonce: 'abc'
  }), 'application/json; charset=utf-8'));
  assert.deepEqual(data, {
    prompt: '玉璧 透花瓷 专属图',
    size: '1K',
    ratio: '3:4',
    seed: 42,
    nonce: 'abc'
  });
}

async function testFormBody() {
  const form = [
    'prompt=' + encodeURIComponent('玉璧 透花瓷 专属图'),
    'size=1K',
    'ratio=' + encodeURIComponent('3:4'),
    'seed=42',
    'nonce=abc'
  ].join('&');
  const data = await parseRequestBody(post(form, 'application/x-www-form-urlencoded'));
  assert.equal(data.prompt, '玉璧 透花瓷 专属图');
  assert.equal(data.size, '1K');
  assert.equal(data.ratio, '3:4');
  assert.equal(data.seed, '42');
  assert.equal(data.nonce, 'abc');
}

async function testFormBodyWithJsonHeader() {
  // 真机事故形态：头是 JSON，正文被平台写成了表单。
  const data = await parseRequestBody(post('prompt=hello+world&size=1K', 'application/json'));
  assert.equal(data.prompt, 'hello world');
  assert.equal(data.size, '1K');
}

async function testRejectsGarbage() {
  assert.equal(await parseRequestBody(post('{not json', 'application/json')), null);
  assert.equal(await parseRequestBody(post('null', 'application/json')), null);
  assert.equal(await parseRequestBody(post('["a"]', 'application/json')), null);
  assert.deepEqual(await parseRequestBody(post(undefined)), {});
}

async function testOnRequestIntegration() {
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async function (url, init) {
    calls.push({ url: url, init: init });
    return new Response(JSON.stringify({
      data: [{ url: 'https://cos-platform-outputs.agnes-ai.cn/test.png' }]
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  try {
    // 解析失败仍是 400 invalid_json，且不请求上游。
    const bad = await onRequest({
      request: post('{not json', 'application/json'),
      env: { AGNES_API_KEY: 'test-only-key' }
    });
    assert.equal(bad.status, 400);
    assert.equal((await bad.json()).error, 'invalid_json');
    assert.equal(calls.length, 0, 'bad body never reaches upstream');

    // 表单正文能一路走到 generate()，prompt 正确进入上游请求。
    const ok = await onRequest({
      request: post('prompt=' + encodeURIComponent('玉璧 透花瓷'), 'application/x-www-form-urlencoded'),
      env: { AGNES_API_KEY: 'test-only-key' }
    });
    assert.equal(ok.status, 200);
    const payload = await ok.json();
    assert.equal(payload.url, 'https://cos-platform-outputs.agnes-ai.cn/test.png');
    assert.equal(calls.length, 1);
    const upstreamBody = JSON.parse(calls[0].init.body);
    assert.ok(upstreamBody.prompt.indexOf('玉璧 透花瓷') === 0, 'form prompt reaches generate()');
  } finally {
    globalThis.fetch = originalFetch;
  }
}

await testJsonBody();
await testFormBody();
await testFormBodyWithJsonHeader();
await testRejectsGarbage();
await testOnRequestIntegration();
console.log('proxy body parsing tests: PASS');
