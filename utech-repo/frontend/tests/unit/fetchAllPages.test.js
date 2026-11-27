import { describe, it, expect, vi } from 'vitest';
import fetchAllPages from '../../src/lib/fetchAllPages';

// The API caps pageSize at 100 and says nothing when it truncates, so a caller
// that asked for 200 and got 100 cannot tell the difference between "that's
// all of them" and "there are more". Page coverage on a job card drawing is
// computed from this list, so a silent truncation reports assigned pages as
// free — which is why reading every page matters, not just a big first page.

function apiReturning(pages) {
  const get = vi.fn((url, { params }) => {
    const page = params.page;
    const items = pages[page - 1] || [];
    return Promise.resolve({ data: { items, pagination: { total: pages.flat().length, page, pageSize: params.pageSize, totalPages: pages.length } } });
  });
  return { get };
}

const ids = (n, from = 0) => Array.from({ length: n }, (_, i) => ({ id: from + i + 1 }));

describe('fetchAllPages', () => {
  it('returns a single page as it is', async () => {
    const api = apiReturning([ids(3)]);
    expect(await fetchAllPages(api, '/assignments')).toEqual(ids(3));
    expect(api.get).toHaveBeenCalledTimes(1);
  });

  it('keeps reading while the envelope says there is more', async () => {
    const api = apiReturning([ids(100), ids(100, 100), ids(7, 200)]);
    const rows = await fetchAllPages(api, '/assignments');
    expect(rows).toHaveLength(207); // not 100
    expect(api.get).toHaveBeenCalledTimes(3);
  });

  it('asks for 100 at a time and passes the caller filters through', async () => {
    const api = apiReturning([ids(2)]);
    await fetchAllPages(api, '/assignments', { attachmentId: 9 });
    expect(api.get).toHaveBeenCalledWith('/assignments', { params: { attachmentId: 9, page: 1, pageSize: 100 } });
  });

  it('tolerates an endpoint that still returns a bare array', async () => {
    const api = { get: vi.fn(() => Promise.resolve({ data: ids(4) })) };
    expect(await fetchAllPages(api, '/assignments')).toEqual(ids(4));
    expect(api.get).toHaveBeenCalledTimes(1);
  });

  it('stops instead of spinning when the server always claims another page', async () => {
    const api = { get: vi.fn(() => Promise.resolve({ data: { items: ids(1), pagination: { totalPages: 99999, page: 1 } } })) };
    await fetchAllPages(api, '/assignments', {}, { maxPages: 5 });
    expect(api.get).toHaveBeenCalledTimes(5);
  });

  it('copes with an empty list and with a missing envelope', async () => {
    const empty = { get: vi.fn(() => Promise.resolve({ data: { items: [], pagination: { totalPages: 1, page: 1 } } })) };
    expect(await fetchAllPages(empty, '/assignments')).toEqual([]);
    const nothing = { get: vi.fn(() => Promise.resolve({ data: null })) };
    expect(await fetchAllPages(nothing, '/assignments')).toEqual([]);
  });
});
