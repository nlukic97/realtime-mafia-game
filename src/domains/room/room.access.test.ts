import { describe, test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { createRoomAccess } from './room.access.ts';

describe('RoomAccess tests', () => {
    test('rooms without a password let anyone join', () => {
        const access = createRoomAccess();
        assert.equal(access.hasPassword('ABCDEF'), false);
        assert.equal(access.canJoin('ABCDEF', undefined), true);
    });

    test("the creator's token works; nobody else's does", async () => {
        const access = createRoomAccess();
        const token = await access.reserve('ABCDEF', 'secret');

        assert.equal(access.hasPassword('ABCDEF'), true);
        assert.equal(access.canJoin('ABCDEF', token), true);
        assert.equal(access.canJoin('ABCDEF', undefined), false);
        assert.equal(access.canJoin('ABCDEF', 'made-up'), false);
        // a token only opens its own room
        assert.equal(access.canJoin('GHJKLM', token), true); // no password there
        await access.reserve('GHJKLM', 'other');
        assert.equal(access.canJoin('GHJKLM', token), false);
        access.forget('ABCDEF');
        access.forget('GHJKLM');
    });

    test('the right password gives a token, a wrong one does not', async () => {
        const access = createRoomAccess();
        await access.reserve('ABCDEF', 'secret');

        const wrong = await access.unlock('ABCDEF', 'nope', 'ip-1');
        assert.deepEqual(wrong, { ok: false, reason: 'wrong-password' });

        const right = await access.unlock('ABCDEF', 'secret', 'ip-1');
        assert.ok(right.ok);
        assert.equal(access.canJoin('ABCDEF', right.token), true);

        assert.deepEqual(await access.unlock('NOPASS', 'x', 'ip-1'), {
            ok: false,
            reason: 'no-password',
        });
        access.forget('ABCDEF');
    });

    test('after 5 wrong passwords a client must wait a minute', async () => {
        let time = 0;
        const access = createRoomAccess({ now: () => time });
        await access.reserve('ABCDEF', 'secret');

        const guesses = await Promise.all(
            ['a', 'b', 'c', 'd', 'e'].map((guess) =>
                access.unlock('ABCDEF', guess, 'ip-1')
            )
        );
        assert.ok(guesses.every((result) => !result.ok));
        // even the right password is refused for now, for this client only
        assert.deepEqual(await access.unlock('ABCDEF', 'secret', 'ip-1'), {
            ok: false,
            reason: 'too-many-attempts',
        });
        assert.ok((await access.unlock('ABCDEF', 'secret', 'ip-2')).ok);

        time += 61_000; // a minute later
        assert.ok((await access.unlock('ABCDEF', 'secret', 'ip-1')).ok);
        access.forget('ABCDEF');
    });

    test('a reserved room nobody joins is forgotten; a claimed one is kept', async () => {
        mock.timers.enable({ apis: ['setTimeout'] });
        try {
            const access = createRoomAccess();
            await access.reserve('ABCDEF', 'secret');
            await access.reserve('GHJKLM', 'secret');
            access.claim('GHJKLM'); // someone joined it

            mock.timers.tick(10 * 60_000);
            assert.equal(access.hasPassword('ABCDEF'), false);
            assert.equal(access.isReserved('ABCDEF'), false);
            assert.equal(access.hasPassword('GHJKLM'), true);

            access.forget('GHJKLM'); // the room closed
            assert.equal(access.hasPassword('GHJKLM'), false);
        } finally {
            mock.timers.reset();
        }
    });
});
