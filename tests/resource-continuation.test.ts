import { describe, expect, it } from 'vitest';
import { ResourceArbiter } from '../packages/simulation/src/resources.js';
import type { ResourceRequest } from '../packages/simulation/src/resources.js';

const zones = [
  { id: 'OLD', kind: 'TAXILANE' as const, incompatibleWith: ['NEW'] },
  { id: 'NEW', kind: 'TAXILANE' as const, incompatibleWith: [] },
  { id: 'NEXT', kind: 'TAXILANE' as const, incompatibleWith: [] },
];
function request(
  id: string,
  resourceIds: string[],
  extra: Partial<ResourceRequest> = {},
): ResourceRequest {
  return {
    id,
    aircraftId: 'A',
    resourceIds,
    startsTick: 0,
    endsTick: 10,
    requestedTick: 0,
    priority: 0,
    retainUntilReleased: true,
    ...extra,
  };
}

describe('retained movement continuation', () => {
  it('acquires a linked bundle without dropping the prior protection or bypassing independent claims', () => {
    const arbiter = new ResourceArbiter(zones);
    arbiter.reserveBatch([request('parent', ['OLD'])]);
    expect(
      arbiter.reserveBatch([request('independent', ['NEW'])])[0]!.granted,
    ).toBe(false);
    const result = arbiter.reserveBatch([
      request('child', ['NEW', 'NEXT'], { continuesRequestId: 'parent' }),
    ])[0]!;
    expect(result.granted).toBe(true);
    expect(
      arbiter.getReservations().filter((item) => item.status === 'ACTIVE'),
    ).toHaveLength(3);
    expect(
      arbiter.getReservations().find((item) => item.resourceId === 'NEW')!
        .continuesRequestId,
    ).toBe('parent');
    arbiter.releaseRequest('parent');
    expect(
      arbiter.reserveBatch([request('other', ['OLD'], { aircraftId: 'B' })])[0]!
        .granted,
    ).toBe(false);
    arbiter.releaseRequest('child');
    expect(
      arbiter.reserveBatch([request('other', ['OLD'], { aircraftId: 'B' })])[0]!
        .granted,
    ).toBe(true);
  });
  it('denies a continuation atomically when another aircraft holds any additional resource', () => {
    const arbiter = new ResourceArbiter(zones);
    arbiter.reserveBatch([
      request('parent', ['OLD']),
      request('blocker', ['NEXT'], { aircraftId: 'B' }),
    ]);
    const before = arbiter.getReservations();
    expect(
      arbiter.reserveBatch([
        request('child', ['NEW', 'NEXT'], { continuesRequestId: 'parent' }),
      ])[0]!.granted,
    ).toBe(false);
    expect(arbiter.getReservations()).toEqual(before);
    arbiter.releaseRequest('blocker');
    expect(
      arbiter.reserveBatch([
        request('child', ['NEW', 'NEXT'], { continuesRequestId: 'parent' }),
      ])[0]!.granted,
    ).toBe(true);
  });
  it.each([
    'foreign',
    'unknown',
    'released',
    'timed-parent',
    'timed-child',
    'duplicate-resource',
    'empty-id',
  ])('rejects invalid %s continuation before mutating the batch', (failure) => {
    const arbiter = new ResourceArbiter(zones);
    arbiter.reserveBatch([
      request('parent', ['OLD'], {
        retainUntilReleased: failure !== 'timed-parent',
      }),
    ]);
    if (failure === 'released') arbiter.releaseRequest('parent');
    const child = request('child', ['NEW'], { continuesRequestId: 'parent' });
    if (failure === 'foreign') child.aircraftId = 'B';
    if (failure === 'unknown') child.continuesRequestId = 'unknown';
    if (failure === 'timed-child') child.retainUntilReleased = false;
    if (failure === 'duplicate-resource') child.resourceIds = ['OLD'];
    if (failure === 'empty-id') child.continuesRequestId = '';
    const before = arbiter.getReservations();
    expect(() =>
      arbiter.reserveBatch([request('unrelated', ['NEXT']), child]),
    ).toThrow('Continuation requires');
    expect(arbiter.getReservations()).toEqual(before);
  });
  it('does not exempt sibling operations, regardless of request input order', () => {
    const run = (reverse: boolean) => {
      const arbiter = new ResourceArbiter(zones);
      arbiter.reserveBatch([request('parent', ['OLD'])]);
      const siblings = ['b', 'a'].map((id) =>
        request(id, ['NEW'], { continuesRequestId: 'parent' }),
      );
      return arbiter.reserveBatch(reverse ? siblings.reverse() : siblings);
    };
    expect(run(false)).toEqual(run(true));
    expect(run(false).map((item) => [item.requestId, item.granted])).toEqual([
      ['a', true],
      ['b', false],
    ]);
  });
});
