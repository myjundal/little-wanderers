import MembershipManagementSummary from './MembershipManagementSummary';
import StaffToolNav from './StaffToolNav';
import styles from './StaffPortal.module.css';

export default function OperatorDashboard({ role, isKiosk, displayName, canViewPrivateRevenue = false, commandCenterEnabled = false }: {
  role: string | null;
  roles: string[];
  isKiosk: boolean;
  displayName?: string | null;
  canViewPrivateRevenue?: boolean;
  commandCenterEnabled?: boolean;
}) {
  const isOwner = role === 'owner' || role === 'admin';
  return <main className={styles.main}>
    <h1>{isOwner ? 'Owner Dashboard' : 'Staff Dashboard'}</h1>
    {displayName && <p>Hello, {displayName}</p>}
    {isKiosk && <p>Your shift started when you entered your PIN. Use “Log out & clock out” when you finish.</p>}
    <section className={styles.card} aria-label="Dashboard menu"><StaffToolNav variant="dashboard" includePersonal={!isKiosk} includeMembershipManagement={isOwner} /></section>
    {canViewPrivateRevenue && <section className={styles.card}><div className={styles.links}><Link href="/staff/revenue">Private revenue · 전체 매출</Link></div><p className={styles.subtle}>본인 전용 · 예약·카페·기프트카드 등 전체 매출</p></section>}
    {canViewPrivateRevenue && <section className={styles.card}><div className={styles.links}><Link href="/staff/ceo/bookkeeping">Bookkeeping · 북키핑</Link></div><p className={styles.subtle}>본인 전용 · 은행·카드 거래 확인 및 사업 지출 분류</p></section>}
    {canViewPrivateRevenue && commandCenterEnabled && <section className={styles.card}><Link href="/staff/ceo">CEO Command Center</Link><p className={styles.subtle}>Private executive reports and initiatives</p></section>}
    {commandCenterEnabled && <section className={styles.card}><Link href="/staff/operations">Opening, closing & issues</Link></section>}
    {isOwner && <MembershipManagementSummary />}
  </main>;
}
import Link from 'next/link';
