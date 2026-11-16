import assert from 'node:assert/strict';
import { test } from 'node:test';

import { isNovaError, NovaError, toPublicError } from '../../src/core/api.js';

test('NovaError keeps its code, message and retryability', () => {
  const error = new NovaError('AUTH_REQUIRED', 'Log in first.', { retryable: true, details: { hint: 'nju_login' } });
  const publicError = toPublicError(error);

  assert.deepEqual(publicError, {
    code: 'AUTH_REQUIRED',
    message: 'Log in first.',
    retryable: true,
    details: { hint: 'nju_login' },
  });
});

test('unexpected errors never leak their message or stack to clients', () => {
  const internal = new Error('password=hunter2 connection string postgres://user:pw@host/db');
  internal.stack = 'at secretFunction (/srv/app/secret.ts:1:1)';

  const publicError = toPublicError(internal);

  assert.equal(publicError.code, 'INTERNAL_ERROR');
  assert.equal(publicError.retryable, false);
  assert.equal(JSON.stringify(publicError).includes('hunter2'), false);
  assert.equal(JSON.stringify(publicError).includes('secretFunction'), false);
  assert.match(publicError.message, /Check the server logs/);
});

test('aborted CAS requests are reported as retryable upstream failures', () => {
  const abort = new Error('The operation was aborted');
  abort.name = 'AbortError';

  assert.deepEqual(toPublicError(abort), {
    code: 'CAS_UNREACHABLE',
    message: 'Request to the CAS server timed out.',
    retryable: true,
  });
});

test('primitive throws are normalised instead of escaping the boundary', () => {
  for (const thrown of ['boom', 42, null, undefined, { code: 'X' }]) {
    assert.equal(toPublicError(thrown).code, 'INTERNAL_ERROR');
  }
});

test('isNovaError is a real instanceof guard', () => {
  assert.equal(isNovaError(new NovaError('NOT_FOUND', 'missing')), true);
  assert.equal(isNovaError(new Error('missing')), false);
  assert.equal(isNovaError(null), false);
});

test('errors without optional fields stay minimal', () => {
  const publicError = toPublicError(new NovaError('NOT_FOUND', 'missing'));
  assert.deepEqual(Object.keys(publicError).sort(), ['code', 'message', 'retryable']);
  assert.equal('details' in publicError, false);
});