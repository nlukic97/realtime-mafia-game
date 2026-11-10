import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCookies, serializeCookie } from './cookies.ts';

describe('parseCookies', () => {
    test('reads name=value pairs', () => {
        assert.deepEqual(parseCookies('a=1; room_QXJPMF=tok%2Ben'), {
            a: '1',
            room_QXJPMF: 'tok+en',
        });
    });

    test('no header, or junk, gives nothing', () => {
        assert.deepEqual(parseCookies(undefined), {});
        assert.deepEqual(parseCookies('garbage; =x'), {});
    });
});

describe('serializeCookie', () => {
    test('a join cookie JavaScript cannot read, never sent by other sites', () => {
        const cookie = serializeCookie('room_QXJPMF', 'abc', {
            maxAgeSeconds: 60,
            secure: true,
        });
        assert.equal(
            cookie,
            'room_QXJPMF=abc; Path=/; Max-Age=60; HttpOnly; SameSite=Strict; Secure'
        );
    });

    test('no Secure flag on plain http (local development)', () => {
        const cookie = serializeCookie('a', 'b', {
            maxAgeSeconds: 1,
            secure: false,
        });
        assert.ok(!cookie.includes('Secure'));
    });
});
