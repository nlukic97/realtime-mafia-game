import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { gridShape } from './video-grid.ts';

// the rows a grid fills (row by row, from the left) for `count` tiles
const picture = (count: number) => {
    const { columns } = gridShape(count);
    const rows: string[] = [];
    for (let left = count; left > 0; left -= columns) {
        rows.push('A'.repeat(Math.min(columns, left)));
    }
    return rows;
};

describe('gridShape', () => {
    test('tiles come in rows of pairs, the top row longer when odd', () => {
        assert.deepEqual(picture(1), ['A']);
        assert.deepEqual(picture(2), ['AA']);
        assert.deepEqual(picture(3), ['AA', 'A']);
        assert.deepEqual(picture(4), ['AA', 'AA']);
        assert.deepEqual(picture(5), ['AAA', 'AA']);
        assert.deepEqual(picture(6), ['AAA', 'AAA']);
        assert.deepEqual(picture(7), ['AAAA', 'AAA']);
        assert.deepEqual(picture(8), ['AAAA', 'AAAA']);
    });

    test('never more than two rows', () => {
        for (let count = 3; count <= 8; count++) {
            assert.equal(gridShape(count).rows, 2);
        }
    });
});
