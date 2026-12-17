import test from 'node:test';
import assert from 'node:assert/strict';
import {classify} from '../scripts/quality/license-classification.mjs';

test('license choices allow a weak copyleft option while mandatory GPL fails',()=>{
  assert.equal(classify('EPL-2.0 OR GPL-3.0-or-later'),'warn');
  assert.equal(classify('MPL-2.0 OR Apache-2.0'),'ok');
  assert.equal(classify('GPL-3.0-or-later'),'fail');
  assert.equal(classify('EPL-2.0 AND GPL-3.0-or-later'),'fail');
  assert.equal(classify('(MIT OR GPL-3.0) AND AGPL-3.0'),'fail');
});
