'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Report, PrivateConfig, Initiative } from '@/lib/ceo/contracts';
import { cadences, type Cadence } from '@/lib/ceo/dates';
import ReportView from './ReportView';
import Initiatives from './Initiatives';
import styles from './ceo.module.css';
type Payload = { report: Report; config: PrivateConfig; writes_enabled: boolean; initiatives: { id: string; initiative: Initiative; revision: number }[]; runs: { run_key: string; status: string; attempts: number; finished_at: string | null; error_code: string | null }[]; saved: { generated_at: string; revision: number } | null };
const names: Record<string, string> = { daily: '일간', weekly: '주간', monthly: '월간', quarterly: '분기', annual: '연간', initiatives: '이니셔티브' };
export default function CommandCenter() {
  const [tab, setTab] = useState<Cadence | 'initiatives'>('daily'), [date, setDate] = useState(''), [payload, setPayload] = useState<Payload | null>(null), [error, setError] = useState(''), [busy, setBusy] = useState(false), [revision, setRevision] = useState(0);
  const latest = useRef(0), cadence = tab === 'initiatives' ? 'weekly' : tab;
  const query = `cadence=${cadence}${date ? `&start=${date}` : ''}`;
  const load = useCallback(async () => {
    const request = ++latest.current; setBusy(true); setError(''); setPayload(null);
    try { const response = await fetch(`/api/admin/ceo?${query}`, { cache: 'no-store' }), data = await response.json(); if (!response.ok || !data.ok) throw new Error(data.error ?? '보고서를 불러오지 못했습니다.'); if (latest.current === request) setPayload(data); }
    catch (e) { if (latest.current === request) setError(e instanceof Error ? e.message : '보고서를 불러오지 못했습니다.'); }
    finally { if (latest.current === request) setBusy(false); }
  }, [query]);
  useEffect(() => { const counter = latest; void load(); return () => { counter.current++; }; }, [load, revision]);
  async function save(body: unknown) { setBusy(true); setError(''); try { const response = await fetch('/api/admin/ceo', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }), result = await response.json(); if (!response.ok || !result.ok) throw new Error(result.error ?? '저장하지 못했습니다.'); setRevision(r => r + 1); } catch(e) { setError(e instanceof Error ? e.message : '저장하지 못했습니다.'); throw e; } finally { setBusy(false); } }
  return <main className={styles.main}>
    <header className={styles.heading}><div><div className={styles.eyebrow}>Little Wanderers · 비공개 경영실</div><h1>CEO 경영 대시보드</h1><p className={styles.subtle}>확인된 실적을 먼저, 판단에 필요한 근거는 자세히.</p></div><div className={styles.row}><a href="/staff/ceo/finance">재무 성과 →</a><a href="/staff/dashboard">운영 대시보드 →</a></div></header>
    <nav className={styles.tabs} aria-label="보고 주기" role="tablist">{[...cadences, 'initiatives'].map(t => <button key={t} role="tab" aria-selected={tab === t} onClick={() => { setDate(''); setTab(t as typeof tab); }}>{names[t]}</button>)}</nav>
    <div className={styles.filters}><label>완료된 기간 선택<input type="date" value={date} onChange={e => setDate(e.target.value)} /></label><label>사업장<select value="primary" disabled><option value="primary">{payload?.config.location ?? '기본 사업장'}</option></select></label><button onClick={() => setRevision(r => r + 1)} disabled={busy}>새로고침</button></div><p className={styles.filterNote}>날짜를 선택하지 않으면 직전 완료일·완료 주·완료 월을 보여줍니다. 오늘의 실시간 집계와는 다릅니다.</p>
    {busy && <p role="status">집계 자료를 확인하고 있습니다…</p>}{error && <p role="alert" className={styles.warning}>{error}</p>}
    {payload && <>
      {!payload.writes_enabled && <p className={styles.contextNote}>조회 전용입니다. 입력·집계 저장은 비활성 상태입니다.</p>}
      {tab === 'initiatives' ? <Initiatives rows={payload.initiatives} enabled={payload.writes_enabled && !busy} save={save} /> : <ReportView report={payload.report} />}
      <div className={styles.adminTools}>
        <details className={styles.disclosure}><summary><span>보고서 관리</span><span>내려받기·수동 집계</span></summary><div className={styles.disclosureBody}><p className={styles.subtle}>자동 집계 설정: {payload.config.schedules_enabled ? '켜짐' : '꺼짐'}. 수동 갱신과 저장은 필요한 경우에만 사용하세요.</p>{payload.saved && <p className={styles.subtle}>저장 시각 {payload.saved.generated_at} · 버전 {payload.saved.revision}</p>}<div className={styles.row}><button disabled={!payload.writes_enabled || busy || payload.report.coverage.expected_days > 7} onClick={() => { void save({ action: 'refresh', period: payload.report.period }).catch(() => {}); }}>이 기간 원천 다시 집계 (최대 7일)</button><button disabled={!payload.writes_enabled || busy} onClick={() => { void save({ action: 'run', cadence: payload.report.cadence, period: payload.report.period }).catch(() => {}); }}>이 기간 보고서 저장</button>{tab !== 'initiatives' && <a className={styles.button} href={`/api/admin/ceo?${query}&export=json`} download>집계 JSON 내려받기</a>}</div><details><summary>서버 실행 기록</summary><ul>{payload.runs.map(r => <li key={r.run_key}>{r.run_key} · {r.status} · {r.attempts}회 · {r.finished_at ?? '진행 중'} {r.error_code}</li>)}</ul></details></div></details>
        <details className={styles.disclosure}><summary><span>목표·계획 입력</span><span>고급 설정</span></summary><div className={styles.disclosureBody}><p className={styles.subtle}>목표와 대표 운영 시간을 관리합니다. 고객 연락이나 운영 설정은 변경하지 않습니다.</p><details><summary>목표·회계 인식 기준</summary><JsonInput enabled={payload.writes_enabled && !busy} value={payload.config} label="비공개 보고 설정" submit={async config => save({ action: 'config', config })} /></details><details><summary>재무 마감·현금 전망 자료</summary><p className={styles.subtle}><a href="/staff/ceo/finance">재무 성과 화면</a>에서 원천 자료와 대사 상태를 확인합니다.</p></details><details><summary>대표 운영 시간 기록</summary><form className={styles.form} onSubmit={async e => { e.preventDefault(); const f = new FormData(e.currentTarget); setBusy(true); try { const response = await fetch('/api/staff/operations', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: 'owner_time', business_date: new Intl.DateTimeFormat('en-CA', {timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date()), severity: 'routine', summary: '', checks: { routine_minutes: Number(f.get('routine')), strategy_minutes: Number(f.get('strategy')) } }) }); if (!response.ok) throw new Error('운영 시간을 저장하지 못했습니다.'); setRevision(r => r + 1); } catch { setError('운영 시간을 저장하지 못했습니다.'); } finally { setBusy(false); } }}><p className={styles.subtle}>오늘의 시간을 분 단위로 추가합니다. 중복 입력하지 않도록 확인해 주세요.</p><label>일상 운영 시간 (분)<input name="routine" type="number" min="0" max="1440" required /></label><label>전략 업무 시간 (분)<input name="strategy" type="number" min="0" max="1440" required /></label><button disabled={!payload.writes_enabled || busy}>운영 시간 저장</button></form></details></div></details>
      </div>
    </>}
  </main>;
}
function JsonInput({ enabled, value, label, submit }: { enabled: boolean; value: unknown; label: string; submit: (v: unknown) => Promise<void> }) {
  const [text, setText] = useState(JSON.stringify(value, null, 2)), [error, setError] = useState('');
  return <form className={styles.form} onSubmit={async e => { e.preventDefault(); try { setError(''); await submit(JSON.parse(text)); } catch { setError('저장하지 못했습니다. 입력 형식과 위 오류 내용을 확인해 주세요.'); } }}><label>{label}<textarea rows={14} value={text} onChange={e => setText(e.target.value)} /></label>{error && <p role="alert">{error}</p>}<button disabled={!enabled} type="submit">설정 저장</button></form>;
}
