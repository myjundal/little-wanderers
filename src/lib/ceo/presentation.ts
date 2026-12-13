import type { Metric, Report } from './contracts';

export const scorecard = [
  { id: 'VISITS_HH', label: '가구 방문', field: 'household_visits', unit: 'count', note: '같은 가구의 같은 날 방문은 1회입니다. 여러 날 방문하면 각각 셉니다.' },
  { id: 'VISITS_PAID', label: '유료 비회원 방문', field: 'paid_visits', unit: 'count', note: '실제 방문과 입장 결제가 연결된 가구 방문 횟수입니다.' },
  { id: 'ACQ_NEW_HH', label: '첫 방문 가구', field: 'new_households', unit: 'count', note: '확인 가능한 방문 이력에서 처음 방문한 가구입니다. 가입 계정 수와 다릅니다.' },
  { id: 'RECEIPTS_ADMISSION', label: '입장 수납액', field: 'admission_receipts_cents', unit: 'cents', note: '확인된 결제 소계입니다. 회계상 매출이나 이익과 다릅니다.' },
  { id: 'RECEIPTS_CAFE', label: '카페 수납액', field: 'cafe_receipts_cents', unit: 'cents', note: '확인된 카페 결제 소계이며, 미대사 항목은 별도 검토가 필요합니다.' },
  { id: 'VISITS_UNKNOWN', label: '결제 확인 필요', field: 'unknown_payment_visits', unit: 'count', note: '방문은 확인됐지만 결제 구분을 확인해야 하는 가구 방문입니다.' },
] as const;
const labels: Record<string, string> = {
  ...Object.fromEntries(scorecard.map(c => [c.id, c.label])),
  VISITS_CHILD: '아동 방문', VISITS_MEMBER: '회원 방문', VISITS_FREE: '무료 방문', BOOKED_VISITS: '예약 후 방문', WALKIN_VISITS: '예약 없이 방문', ACQ_VERIFIED: '새 인증 계정', ACQ_UNLINKED: '가구 연결이 없는 계정', ACQ_CONV7: '가입 후 7일 내 방문 전환',
  OPS_FILL: '예약 아동 / 판매 가능 정원', SOLD_OUT_SLOTS: '예약 마감 시간대', OBSERVED_CLOCK_HOURS: '마감된 타임카드 시간', OPS_OWNER: '대표 일상 운영 시간', OPS_LABOR: '유급 노동시간당 발생매출',
  CAFE_PER_HH: '가구 방문당 카페 수납', PARTY_HELD: '참석 확정 파티', PARTY_PIPELINE_30: '향후 30일 파티 예약', PARTY_PIPELINE_60: '향후 60일 파티 예약', PARTY_PIPELINE_VALUE_30: '향후 30일 파티 견적 합계', PARTY_PIPELINE_VALUE_60: '향후 60일 파티 견적 합계',
  RECEIPTS_PARTY: '파티 수납액', RECEIPTS_CLASS: '클래스 수납액', RECEIPTS_MEMBERSHIP: '멤버십 수납액', RECEIPTS_GIFT_CARD: '상품권 수납액', RECEIPTS_OTHER: '기타 수납액',
  FIN_NET_REV: '발생주의 순매출', FIN_OP_PROFIT: '영업이익', FIN_NET_PROFIT: '순이익', FIN_CASH: '원리금 상환 후 영업현금', FIN_RUNWAY: '제한 없는 가용현금', FIN_RESERVE: '필수비용 예비자금 개월',
  MEM_ACTIVE: '유료 회원 가구', MEM_NET_ADDS: '유료 회원 순증', MEM_MRR: '계약 기준 월 반복매출', MEM_RETENTION: '기초 유료 회원 유지율', CLASS_FILL: '클래스 유료 등록률', CLASS_CONTRIB: '클래스 직접 공헌이익',
};
export function metricLabel(m: Pick<Metric, 'id' | 'label'>) {
  const repeat = /^RET_PAID_(\d+)$/.exec(m.id);
  return labels[m.id] ?? (repeat ? `${repeat[1]}일 내 유료 재방문율` : m.label);
}
export const formatValue = (value: number | null | undefined, unit: Metric['unit']) => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  if (unit.startsWith('cents')) return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 2 }).format(value / 100);
  return new Intl.NumberFormat('ko-KR', { maximumFractionDigits: unit === 'count' ? 1 : 2 }).format(value) + (unit === 'percent' ? '%' : unit === 'hours' ? '시간' : '');
};
/** Display-only subtotals never replace authoritative full-period metrics. */
export function reportSummary(report: Report) {
  const partial = report.coverage.available_days < report.coverage.expected_days;
  const daily = report.daily.filter(d => d.date >= report.period.start && d.date <= report.period.end);
  const uniqueDates = new Set(daily.map(d => d.date)).size === daily.length;
  const cards = scorecard.map(c => {
    const metric = report.metrics.find(m => m.id === c.id);
    let value = metric?.value ?? null;
    let subtotal = false;
    if (value === null && partial && daily.length && uniqueDates && daily.length === report.coverage.available_days) {
      const values = daily.map(d => d.detail[c.field]);
      if (values.every(v => typeof v === 'number' && Number.isFinite(v))) { value = values.reduce<number>((s, v) => s + v!, 0); subtotal = true; }
    }
    return { ...c, value, subtotal, prior: !partial ? metric?.prior ?? null : null, quality: subtotal ? 'provisional' as const : metric?.quality ?? 'unavailable' as const };
  });
  const available = report.metrics.filter(m => m.value !== null), unavailable = report.metrics.filter(m => m.value === null);
  const finance = report.metrics.filter(m => ['FIN_NET_REV', 'FIN_OP_PROFIT', 'FIN_RUNWAY'].includes(m.id));
  const operationalIssues = report.exceptions.filter(e => /unresolved (critical|material) operational issues/.test(e));
  const receiptReview = report.exceptions.some(e => /revenue records need review|Square reconciliation unavailable|square_service_day_receipts could not/.test(e));
  const forecastReady = report.cash_forecast.length > 0 && report.cash_forecast.every(w => w.base_cents !== null && Number.isFinite(w.base_cents));
  return { partial, cards: cards.filter(c => c.value !== null), unavailableCards: cards.filter(c => c.value === null), available, unavailable, finance, operationalIssues, receiptReview, forecastReady };
}
