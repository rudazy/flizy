/**
 * The X OAuth exchange logs status codes and fixed reasons, never X's response
 * bodies, which can carry token and account detail (web/lib/xOAuth.ts).
 */

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const src = fs.readFileSync(path.join(__dirname, '..', 'web', 'lib', 'xOAuth.ts'), 'utf8').replace(/\r\n/g, '\n');

describe('X OAuth logs', () => {
  it('no log line includes a response body', () => {
    const logs = src.match(/console\.(error|warn|log)\(([^;]|\n)*?\);/g) || [];
    assert.ok(logs.length >= 6);
    for (const line of logs) {
      assert.doesNotMatch(line, /tokenText|lastBody|\.text\(\)|\.slice\(0,/, line);
    }
  });

  it('the failure lines keep the status code', () => {
    assert.match(src, /`\[oauth:x\] token exchange failed HTTP \$\{tokenRes\.status\}: refused`/);
    assert.match(src, /`\[oauth:x\] confidential token exchange HTTP \$\{tokenRes\.status\}: refused, retrying as a public client`/);
    assert.match(src, /`\[oauth:x\] user read HTTP \$\{userRes\.status\} \$\{userUrl\}: refused`/);
    assert.match(src, /`\[oauth:x\] all user reads failed last=\$\{lastStatus\}`/);
  });
});
