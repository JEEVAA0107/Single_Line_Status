function normalizeFilterVal(v) {
  if (!v) return '';
  const s = String(v).trim();
  return s.toUpperCase() === 'ALL' ? '' : s;
}

function buildDashboardKey(params) {
  return JSON.stringify({
    orderNo: normalizeFilterVal(params.orderNo),
    fromDate: normalizeFilterVal(params.fromDate),
    toDate: normalizeFilterVal(params.toDate),
    dateType: String(params.dateType || 'both').trim().toLowerCase(),
    merchandiser: normalizeFilterVal(params.merchandiser),
    orderTakenBy: normalizeFilterVal(params.orderTakenBy),
    partyName: normalizeFilterVal(params.partyName),
    designNo: normalizeFilterVal(params.designNo),
    designQuery: normalizeFilterVal(params.designQuery),
    fabricType: normalizeFilterVal(params.fabricType),
    orderCategory: normalizeFilterVal(params.orderCategory).toUpperCase(),
    orderSize: normalizeFilterVal(params.orderSize).toUpperCase()
  });
}

function extractFilterParams(q = {}) {
  return {
    orderNo: q.orderNo,
    fromDate: q.fromDate,
    toDate: q.toDate,
    dateType: q.dateType || 'both',
    merchandiser: q.merchandiser,
    orderTakenBy: q.orderTakenBy,
    partyName: q.partyName,
    designNo: q.designNo,
    designQuery: q.designQuery,
    fabricType: q.fabricType,
    orderCategory: q.orderCategory || 'ALL',
    orderSize: q.orderSize || 'ALL'
  };
}

module.exports = {
  buildDashboardKey,
  extractFilterParams
};
