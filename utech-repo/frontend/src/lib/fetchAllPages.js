/**
 * Read every page of a paginated list endpoint.
 *
 * The API caps pageSize at 100, so a caller that needs the whole set cannot
 * just ask for a big number — it gets 100 rows and no sign that the rest
 * exist. That silence is the danger: a page-coverage summary built from a
 * truncated list reports pages as unassigned when they are in fact assigned.
 *
 * So ask for 100 at a time and keep going while the envelope says there is
 * more. `maxPages` is a stop so a server that always reports another page
 * cannot spin here forever.
 *
 * @param {{get: Function}} api        the axios-style client
 * @param {string} url                 list endpoint, e.g. '/assignments'
 * @param {object} params              query params, minus page/pageSize
 * @param {{pageSize?: number, maxPages?: number}} opts
 * @returns {Promise<Array>} every row, in the order the server returned them
 */
export default async function fetchAllPages(api, url, params = {}, opts = {}) {
  const pageSize = opts.pageSize || 100;
  const maxPages = opts.maxPages || 50;
  const rows = [];
  for (let page = 1; page <= maxPages; page += 1) {
    const r = await api.get(url, { params: { ...params, page, pageSize } });
    const body = r.data;
    // tolerate an endpoint that is not paginated (or not yet)
    if (Array.isArray(body)) return body;
    const items = body?.items || [];
    rows.push(...items);
    const totalPages = body?.pagination?.totalPages;
    if (!items.length || !totalPages || page >= totalPages) break;
  }
  return rows;
}
